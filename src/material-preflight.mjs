import {randomUUID} from 'node:crypto';
import {mkdir, readdir} from 'node:fs/promises';
import {basename, extname, join, resolve} from 'node:path';
import {inspectResearchProject, readProjectJson} from './research-project.mjs';
import {ensureSafeDirectory, publishImmutable, safeDirectory} from './storage-files.mjs';
import {importUploadedProjectSource, readSelectedProjectFile, loadProjectSources, freezeProjectSourceSelection, PROJECT_SOURCE_LIMITS} from './project-sources.mjs';
import {acquireProjectWebSources, inspectWebAcquisition} from './web-acquisition.mjs';
import {ownerDocumentUrl} from './web-policy.mjs';
import {sha256} from './source.mjs';

const active = new Set();
const idPattern = /^p[a-f0-9]{32}$/;
const itemPattern = /^m[a-f0-9]{24}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const digest = value => sha256(JSON.stringify(value));
const ordinal = value => String(value).padStart(6, '0') + '.json';
const now = () => new Date().toISOString();
const fail = code => { throw Object.assign(new Error(code), {code}); };
const errorCode = error => typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'PREFLIGHT_READ_FAILED';
const kindFor = name => extname(name).toLowerCase() === '.pdf' ? 'pdf' : 'text';
const validName = name => typeof name === 'string' && name.length > 0 && Buffer.byteLength(name) <= 200 && !/[\p{Cc}\p{Cf}/\\]/u.test(name);

async function location(projectDir, id) {
  if (!idPattern.test(id)) fail('PREFLIGHT_ID_INVALID');
  projectDir = await safeDirectory(resolve(projectDir));
  const project = await inspectResearchProject({projectDir});
  const directory = await safeDirectory(join(projectDir, 'material-preflights', id));
  return {projectDir, project, directory, id};
}

function validate(state, projectId, id, revision, previousSha256) {
  if (state?.schemaVersion !== 'material-preflight@1' || state.projectId !== projectId || state.id !== id ||
    state.revision !== revision || state.previousSha256 !== previousSha256 || !['draft', 'frozen'].includes(state.status) ||
    !Array.isArray(state.items) || state.items.length > 64 || new Set(state.items.map(item => item.id)).size !== state.items.length ||
    state.primaryId !== null && !state.items.some(item => item.id === state.primaryId && !item.removed && item.status === 'ready') ||
    state.status === 'frozen' && (!hashPattern.test(state.frozen?.manifestSha256) || !Array.isArray(state.frozen.itemIds))) fail('PREFLIGHT_CORRUPT');
  for (const item of state.items) {
    if (!itemPattern.test(item.id) || !['pdf', 'text', 'web'].includes(item.kind) || !validName(item.name) ||
      typeof item.removed !== 'boolean' || !['processing', 'ready', 'failed', 'unknown'].includes(item.status) ||
      typeof item.sourceKey !== 'string' || item.sourceKey.length > 100 ||
      !Array.isArray(item.attempts) || !item.attempts.length || item.attempts.length > 16 ||
      item.status === 'ready' && !hashPattern.test(item.manifestSha256) ||
      item.kind === 'web' && (typeof item.url !== 'string' || item.url.length > 2048)) fail('PREFLIGHT_CORRUPT');
  }
}

async function head(loc) {
  const names = (await readdir(loc.directory)).filter(name => !name.startsWith('.')).sort();
  if (!names.length || names.length > 512) fail('PREFLIGHT_CORRUPT');
  let previous = null, state;
  for (const [index, name] of names.entries()) {
    if (name !== ordinal(index + 1)) fail('PREFLIGHT_CORRUPT');
    const record = await readProjectJson(join(loc.directory, name), 524288);
    if (record?.sha256 !== digest(record.state)) fail('PREFLIGHT_CORRUPT');
    validate(record.state, loc.project.projectId, loc.id, index + 1, previous);
    previous = record.sha256; state = record.state;
  }
  return state;
}

