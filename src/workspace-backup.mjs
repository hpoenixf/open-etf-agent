import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openArtifactStore } from './artifacts.mjs';
import { committedPublicationEvent } from './publication.mjs';
import { deliveryCanonical, deliverySha256 } from './research-delivery-parts.mjs';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from './storage-files.mjs';
import { sha256 } from './source.mjs';

// A transport of existing, committed outputs. No Session, task definition,
// provider configuration, authorization or execution authority is restored.
export const WORKSPACE_BACKUP_SCHEMA = 'research-workspace-backup@1';
export const WORKSPACE_BACKUP_MARKER = '.workspace-backup.json';
export const WORKSPACE_BACKUP_EXCLUSIONS = Object.freeze([
  'credentials', 'project-configuration', 'holdings-stores', 'memory-stores',
  'outbound-rules', 'active-tasks', 'sessions-and-prompts', 'raw-logs', 'protected-outputs',
]);
export const WORKSPACE_BACKUP_LIMITS = Object.freeze({ outputs: 200, files: 4000, fileBytes: 16 * 1024 * 1024, totalBytes: 128 * 1024 * 1024, manifestBytes: 2 * 1024 * 1024 });
const outputSchema = 'portable-research-output@1';
const statuses = ['completed', 'failed', 'cancelled'];
const outputKinds = ['report', 'published-answer', 'degraded-answer', 'partial-answer'];
const json = value => Buffer.from(deliveryCanonical(value) + '\n');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
const fail = code => { throw Object.assign(new Error(code), { code }); };
const abort = signal => signal?.throwIfAborted();
const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(value) ? value : null;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const outputPath = value => typeof value === 'string' && /^outputs\/run-[A-Za-z0-9_-]{1,90}$/.test(value);
const memberPath = value => typeof value === 'string' && /^outputs\/run-[A-Za-z0-9_-]{1,90}\/(?:report\.md|manifest\.json|portable-output\.json|artifacts\/(?:objects\/[a-f0-9]{64}\.(?:md|html|csv|svg|pdf|bin)|(?:records|revisions)\/[a-f0-9]{64}\.json))$/.test(value);

async function exists(path) {
  try { return await lstat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function readBytes(root, name, limit = WORKSPACE_BACKUP_LIMITS.fileBytes) {
  const path = resolve(root, name);
  if (path === resolve(root) || relative(resolve(root), path).startsWith('..')) fail('WORKSPACE_BACKUP_PATH');
  await safeDirectory(dirname(path));
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) fail('WORKSPACE_BACKUP_UNSAFE_FILE');
    const bytes = Buffer.alloc(Math.min(limit + 1, stat.size + 1));
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length !== stat.size || length > limit) fail('WORKSPACE_BACKUP_CHANGED_FILE');
    return bytes.subarray(0, length);
  } finally { await handle.close(); }
}

function decode(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('WORKSPACE_BACKUP_INVALID_JSON'); }
}

async function inventory(root, limit = WORKSPACE_BACKUP_LIMITS.files + 1) {
  const files = [], directories = [];
  async function walk(directory, prefix) {
    await safeDirectory(directory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) fail('WORKSPACE_BACKUP_UNSAFE_FILE');
      if (entry.isDirectory()) { directories.push(name); await walk(join(directory, entry.name), name); }
      else if (entry.isFile()) files.push(name);
      else fail('WORKSPACE_BACKUP_UNSAFE_FILE');
      if (files.length + directories.length > limit * 3) fail('WORKSPACE_BACKUP_LIMIT');
    }
  }
  await walk(root, '');
  return { files: files.sort(), directories: directories.sort() };
}