async function save(loc, before, changes) {
  const state = {...before, ...changes, revision: before.revision + 1, previousSha256: digest(before), updatedAt: now()};
  if (state.revision > 512) fail('PREFLIGHT_HISTORY_LIMIT');
  validate(state, loc.project.projectId, loc.id, state.revision, state.previousSha256);
  try { await publishImmutable(loc.directory, ordinal(state.revision), Buffer.from(JSON.stringify({state, sha256: digest(state)}))); }
  catch (error) { if (error.code === 'EEXIST') fail('PREFLIGHT_CONFLICT'); throw error; }
  return state;
}

function describeBundle(bundle) {
  const pdf = bundle.pdfSnapshot, documents = bundle.catalog?.documents ?? [];
  const pages = pdf?.pages ?? documents.flatMap(document => document.pages);
  return {pages: pages.length, readablePages: pages.filter(page => page.trim().length > 0).length,
    bytes: bundle.manifest.files.reduce((sum, file) => sum + file.originalBytes, 0) +
      documents.reduce((sum, document) => sum + (document.web?.originalBytes ?? 0), 0),
    excerpt: pages.find(page => page.trim())?.slice(0, 1600) ?? '',
    documentIds: [...documents.map(document => document.id), ...(pdf ? ['pdf:' + pdf.originalSha256] : [])]};
}

function canRun(project, state, items) {
  const pdfs = items.filter(item => item.kind === 'pdf' && item.status === 'ready').length;
  const supportsPdf = project.config.capabilities.includes('pdf');
  return {pdfs, pdfCapability: supportsPdf, frozenRunSupported: state.status === 'frozen' && (!pdfs || supportsPdf),
    notice: pdfs && !supportsPdf ? '当前 Project 未启用 PDF 能力。冻结不会扩大工具权限；请在已有 PDF 能力的 Project 中使用普通 Run，或通过既有聊天附件入口使用单个 PDF。' : null};
}

async function view(loc, state) {
  const items = [];
  for (const item of state.items.filter(item => !item.removed)) {
    let status = item.status, preview = null, code = item.code;
    if (status === 'processing' && !active.has(loc.directory)) { status = 'unknown'; code = 'PREFLIGHT_OUTCOME_UNKNOWN'; }
    if (status === 'ready') {
      try { preview = describeBundle(await loadProjectSources({projectDir: loc.projectDir, manifestSha256: item.manifestSha256})); }
      catch (error) { status = 'failed'; code = errorCode(error); }
    }
    items.push({...item, status, code, primary: state.primaryId === item.id, ...(preview ?? {}),
      retryable: status === 'failed' && item.status === 'failed', canReconcile: status === 'unknown' && item.kind === 'web'});
  }
  return {schemaVersion: state.schemaVersion, id: state.id, projectId: state.projectId, revision: state.revision,
    status: state.status, createdAt: state.createdAt, updatedAt: state.updatedAt, primaryId: state.primaryId,
    items, removedCount: state.items.filter(item => item.removed).length, frozen: state.frozen,
    limits: {...PROJECT_SOURCE_LIMITS, supportedTypes: ['pdf', 'txt', 'md', 'markdown', 'csv-as-text', 'json-as-text', 'public-https-static-page']},
    readyToFreeze: state.status === 'draft' && items.length > 0 && items.every(item => item.status === 'ready') &&
      items.filter(item => item.kind === 'pdf').length <= PROJECT_SOURCE_LIMITS.pdfs,
    runtime: canRun(loc.project, state, items)};
}

export async function createMaterialPreflight({projectDir}) {
  projectDir = await safeDirectory(resolve(projectDir));
  const project = await inspectResearchProject({projectDir});
  const parent = await ensureSafeDirectory(join(projectDir, 'material-preflights'));
  const id = 'p' + randomUUID().replaceAll('-', ''), directory = join(parent, id), timestamp = now();
  await mkdir(directory, {mode: 0o700});
  const state = {schemaVersion: 'material-preflight@1', projectId: project.projectId, id, revision: 1, previousSha256: null,
    createdAt: timestamp, updatedAt: timestamp, status: 'draft', primaryId: null, items: [], frozen: null};
  await publishImmutable(directory, ordinal(1), Buffer.from(JSON.stringify({state, sha256: digest(state)})));
  return view({projectDir, project, id, directory}, state);
}