function validateManifest(bytes) {
  const manifest = decode(bytes);
  if (!exact(manifest, ['schemaVersion', 'projectId', 'exclusions', 'omitted', 'outputs', 'files', 'checksum'])) fail('WORKSPACE_BACKUP_MANIFEST');
  const { checksum, ...payload } = manifest;
  if (manifest.schemaVersion !== WORKSPACE_BACKUP_SCHEMA || !uuid(manifest.projectId) || checksum !== sha256(json(payload)) ||
      !bytes.equals(json(manifest)) || !isDeepStrictEqual(manifest.exclusions, WORKSPACE_BACKUP_EXCLUSIONS) ||
      !exact(manifest.omitted, ['active', 'protected', 'undelivered']) || Object.values(manifest.omitted).some(n => !Number.isSafeInteger(n) || n < 0) ||
      !Array.isArray(manifest.outputs) || manifest.outputs.length > WORKSPACE_BACKUP_LIMITS.outputs ||
      !Array.isArray(manifest.files) || manifest.files.length > WORKSPACE_BACKUP_LIMITS.files) fail('WORKSPACE_BACKUP_MANIFEST');
  const ids = new Set(), roots = new Set(), names = new Set();
  for (const output of manifest.outputs) {
    if (!exact(output, ['runId', 'directory', 'status', 'kind']) || !id(output.runId) || !outputPath(output.directory) ||
        !statuses.includes(output.status) || !outputKinds.includes(output.kind) || ids.has(output.runId) || roots.has(output.directory)) fail('WORKSPACE_BACKUP_MANIFEST');
    ids.add(output.runId); roots.add(output.directory);
  }
  let total = 0;
  for (const file of manifest.files) {
    if (!exact(file, ['path', 'sha256', 'bytes']) || !memberPath(file.path) || !roots.has(file.path.split('/').slice(0, 2).join('/')) ||
        names.has(file.path) || !hash(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > WORKSPACE_BACKUP_LIMITS.fileBytes) fail('WORKSPACE_BACKUP_MANIFEST');
    names.add(file.path); total += file.bytes;
  }
  if (total > WORKSPACE_BACKUP_LIMITS.totalBytes || !isDeepStrictEqual(manifest.files.map(f => f.path), [...names].sort()) ||
      !isDeepStrictEqual(manifest.outputs.map(o => o.runId), [...ids].sort())) fail('WORKSPACE_BACKUP_MANIFEST');
  for (const output of manifest.outputs) if (!names.has(output.directory + '/portable-output.json')) fail('WORKSPACE_BACKUP_MANIFEST');
  return manifest;
}

function validateOutputRecord(record, entry) {
  if (!exact(record, ['schemaVersion', 'runId', 'kind', 'status', 'code', 'receipt', 'publication', 'delivery', 'charts']) ||
      record.schemaVersion !== outputSchema || record.runId !== entry.runId || record.kind !== entry.kind || record.status !== entry.status ||
      (record.code !== null && record.code !== safeCode(record.code)) || !Array.isArray(record.charts) || record.charts.length > 32 ||
      record.charts.some(view => view?.schemaVersion !== 'financial-chart-view@1' || !hash(view.integrity))) fail('WORKSPACE_BACKUP_OUTPUT');
  if (record.publication !== null) {
    if (!exact(record.publication, ['receipt', 'content']) || record.publication.receipt?.runId !== record.runId || record.publication.receipt?.rootId !== record.runId) fail('WORKSPACE_BACKUP_OUTPUT');
    committedPublicationEvent(record.publication);
  }
  if (!Array.isArray(record.delivery) || record.delivery.length > 32) fail('WORKSPACE_BACKUP_OUTPUT');
  let previousHash = null;
  for (const [index, part] of record.delivery.entries()) {
    const receipt = part?.receipt;
    if (!exact(part, ['receipt', 'content']) || !exact(part.content, ['text', 'citations', 'charts']) ||
        !exact(receipt, ['schemaVersion', 'runId', 'rootId', 'partId', 'callId', 'ordinal', 'payloadHash', 'textHash', 'previousHash', 'chainHash']) ||
        receipt.schemaVersion !== 'research-delivery-receipt@1' || receipt.runId !== record.runId || receipt.rootId !== record.runId ||
        receipt.ordinal !== index + 1 || receipt.previousHash !== previousHash || !hash(receipt.chainHash) ||
        receipt.payloadHash !== deliverySha256(deliveryCanonical(part.content)) || receipt.textHash !== deliverySha256(part.content.text) ||
        typeof part.content.text !== 'string' || !Array.isArray(part.content.citations) || !Array.isArray(part.content.charts)) fail('WORKSPACE_BACKUP_OUTPUT');
    previousHash = receipt.chainHash;
  }
  if (record.kind === 'report' ? !record.receipt : record.receipt !== null) fail('WORKSPACE_BACKUP_OUTPUT');
  if (!record.receipt && !record.publication && !record.delivery.length) fail('WORKSPACE_BACKUP_OUTPUT');
  return record;
}

async function verifyOutput(root, entry, memberNames) {
  const directory = join(root, entry.directory);
  const record = validateOutputRecord(decode(await readBytes(directory, 'portable-output.json')), entry);
  const reachable = new Set([entry.directory + '/portable-output.json']);
  let report = null, revision = null;
  if (record.receipt) {
    const store = await openArtifactStore({ directory, readOnly: true });
    revision = await store.readRevision(record.receipt.revisionId);
    const artifact = await store.read(revision.reportId);
    if (record.receipt.artifactId !== revision.reportId || record.receipt.sha256 !== artifact.sha256 ||
        record.receipt.fileId !== 'sha256:' + artifact.sha256 || record.receipt.bytes !== artifact.bytes.length ||
        record.receipt.path !== 'report.md' || !isDeepStrictEqual(record.receipt.attachmentIds, revision.attachmentIds)) fail('WORKSPACE_BACKUP_REPORT');
    const savedManifest = decode(await readBytes(directory, 'manifest.json'));
    const savedReport = await readBytes(directory, 'report.md');
    if (savedManifest.schemaVersion !== 'open-etf-report@1' || !isDeepStrictEqual(savedManifest.receipt, record.receipt) ||
        !isDeepStrictEqual(savedManifest.sources, revision.sources) || !savedReport.equals(artifact.bytes)) fail('WORKSPACE_BACKUP_REPORT');
    reachable.add(entry.directory + '/report.md'); reachable.add(entry.directory + '/manifest.json');
    reachable.add(entry.directory + '/artifacts/revisions/' + revision.revisionId.slice('revision:sha256:'.length) + '.json');
    for (const artifactId of [revision.reportId, ...revision.attachmentIds]) {
      const item = await store.read(artifactId);
      reachable.add(entry.directory + '/' + item.contentPath);
      reachable.add(entry.directory + '/artifacts/records/' + artifactId.slice('artifact:sha256:'.length) + '.json');
    }
    report = { artifactId: revision.reportId, sha256: artifact.sha256, bytes: artifact.bytes.length, text: artifact.bytes.toString('utf8') };
  }
  const declared = memberNames.filter(name => name.startsWith(entry.directory + '/'));
  if (!isDeepStrictEqual([...reachable].sort(), declared.sort())) fail('WORKSPACE_BACKUP_UNREACHABLE_FILE');
  return { record, report, revision };
}

async function verifyTree(root, manifest, { exactFiles = true, marker = null } = {}) {
  await safeDirectory(root);
  for (const file of manifest.files) {
    const bytes = await readBytes(root, file.path);
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) fail('WORKSPACE_BACKUP_CHECKSUM');
  }
  if (exactFiles) {
    const actual = await inventory(root);
    const expected = [...manifest.files.map(file => file.path), ...(marker ? [marker] : [])].sort();
    if (!isDeepStrictEqual(actual.files, expected)) fail('WORKSPACE_BACKUP_EXTRA_FILE');
    const directories = new Set();
    for (const path of expected) { let parent = dirname(path); while (parent !== '.') { directories.add(parent); parent = dirname(parent); } }
    if (!isDeepStrictEqual(actual.directories, [...directories].sort())) fail('WORKSPACE_BACKUP_EXTRA_DIRECTORY');
  }
  const names = manifest.files.map(file => file.path);
  for (const entry of manifest.outputs) await verifyOutput(root, entry, names);
}

async function writeMember(root, path, bytes) {
  if (!memberPath(path)) fail('WORKSPACE_BACKUP_PATH');
  const parent = await ensureSafeDirectory(dirname(join(root, path)));
  await publishImmutable(parent, basename(path), bytes);
}

async function syncDirectory(path) {
  const handle = await open(path, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function syncTree(root) {
  const { directories } = await inventory(root);
  for (const path of directories.sort((a, b) => b.split('/').length - a.split('/').length)) await syncDirectory(join(root, path));
  await syncDirectory(root);
}

async function assertSeparate(source, destination) {
  source = resolve(source); destination = resolve(destination);
  const outside = path => path === '..' || path.startsWith('..' + sep);
  if (source === destination || !outside(relative(source, destination)) || !outside(relative(destination, source))) fail('WORKSPACE_BACKUP_OVERLAPPING_PATHS');
}

export async function exportResearchWorkspace({ projectDir, directory, runIds, signal } = {}) {
  projectDir = await safeDirectory(projectDir); directory = resolve(directory);
  await assertSeparate(projectDir, directory);
  await safeDirectory(dirname(directory));
  if (await exists(directory)) fail('WORKSPACE_BACKUP_DESTINATION_EXISTS');
  const { inspectResearchProject, inspectResearchTask, readResearchOutput } = await import('./research-project.mjs');
  const project = await inspectResearchProject({ projectDir });
  if (!uuid(project.projectId)) fail('WORKSPACE_BACKUP_PROJECT_ID');
  if (runIds !== undefined && (!Array.isArray(runIds) || runIds.length > WORKSPACE_BACKUP_LIMITS.outputs || runIds.some(value => !id(value)) || new Set(runIds).size !== runIds.length)) fail('WORKSPACE_BACKUP_RUN_SELECTION');
  const candidates = runIds ?? (await readdir(await safeDirectory(join(projectDir, 'tasks')))).filter(name => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.json$/.test(name)).map(name => name.slice(0, -5));
  if (candidates.length > WORKSPACE_BACKUP_LIMITS.outputs) fail('WORKSPACE_BACKUP_LIMIT');
  const stage = await mkdtemp(join(dirname(directory), '.workspace-backup-'));
  try {
    const payload = await ensureSafeDirectory(join(stage, 'files'));
    const outputs = [], members = new Map(), omitted = { active: 0, protected: 0, undelivered: 0 };
    async function add(path, bytes) {
      if (members.has(path)) { if (members.get(path).sha256 !== sha256(bytes)) fail('WORKSPACE_BACKUP_COLLISION'); return; }
      if (bytes.length < 1 || bytes.length > WORKSPACE_BACKUP_LIMITS.fileBytes || members.size >= WORKSPACE_BACKUP_LIMITS.files) fail('WORKSPACE_BACKUP_LIMIT');
      const total = [...members.values()].reduce((sum, file) => sum + file.bytes, bytes.length);
      if (total > WORKSPACE_BACKUP_LIMITS.totalBytes) fail('WORKSPACE_BACKUP_LIMIT');
      abort(signal); await writeMember(payload, path, bytes);
      members.set(path, { path, bytes: bytes.length, sha256: sha256(bytes) });
    }
    for (const runId of [...candidates].sort()) {
      abort(signal);
      const { definition, run } = await inspectResearchTask({ projectDir, runId });
      if (!run || run.status === 'active' || run.rootStatus === 'active') { omitted.active++; continue; }
      if (definition.config.documentProtection || run.definition.config.documentProtection) { omitted.protected++; continue; }
      if (!statuses.includes(run.status) || run.rootId !== run.runId || run.parentRunId !== null) fail('WORKSPACE_BACKUP_RUN_SCOPE');
      let view;
      try { view = await readResearchOutput({ projectDir, runId }); }
      catch (error) { if (error.code === 'PROJECT_REPORT_NOT_READY') { omitted.undelivered++; continue; } throw error; }
      if (!outputKinds.includes(view.kind)) fail('WORKSPACE_BACKUP_OUTPUT');
      const nativeRoot = await safeDirectory(run.directory);
      const nativeRelative = relative(projectDir, nativeRoot).split('\\').join('/');
      if (!outputPath(nativeRelative)) fail('WORKSPACE_BACKUP_OUTPUT_PATH');
      const entry = { runId: run.runId, directory: nativeRelative, status: run.status, kind: view.kind };
      const { readOwnerChartViews } = await import('./financial-chart-owner.mjs');
      const charts = await readOwnerChartViews(run, { operatorText: definition.question, chartSkill: definition.chartSkill });
      const record = { schemaVersion: outputSchema, runId: run.runId, kind: view.kind, status: run.status, code: safeCode(run.snapshot.code),
        receipt: view.receipt ?? null, publication: view.publication ? { receipt: view.publication.receipt, content: view.publication.content } : null,
        delivery: view.delivery?.parts ?? [], charts };
      validateOutputRecord(record, entry);
      await add(nativeRelative + '/portable-output.json', json(record));
      if (record.receipt) {
        const store = await openArtifactStore({ directory: nativeRoot, readOnly: true });
        const revision = await store.readRevision(record.receipt.revisionId);
        const names = new Set(['report.md', 'manifest.json', 'artifacts/revisions/' + revision.revisionId.slice('revision:sha256:'.length) + '.json']);
        for (const artifactId of [revision.reportId, ...revision.attachmentIds]) {
          const item = await store.read(artifactId);
          names.add(item.contentPath); names.add('artifacts/records/' + artifactId.slice('artifact:sha256:'.length) + '.json');
        }
        for (const name of names) await add(nativeRelative + '/' + name, await readBytes(nativeRoot, name));
      }
      // Detect a changed terminal observation; no lease or mutation is taken.
      const after = await inspectResearchTask({ projectDir, runId });
      if (after.run.status !== run.status || deliverySha256(deliveryCanonical(after.run.snapshot)) !== deliverySha256(deliveryCanonical(run.snapshot))) fail('WORKSPACE_BACKUP_SOURCE_CHANGED');
      outputs.push(entry);
    }
    const body = { schemaVersion: WORKSPACE_BACKUP_SCHEMA, projectId: project.projectId, exclusions: [...WORKSPACE_BACKUP_EXCLUSIONS], omitted, outputs,
      files: [...members.values()] };
    // Byte order is deliberately locale-independent on every machine.
    body.outputs.sort((a, b) => a.runId < b.runId ? -1 : 1); body.files.sort((a, b) => a.path < b.path ? -1 : 1);
    const bytes = json({ ...body, checksum: sha256(json(body)) });
    if (bytes.length > WORKSPACE_BACKUP_LIMITS.manifestBytes) fail('WORKSPACE_BACKUP_LIMIT');
    const manifest = validateManifest(bytes);
    await verifyTree(payload, manifest);
    await publishImmutable(stage, 'manifest.json', bytes);
    await syncTree(stage);
    abort(signal);
    // Destination was absent; a concurrent non-empty destination is never replaced.
    if (await exists(directory)) fail('WORKSPACE_BACKUP_DESTINATION_EXISTS');
    await rename(stage, directory); await syncDirectory(dirname(directory));
    return { schemaVersion: WORKSPACE_BACKUP_SCHEMA, manifestSha256: sha256(bytes), projectId: project.projectId, outputs: outputs.length,
      files: body.files.length, bytes: body.files.reduce((sum, file) => sum + file.bytes, 0), omitted, exclusions: [...WORKSPACE_BACKUP_EXCLUSIONS] };
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export async function verifyResearchWorkspaceBackup({ directory, expectedManifestSha256 } = {}) {
  directory = await safeDirectory(directory);
  if (expectedManifestSha256 !== undefined && !hash(expectedManifestSha256)) fail('WORKSPACE_BACKUP_EXPECTED_HASH');
  const root = await readdir(directory);
  if (!isDeepStrictEqual(root.sort(), ['files', 'manifest.json'])) fail('WORKSPACE_BACKUP_EXTRA_FILE');
  const bytes = await readBytes(directory, 'manifest.json', WORKSPACE_BACKUP_LIMITS.manifestBytes);
  const manifest = validateManifest(bytes), manifestSha256 = sha256(bytes);
  if (expectedManifestSha256 !== undefined && expectedManifestSha256 !== manifestSha256) fail('WORKSPACE_BACKUP_CHECKSUM');
  await verifyTree(join(directory, 'files'), manifest);
  return { schemaVersion: WORKSPACE_BACKUP_SCHEMA, manifestSha256, manifest, verified: true };
}

async function targetState(projectDir, candidate) {
  const stat = await exists(projectDir);
  if (!stat) return { state: 'absent', fingerprint: sha256('absent'), conflicts: [] };
  await safeDirectory(projectDir);
  const entries = (await readdir(projectDir)).sort();
  if (!entries.length) return { state: 'empty', fingerprint: sha256('empty:' + stat.dev + ':' + stat.ino), conflicts: [] };
  if (entries.includes(WORKSPACE_BACKUP_MARKER)) {
    try {
      const bytes = await readBytes(projectDir, WORKSPACE_BACKUP_MARKER, WORKSPACE_BACKUP_LIMITS.manifestBytes);
      const actual = validateManifest(bytes);
      await verifyTree(projectDir, actual, { exactFiles: false });
      if (sha256(bytes) === candidate.manifestSha256) return { state: 'identical', fingerprint: sha256(bytes), conflicts: [] };
      return { state: 'conflict', fingerprint: sha256(bytes), conflicts: ['different-backup-already-restored'] };
    } catch { return { state: 'conflict', fingerprint: sha256(json(entries)), conflicts: ['existing-import-invalid-or-changed'] }; }
  }
  return { state: 'conflict', fingerprint: sha256(json(entries)), conflicts: ['existing-workspace-content'] };
}

export async function previewResearchWorkspaceImport({ directory, projectDir, expectedManifestSha256 } = {}) {
  projectDir = resolve(projectDir); await safeDirectory(dirname(projectDir));
  await assertSeparate(directory, projectDir);
  const candidate = await verifyResearchWorkspaceBackup({ directory, expectedManifestSha256 });
  const target = await targetState(projectDir, candidate);
  const previewId = sha256(json({ manifestSha256: candidate.manifestSha256, projectDir, state: target.state, fingerprint: target.fingerprint }));
  return { schemaVersion: 'research-workspace-import-preview@1', previewId, manifestSha256: candidate.manifestSha256, sourceProjectId: candidate.manifest.projectId,
    target: target.state, canRestore: target.state !== 'conflict', action: target.state === 'identical' ? 'unchanged' : target.state === 'conflict' ? 'preserve-existing' : 'restore',
    outputs: candidate.manifest.outputs.map(({ runId, kind, status }) => ({ runId, kind, status })),
    files: candidate.manifest.files.length, bytes: candidate.manifest.files.reduce((sum, file) => sum + file.bytes, 0),
    conflicts: target.conflicts, exclusions: candidate.manifest.exclusions, omitted: candidate.manifest.omitted };
}

export async function restoreResearchWorkspaceBackup({ directory, projectDir, expectedPreview, expectedManifestSha256, signal } = {}) {
  if (!hash(expectedPreview)) fail('WORKSPACE_BACKUP_PREVIEW_REQUIRED');
  projectDir = resolve(projectDir); directory = await safeDirectory(directory);
  await safeDirectory(dirname(projectDir)); await assertSeparate(directory, projectDir);
  // Each attempt owns a unique stage. There is no persistent mutex to strand
  // after SIGKILL. The preview check and atomic rename remain the only publish
  // gate; a concurrent non-empty destination is never overwritten.
  let stage;
  try {
    const preview = await previewResearchWorkspaceImport({ directory, projectDir, expectedManifestSha256 });
    if (preview.previewId !== expectedPreview) fail('WORKSPACE_BACKUP_PREVIEW_STALE');
    if (!preview.canRestore) fail('WORKSPACE_BACKUP_CONFLICT');
    if (preview.action === 'unchanged') return { ...preview, restored: false, unchanged: true };
    abort(signal);
    const candidate = await verifyResearchWorkspaceBackup({ directory, expectedManifestSha256: preview.manifestSha256 });
    stage = await mkdtemp(join(dirname(projectDir), '.workspace-restore-stage-'));
    for (const file of candidate.manifest.files) {
      abort(signal);
      const bytes = await readBytes(join(directory, 'files'), file.path);
      if (sha256(bytes) !== file.sha256 || bytes.length !== file.bytes) fail('WORKSPACE_BACKUP_CHECKSUM');
      await writeMember(stage, file.path, bytes);
    }
    await publishImmutable(stage, WORKSPACE_BACKUP_MARKER, json(candidate.manifest));
    await verifyTree(stage, candidate.manifest, { marker: WORKSPACE_BACKUP_MARKER });
    await syncTree(stage);
    const last = await previewResearchWorkspaceImport({ directory, projectDir, expectedManifestSha256: preview.manifestSha256 });
    if (last.previewId !== expectedPreview) fail('WORKSPACE_BACKUP_PREVIEW_STALE');
    abort(signal);
    // One same-filesystem rename publishes all verified files. POSIX refuses a
    // non-empty target. Existing content is never moved aside or deleted.
    try { await rename(stage, projectDir); }
    catch (error) { if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) fail('WORKSPACE_BACKUP_CONFLICT'); throw error; }
    stage = null; await syncDirectory(dirname(projectDir));
    return { ...preview, restored: true, unchanged: false, readOnly: true };
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}

export async function readImportedResearchOutput({ projectDir, runId } = {}) {
  if (!id(runId)) fail('WORKSPACE_BACKUP_RUN_SELECTION');
  projectDir = await safeDirectory(projectDir);
  const bytes = await readBytes(projectDir, WORKSPACE_BACKUP_MARKER, WORKSPACE_BACKUP_LIMITS.manifestBytes);
  const manifest = validateManifest(bytes), entry = manifest.outputs.find(output => output.runId === runId);
  if (!entry) fail('WORKSPACE_BACKUP_RUN_NOT_FOUND');
  await verifyTree(projectDir, manifest, { exactFiles: false });
  const { record, report, revision } = await verifyOutput(projectDir, entry, manifest.files.map(file => file.path));
  return { kind: record.kind, runId, status: record.status, code: record.code, receipt: record.receipt, revision, report, directory: join(projectDir, entry.directory),
    publicationStatus: record.publication ? 'published' : record.delivery.length ? 'parts-published' : 'not-published',
    ...(record.publication ? { publication: record.publication } : {}),
    ...(!report && record.publication ? { reportStatus: 'not-created', answer: { text: record.publication.content.text,
      sha256: sha256(record.publication.content.text), bytes: Buffer.byteLength(record.publication.content.text), semanticStatus: 'unreviewed', verification: 'at-publication',
      ...(record.publication.content.assessment ?? { citations: [], calculations: [], markers: [] }) } } : {}),
    ...(record.delivery.length ? { delivery: { schemaVersion: 'research-delivery@1', runId, status: record.status, code: record.code, parts: record.delivery, final: record.publication } } : {}),
    charts: record.charts, imported: { schemaVersion: WORKSPACE_BACKUP_SCHEMA, readOnly: true, sourceProjectId: manifest.projectId, manifestSha256: sha256(bytes), executionRestored: false } };
}

// Only the absence of the original task permits this adapter. A damaged live
// task or Session must never fall back to a portable snapshot.
export async function findImportedResearchOutput({ projectDir, runId } = {}) {
  if (!id(runId)) return null;
  projectDir = await safeDirectory(projectDir);
  if (await exists(join(projectDir, 'tasks', runId + '.json'))) return null;
  if (!await exists(join(projectDir, WORKSPACE_BACKUP_MARKER))) return null;
  return readImportedResearchOutput({ projectDir, runId });
}