export async function listMaterialPreflights({projectDir}) {
  projectDir = await safeDirectory(resolve(projectDir));
  await inspectResearchProject({projectDir});
  let names; try { names = await readdir(join(projectDir, 'material-preflights')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const result = [];
  for (const id of names.filter(name => idPattern.test(name))) {
    const loc = await location(projectDir, id), state = await head(loc);
    result.push({id, revision: state.revision, status: state.status, createdAt: state.createdAt,
      updatedAt: state.updatedAt, itemCount: state.items.filter(item => !item.removed).length});
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export async function openMaterialPreflight({projectDir, id}) {
  const loc = await location(projectDir, id);
  async function operate(expectedRevision, action) {
    if (active.has(loc.directory)) fail('PREFLIGHT_BUSY');
    active.add(loc.directory);
    try {
      let state = await head(loc);
      if (state.revision !== expectedRevision) fail('PREFLIGHT_CONFLICT');
      if (state.status !== 'draft') fail('PREFLIGHT_FROZEN');
      const update = async changes => { state = await save(loc, state, changes); return state; };
      await action(() => state, update);
      return await view(loc, state);
    } finally { active.delete(loc.directory); }
  }
  const find = (state, itemId) => {
    const item = state.items.find(row => row.id === itemId && !row.removed);
    if (!item) fail('PREFLIGHT_ITEM_NOT_FOUND');
    return item;
  };
  async function processItem(get, update, item, source, approvePublicFetch) {
    if (item.attempts.length >= 16) fail('PREFLIGHT_ATTEMPT_LIMIT');
    const acquisitionId = item.kind === 'web' ? 'pf-' + randomUUID().replaceAll('-', '') : null;
    const attempt = {id: randomUUID(), startedAt: now(), finishedAt: null, status: 'processing',
      code: null, acquisitionId, manifestSha256: null};
    item = {...item, status: 'processing', code: null, manifestSha256: null, attempts: [...item.attempts, attempt]};
    const exists = get().items.some(row => row.id === item.id);
    await update({items: exists ? get().items.map(row => row.id === item.id ? item : row) : [...get().items, item]});
    let result, status = 'ready', code = null;
    try {
      if (source?.failure) throw source.failure;
      if (item.kind === 'pdf' && get().items.some(row => row.id !== item.id && !row.removed && row.status === 'ready' && row.kind === 'pdf')) fail('PROJECT_SOURCE_LIMIT_PDFS');
      result = item.kind === 'web' ? await acquireProjectWebSources({projectDir: loc.projectDir, acquisitionId,
        urls: [item.url], approvePublicFetch: approvePublicFetch === true}) :
        await importUploadedProjectSource({projectDir: loc.projectDir, bytes: source.bytes, name: item.name});
      if (!describeBundle(result).readablePages) fail(item.kind === 'pdf' ? 'PDF_NO_TEXT_LAYER' : 'PROJECT_SOURCE_EMPTY_OR_BINARY');
    } catch (error) {
      code = errorCode(error); status = 'failed';
      if (item.kind === 'web' && !['WEB_ACQUISITION_APPROVAL_REQUIRED', 'WEB_URL_INVALID', 'WEB_ACQUISITION_SELECTION_INVALID'].includes(code) &&
        (!error.acquisition || error.acquisition.unknownRequests !== 0 || error.acquisition.dispatchOutcomeKnown === false)) status = 'unknown';
    }
    const manifestSha256 = status === 'ready' ? result.manifestSha256 : null;
    const finished = {...item, status, code, manifestSha256, attempts: [...item.attempts.slice(0, -1),
      {...attempt, status, code, manifestSha256, finishedAt: now()}]};
    await update({items: get().items.map(row => row.id === item.id ? finished : row)});
  }
  function newItem(kind, name, sourceKey, url = null) {
    return {id: 'm' + randomUUID().replaceAll('-', '').slice(0, 24), kind, name, sourceKey, url,
      removed: false, status: 'processing', manifestSha256: null, code: null, attempts: []};
  }
  async function addUploads(get, update, files) {
    for (const file of files) {
      if (!validName(file.name) || !Buffer.isBuffer(file.bytes) && !file.failure) fail('PREFLIGHT_FILE_INVALID');
      const kind = kindFor(file.name), sourceKey = kind + ':' + (file.failure ? file.unavailableKey : sha256(file.bytes));
      const previous=get().items.find(item=>item.sourceKey===sourceKey);
      if(previous){
        if(previous.removed)await update({items:get().items.map(item=>item.id===previous.id?{...item,removed:false}:item)});
        continue;
      }
      if (get().items.length >= 64) fail('PREFLIGHT_ITEM_LIMIT');
      await processItem(get, update, newItem(kind, file.name, sourceKey), file, false);
    }
  }
  return Object.freeze({
    read: async () => view(loc, await head(loc)),
    async addFiles({files, expectedRevision}) {
      if (!Array.isArray(files) || !files.length || files.length > 64) fail('PREFLIGHT_FILE_INVALID');
      return operate(expectedRevision, (get, update) => addUploads(get, update, files));
    },
    async addLocalFiles({files, expectedRevision}) {
      if (!Array.isArray(files) || !files.length || files.length > 64 || files.some(file => typeof file !== 'string')) fail('PREFLIGHT_FILE_INVALID');
      return operate(expectedRevision, async (get, update) => {
        for (const file of files) {
          let input;
          try { input = await readSelectedProjectFile({file}); }
          catch (failure) { input = {name: basename(file), failure, unavailableKey: sha256(file)}; }
          await addUploads(get, update, [input]);
        }
      });
    },
    async addUrls({urls, expectedRevision, approvePublicFetch = false}) {
      if (!Array.isArray(urls) || !urls.length || urls.length > 64) fail('PREFLIGHT_URL_INVALID');
      if(urls.some(url=>typeof url!=='string'||!url||url.length>2048||/[\u0000-\u001f]/.test(url)))fail('PREFLIGHT_URL_INVALID');
      return operate(expectedRevision, async (get, update) => {
        for (const original of urls) {
          let url=original,failure=null;
          try{url=ownerDocumentUrl(original);}catch(error){failure=error;}
          const sourceKey = 'web:' + sha256(url);
          const previous=get().items.find(item=>item.sourceKey===sourceKey);
          if(previous){
            if(previous.removed)await update({items:get().items.map(item=>item.id===previous.id?{...item,removed:false}:item)});
            continue;
          }
          if (get().items.length >= 64) fail('PREFLIGHT_ITEM_LIMIT');
          await processItem(get, update, newItem('web', failure?'无效网页链接':new URL(url).hostname.slice(0,200), sourceKey, url),
            failure?{failure}:null, approvePublicFetch);
        }
      });
    },
    async remove({itemId, expectedRevision}) {
      return operate(expectedRevision, async (get, update) => {
        find(get(), itemId);
        await update({items: get().items.map(item => item.id === itemId ? {...item, removed: true} : item),
          primaryId: get().primaryId === itemId ? null : get().primaryId});
      });
    },
    async markPrimary({itemId, expectedRevision}) {
      return operate(expectedRevision, async (get, update) => {
        if (itemId !== null && find(get(), itemId).status !== 'ready') fail('PREFLIGHT_PRIMARY_NOT_READY');
        await update({primaryId: itemId});
      });
    },
    async repairFile({itemId, name, bytes, expectedRevision}) {
      if (!validName(name) || !Buffer.isBuffer(bytes)) fail('PREFLIGHT_FILE_INVALID');
      return operate(expectedRevision, async (get, update) => {
        const prior = find(get(), itemId);
        if (prior.status !== 'failed' || prior.kind === 'web') fail('PREFLIGHT_RETRY_FAILED_ONLY');
        const kind = kindFor(name), sourceKey = kind + ':' + sha256(bytes);
        if (get().items.some(item => item.id !== itemId && item.sourceKey === sourceKey)) fail('PREFLIGHT_DUPLICATE');
        await processItem(get, update, {...prior, name, kind, sourceKey}, {bytes}, false);
      });
    },
    async retryFailed({itemIds, expectedRevision, approvePublicFetch = false}) {
      if (itemIds !== undefined && (!Array.isArray(itemIds) || !itemIds.length || new Set(itemIds).size !== itemIds.length)) fail('PREFLIGHT_ITEM_INVALID');
      return operate(expectedRevision, async (get, update) => {
        const selected = itemIds ? itemIds.map(itemId => find(get(), itemId)) : get().items.filter(item => !item.removed && item.status === 'failed' && item.kind === 'web');
        if (selected.some(item => item.status !== 'failed' || item.kind !== 'web')) fail('PREFLIGHT_RETRY_FAILED_ONLY');
        for (const item of selected) await processItem(get, update, item, null, approvePublicFetch);
      });
    },
    async repairUrl({itemId,url,expectedRevision,approvePublicFetch=false}) {
      url=ownerDocumentUrl(url);
      return operate(expectedRevision,async(get,update)=>{
        const prior=find(get(),itemId),sourceKey='web:'+sha256(url);
        if(prior.kind!=='web'||prior.status!=='failed')fail('PREFLIGHT_RETRY_FAILED_ONLY');
        if(get().items.some(item=>item.id!==itemId&&item.sourceKey===sourceKey))fail('PREFLIGHT_DUPLICATE');
        await processItem(get,update,{...prior,url,name:new URL(url).hostname.slice(0,200),sourceKey},null,approvePublicFetch);
      });
    },
    async reconcile({itemId, expectedRevision}) {
      return operate(expectedRevision, async (get, update) => {
        const item = find(get(), itemId);
        if (item.kind !== 'web' || !['processing', 'unknown'].includes(item.status)) fail('PREFLIGHT_RECONCILE_SCOPE');
        const attempt = item.attempts.at(-1);
        let saved;try { saved = await inspectWebAcquisition({projectDir: loc.projectDir, acquisitionId: attempt.acquisitionId}); }
        catch { saved = {status: 'unknown'}; }
        let status = 'unknown', code = 'PREFLIGHT_OUTCOME_UNKNOWN', manifestSha256 = null;
        if (saved.status === 'succeeded') { status = 'ready'; code = null; manifestSha256 = saved.manifestSha256; }
        else if (saved.status === 'failed' && saved.unknownRequests === 0 && saved.dispatchOutcomeKnown !== false) { status = 'failed'; code = saved.code; }
        const next = {...item, status, code, manifestSha256, attempts: [...item.attempts.slice(0, -1),
          {...attempt, status, code, manifestSha256, finishedAt: now()}]};
        await update({items: get().items.map(row => row.id === itemId ? next : row)});
      });
    },
    async preview({itemId, page = 1}) {
      const item = find(await head(loc), itemId);
      if (item.status !== 'ready' || !Number.isInteger(page) || page < 1) fail('PREFLIGHT_PREVIEW_UNAVAILABLE');
      const bundle = await loadProjectSources({projectDir: loc.projectDir, manifestSha256: item.manifestSha256});
      const pages = bundle.pdfSnapshot?.pages ?? bundle.catalog?.documents[0]?.pages ?? [];
      if (page > pages.length) fail('PREFLIGHT_PAGE_INVALID');
      return {itemId, name: item.name, kind: item.kind, page, pages: pages.length, text: pages[page - 1],
        manifestSha256: item.manifestSha256, extraction: item.kind === 'pdf' ? 'text-layer; no OCR or visual inspection' : 'existing-source-extractor'};
    },
    async freeze({expectedRevision}) {
      const current = await head(loc);
      if (current.status === 'frozen' && current.revision === expectedRevision) return view(loc, current);
      return operate(expectedRevision, async (get, update) => {
        const selected = get().items.filter(item => !item.removed);
        if (!selected.length || selected.some(item => item.status !== 'ready')) fail('PREFLIGHT_NOT_READY');
        const primary = selected.find(item => item.id === get().primaryId);
        const bundle = await freezeProjectSourceSelection({projectDir: loc.projectDir, members: selected.map(item => item.manifestSha256),
          primaryManifestSha256: primary?.manifestSha256 ?? null});
        await update({status: 'frozen', frozen: {manifestSha256: bundle.manifestSha256, itemIds: selected.map(item => item.id),
          primaryItemId: get().primaryId, confirmedAt: now()}});
      });
    },
  });
}
