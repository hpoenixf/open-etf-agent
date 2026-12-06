import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sha256, normalizeDocumentCatalog } from '../../source.mjs';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from '../../storage-files.mjs';
import { openResearchMaterials } from '../../research-materials.mjs';
import { loadProjectSources } from '../../project-sources.mjs';
import { queryCurrentKnowledge, readCurrentKnowledgePage } from '../../current-knowledge.mjs';
import { prepareLinkedWebPdfSnapshot } from '../../pdf-input.mjs';
import { acquireApprovedWebPdf } from '../../web-transport.mjs';
import { ownerDocumentUrl } from '../../web-policy.mjs';
import { originalReadValue } from '../../original-read-outcome.mjs';
import { LINKED_PDF_LIMITS } from '../../pdf-parse-limits.mjs';
import { createKnowledgeIndex, queryKnowledge } from '../../knowledge.mjs';

export const FINANCIAL_REPORT_VERSION = 'financial-report@1';
export const canonical = (value) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
export const jsonBytes = (value) => Buffer.from(canonical(value) + '\n');
export const digest = (value) => sha256(jsonBytes(value));
export const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
export const validId = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
export const validHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const day = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
export const plain = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const label = (value, max = 200) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  Buffer.byteLength(value) <= max &&
  !/[\p{C}]/u.test(value);
export function keys(value, required, optional = []) {
  if (
    !plain(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail('FINANCIAL_INVALID_FIELDS');
}
export function period(value) {
  keys(value, ['label', 'kind', 'start', 'end']);
  if (
    !label(value.label, 64) ||
    !['annual', 'quarter', 'half-year', 'nine-month', 'instant'].includes(value.kind) ||
    !day(value.start) ||
    !day(value.end) ||
    value.start > value.end ||
    (value.kind === 'instant' && value.start !== value.end)
  )
    fail('FINANCIAL_INVALID_PERIOD');
  return structuredClone(value);
}

export function validateDisclosure(value) {
  keys(value, [
    'id',
    'company',
    'title',
    'announcementUrl',
    'pdfUrl',
    'period',
    'basis',
    'scope',
    'license'
  ]);
  if (
    !validId(value.id) ||
    ![value.company, value.title, value.basis, value.scope].every((value) => label(value)) ||
    !['official-reference-only', 'MIT-synthetic', 'operator-private'].includes(value.license)
  )
    fail('FINANCIAL_INVALID_DISCLOSURE');
  for (const url of [value.announcementUrl, value.pdfUrl]) {
    if (url !== null && (typeof url !== 'string' || ownerDocumentUrl(url) !== url))
      fail('FINANCIAL_INVALID_SOURCE_URL');
  }
  if (value.license === 'official-reference-only' && (!value.announcementUrl || !value.pdfUrl))
    fail('FINANCIAL_OFFICIAL_URL_REQUIRED');
  return { ...structuredClone(value), period: period(value.period) };
}

export async function readBounded(path, limit = 16777216) {
  path = resolve(path);
  await safeDirectory(dirname(path));
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit))
      fail('FINANCIAL_UNSAFE_FILE');
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const got = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!got.bytesRead) break;
      offset += got.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (
      offset > limit ||
      BigInt(offset) !== after.size ||
      ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some((key) => before[key] !== after[key])
    )
      fail('FINANCIAL_SOURCE_CHANGED');
    return bytes.subarray(0, offset);
  } finally {
    await file?.close();
  }
}
export async function readJson(path, limit) {
  let value;
  try {
    value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(path, limit))
    );
  } catch (error) {
    if (error.code) throw error;
    fail('FINANCIAL_INVALID_JSON');
  }
  return value;
}
export async function writeImmutable(directory, name, bytes) {
  await safeDirectory(directory);
  if (basename(name) !== name || name === '.' || name === '..' || name.includes('\0'))
    fail('FINANCIAL_UNSAFE_FILE');
  try {
    await publishImmutable(directory, name, bytes);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await readBounded(join(directory, name), bytes.length)).equals(bytes))
      fail('FINANCIAL_IMMUTABLE_CONFLICT');
  }
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function initializeFinancialWorkspace(directory) {
  directory = await ensureSafeDirectory(resolve(directory));
  const visible = (await readdir(directory)).filter((name) => name !== '.gitignore');
  if (visible.length) {
    await inspectFinancialWorkspace(directory);
    return { schemaVersion: FINANCIAL_REPORT_VERSION, directory };
  }
  await writeImmutable(directory, '.gitignore', Buffer.from('*\n!.gitignore\n'));
  await writeImmutable(
    directory,
    'financial-workspace.json',
    jsonBytes({ schemaVersion: FINANCIAL_REPORT_VERSION })
  );
  for (const name of ['objects', 'disclosures', 'locks', 'materials-project'])
    await ensureSafeDirectory(join(directory, name));
  await openResearchMaterials({
    projectDir: join(directory, 'materials-project'),
    projectId: 'financial-report',
    create: true
  });
  return { schemaVersion: FINANCIAL_REPORT_VERSION, directory };
}
export async function inspectFinancialWorkspace(directory) {
  directory = await safeDirectory(resolve(directory));
  const record = await readJson(join(directory, 'financial-workspace.json'), 1024);
  if (!isDeepStrictEqual(record, { schemaVersion: FINANCIAL_REPORT_VERSION }))
    fail('FINANCIAL_WORKSPACE_VERSION');
  for (const name of ['objects', 'disclosures', 'locks', 'materials-project'])
    await safeDirectory(join(directory, name));
  return directory;
}

export async function putObject(directory, value, extension = 'json') {
  if (!['json', 'pdf'].includes(extension)) fail('FINANCIAL_OBJECT_TYPE');
  const bytes = Buffer.isBuffer(value) ? value : jsonBytes(value);
  const sha = sha256(bytes);
  await writeImmutable(join(directory, 'objects'), `${sha}.${extension}`, bytes);
  return sha;
}
export async function readObject(directory, hash, extension = 'json') {
  if (!validHash(hash) || !['json', 'pdf'].includes(extension)) fail('FINANCIAL_OBJECT_REFERENCE');
  const bytes = await readBounded(join(directory, 'objects', `${hash}.${extension}`));
  if (sha256(bytes) !== hash) fail('FINANCIAL_OBJECT_CHANGED');
  return extension === 'pdf'
    ? bytes
    : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function pageRecord(snapshot, number, url, sourceRef) {
  const text = snapshot.pages[number - 1];
  const read = originalReadValue(
    { kind: 'financial-pdf-page@1', page: number, text },
    {
      ...(url ? { url } : {}),
      coverage: {
        format: 'pdf-text-layer',
        page: number,
        retainedPages: snapshot.pages.length,
        complete: Boolean(text.trim())
      }
    }
  );
  return {
    number,
    text,
    sha256: sha256(text),
    sourceRef: sourceRef ?? `pdf:${snapshot.originalSha256}:p${number}`,
    readOutcome: read.readOutcome
  };
}

async function existingDisclosure(directory, descriptor) {
  const path = join(directory, 'disclosures', descriptor.id + '.json');
  let stored;
  try {
    stored = await readJson(path, 2048);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const record = await readObject(directory, stored.recordSha256);
  if (!isDeepStrictEqual(record.disclosure, descriptor)) fail('FINANCIAL_DISCLOSURE_ID_REUSED');
  return { record, recordSha256: stored.recordSha256 };
}

async function sealDisclosure(directory, descriptor, snapshot, origin, pageSources) {
  const original = Buffer.from(snapshot.originalBase64, 'base64');
  if (original.length !== snapshot.originalBytes || sha256(original) !== snapshot.originalSha256)
    fail('FINANCIAL_ORIGINAL_CHANGED');
  await putObject(directory, original, 'pdf');
  const evidence = {
    schemaVersion: 'financial-pdf-evidence@1',
    originalSha256: snapshot.originalSha256,
    originalBytes: original.length,
    parser: snapshot.parser,
    parserWorkerSha256: snapshot.parserWorkerSha256,
    pages: snapshot.pages.map((_, index) =>
      pageRecord(snapshot, index + 1, descriptor.pdfUrl, pageSources?.[index]?.sourceId)
    ),
    tables: snapshot.tables ?? []
  };
  const evidenceSha256 = await putObject(directory, evidence);
  const record = {
    schemaVersion: 'financial-disclosure@1',
    disclosure: descriptor,
    evidenceSha256,
    originalSha256: snapshot.originalSha256,
    origin
  };
  const recordSha256 = await putObject(directory, record);
  await writeImmutable(
    join(directory, 'disclosures'),
    descriptor.id + '.json',
    jsonBytes({ recordSha256 })
  );
  return {
    id: descriptor.id,
    recordSha256,
    evidenceSha256,
    originalSha256: snapshot.originalSha256,
    pages: evidence.pages.length,
    readablePages: evidence.pages.filter((page) => page.text.trim()).length
  };
}

/** Local imports use the .20 material lifecycle and current-page protocol. */
export async function importFinancialDisclosure({ directory, disclosure, file }) {
  directory = await inspectFinancialWorkspace(directory);
  const descriptor = validateDisclosure(disclosure);
  const before = await existingDisclosure(directory, descriptor);
  if (before) {
    const bytes = await readBounded(file, LINKED_PDF_LIMITS.bytes);
    if (sha256(bytes) !== before.record.originalSha256) fail('FINANCIAL_DISCLOSURE_ID_REUSED');
    return { id: descriptor.id, recordSha256: before.recordSha256, reused: true };
  }
  const projectDir = join(directory, 'materials-project'),
    projectId = 'financial-report';
  const materials = await openResearchMaterials({ projectDir, projectId });
  const entry = await materials.import({ id: descriptor.id, file: resolve(file) });
  const selected = await materials.select({ id: descriptor.id, version: entry.versions.length });
  const bundle = await loadProjectSources({ projectDir, manifestSha256: selected.manifestSha256 });
  if (!bundle.pdfSnapshot) fail('FINANCIAL_PDF_REQUIRED');
  const pages = [];
  for (const [index, text] of bundle.pdfSnapshot.pages.entries()) {
    pages.push(
      text.trim()
        ? (
            await readCurrentKnowledgePage({
              projectDir,
              projectId,
              id: descriptor.id,
              revision: entry.revision,
              page: index + 1
            })
          ).source
        : null
    );
  }
  return sealDisclosure(
    directory,
    descriptor,
    bundle.pdfSnapshot,
    {
      kind: 'current-material',
      materialId: entry.id,
      materialRevision: entry.revision,
      manifestSha256: selected.manifestSha256
    },
    pages
  );
}

/** Existing approved transport/parser only; explicit catalog URL is the host admission. */
export async function acquireFinancialDisclosure({
  directory,
  disclosure,
  networkProfile = 'system-direct@1',
  signal
}) {
  directory = await inspectFinancialWorkspace(directory);
  const descriptor = validateDisclosure(disclosure);
  if (!descriptor.pdfUrl || descriptor.license !== 'official-reference-only')
    fail('FINANCIAL_OFFICIAL_URL_REQUIRED');
  const prior = await existingDisclosure(directory, descriptor);
  if (prior) return { id: descriptor.id, recordSha256: prior.recordSha256, reused: true };
  const response = await acquireApprovedWebPdf({
    url: descriptor.pdfUrl,
    networkProfile,
    signal,
    recordLocalTimeoutClose: true,
    classifyTemporaryHttp: true
  });
  if (
    response.requestedUrl !== descriptor.pdfUrl ||
    response.finalUrl !== descriptor.pdfUrl ||
    response.redirects.length ||
    response.contentType !== 'application/pdf'
  )
    fail('FINANCIAL_ACQUISITION_UNBOUND');
  const { snapshot } = await prepareLinkedWebPdfSnapshot(response.body, { signal });
  return sealDisclosure(directory, descriptor, snapshot, {
    kind: 'approved-web-pdf',
    requestedUrl: response.requestedUrl,
    finalUrl: response.finalUrl,
    retrievedAt: response.fetchedAt,
    networkProfile: response.networkProfile,
    requestCount: response.requestCount,
    receivedBytes: response.receivedBytes
  });
}

/** A host may hand off a locally retained official PDF plus its original transport receipt.
 * This is explicit receipt ingestion, not a network retry or a claim that this CLI downloaded it.
 * The original must match the operator's pinned SHA and the receipt's recorded bytes.
 */
export async function importRetainedFinancialDisclosure({ directory, disclosure, file, receipt }) {
  directory = await inspectFinancialWorkspace(directory);
  const descriptor = validateDisclosure(disclosure);
  keys(receipt, [
    'schemaVersion',
    'requestedUrl',
    'finalUrl',
    'retrievedAt',
    'originalSha256',
    'originalBytes',
    'transport'
  ]);
  if (
    receipt.schemaVersion !== 'retained-public-pdf@1' ||
    receipt.requestedUrl !== descriptor.pdfUrl ||
    receipt.finalUrl !== descriptor.pdfUrl ||
    !validHash(receipt.originalSha256) ||
    !Number.isFinite(Date.parse(receipt.retrievedAt)) ||
    !label(receipt.transport, 100) ||
    descriptor.license !== 'official-reference-only'
  )
    fail('FINANCIAL_RETAINED_RECEIPT');
  const bytes = await readBounded(file, LINKED_PDF_LIMITS.bytes);
  if (sha256(bytes) !== receipt.originalSha256 || bytes.length !== receipt.originalBytes)
    fail('FINANCIAL_ORIGINAL_CHANGED');
  const prior = await existingDisclosure(directory, descriptor);
  if (prior) {
    if (prior.record.originalSha256 !== receipt.originalSha256)
      fail('FINANCIAL_DISCLOSURE_ID_REUSED');
    return { id: descriptor.id, recordSha256: prior.recordSha256, reused: true };
  }
  const { snapshot } = await prepareLinkedWebPdfSnapshot(bytes);
  return sealDisclosure(directory, descriptor, snapshot, {
    kind: 'operator-retained-public-pdf',
    receipt: structuredClone(receipt)
  });
}

export async function loadFinancialDisclosure({ directory, id, recordSha256 }) {
  if (!validId(id)) fail('FINANCIAL_DISCLOSURE_ID');
  directory = await inspectFinancialWorkspace(directory);
  if (recordSha256 === undefined) {
    const reference = await readJson(join(directory, 'disclosures', id + '.json'), 2048);
    keys(reference, ['recordSha256']);
    recordSha256 = reference.recordSha256;
  }
  const record = await readObject(directory, recordSha256);
  keys(record, ['schemaVersion', 'disclosure', 'evidenceSha256', 'originalSha256', 'origin']);
  const disclosure = validateDisclosure(record.disclosure);
  if (
    record.schemaVersion !== 'financial-disclosure@1' ||
    disclosure.id !== id ||
    !validHash(record.originalSha256)
  )
    fail('FINANCIAL_DISCLOSURE_CHANGED');
  const evidence = await readObject(directory, record.evidenceSha256),
    original = await readObject(directory, record.originalSha256, 'pdf');
  validateFinancialEvidence(evidence, original);
  if (evidence.originalSha256 !== record.originalSha256) fail('FINANCIAL_DISCLOSURE_CHANGED');
  return { recordSha256, record, evidence, original };
}

export function validateFinancialEvidence(evidence, original) {
  keys(evidence, [
    'schemaVersion',
    'originalSha256',
    'originalBytes',
    'parser',
    'parserWorkerSha256',
    'pages',
    'tables'
  ]);
  if (
    evidence.schemaVersion !== 'financial-pdf-evidence@1' ||
    evidence.originalSha256 !== sha256(original) ||
    evidence.originalBytes !== original.length ||
    original.length > LINKED_PDF_LIMITS.bytes ||
    !original.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
    !validHash(evidence.parserWorkerSha256) ||
    !label(evidence.parser, 80) ||
    !Array.isArray(evidence.pages) ||
    !evidence.pages.length ||
    evidence.pages.length > LINKED_PDF_LIMITS.pages ||
    !Array.isArray(evidence.tables)
  )
    fail('FINANCIAL_EVIDENCE_CHANGED');
  let size = 0;
  for (const [index, page] of evidence.pages.entries()) {
    keys(page, ['number', 'text', 'sha256', 'sourceRef', 'readOutcome']);
    if (
      page.number !== index + 1 ||
      typeof page.text !== 'string' ||
      !page.text.isWellFormed() ||
      page.text.includes('\0') ||
      Buffer.byteLength(page.text) > LINKED_PDF_LIMITS.pageTextBytes ||
      page.sha256 !== sha256(page.text) ||
      !label(page.sourceRef, 250) ||
      page.readOutcome?.schemaVersion !== 'original-read-outcome@1' ||
      page.readOutcome.citation !== (page.text.trim() ? 'original-read' : 'link-only')
    )
      fail('FINANCIAL_EVIDENCE_CHANGED');
    size += Buffer.byteLength(page.text);
  }
  if (size > LINKED_PDF_LIMITS.totalTextBytes) fail('FINANCIAL_EVIDENCE_CHANGED');
  return evidence;
}

export async function readFinancialPage({ directory, id, page, recordSha256 }) {
  const value = await loadFinancialDisclosure({ directory, id, recordSha256 });
  if (!Number.isSafeInteger(page) || page < 1 || page > value.evidence.pages.length)
    fail('FINANCIAL_PAGE_NOT_FOUND');
  const source = value.evidence.pages[page - 1];
  return {
    schemaVersion: 'financial-report-page@1',
    disclosureId: id,
    recordSha256: value.recordSha256,
    originalSha256: value.record.originalSha256,
    page,
    pageCount: value.evidence.pages.length,
    ...source,
    lines: source.text.split('\n').map((text, index) => ({ line: index + 1, text })),
    tables: value.evidence.tables[page - 1] ?? []
  };
}

export async function searchFinancialMaterials({ directory, query }) {
  directory = await inspectFinancialWorkspace(directory);
  return queryCurrentKnowledge({
    projectDir: join(directory, 'materials-project'),
    projectId: 'financial-report',
    query
  });
}

/** Bounded lexical discovery over one selected immutable disclosure. The
 * existing knowledge index owns ranking; the map preserves physical PDF pages.
 * Discovery text never replaces a page read or its evidence identity.
 */
export async function findFinancialEvidence({ directory, id, query }) {
  if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 512)
    fail('FINANCIAL_SEARCH_QUERY');
  const source = await loadFinancialDisclosure({ directory, id });
  const readable = source.evidence.pages.filter((page) => page.text.trim()),
    documents = [],
    mapping = new Map();
  for (let offset = 0; offset < readable.length; offset += 16) {
    const group = readable.slice(offset, offset + 16),
      documentId = id + '-part-' + (offset / 16 + 1);
    // Glyph-separated originals retain their exact pages for every read. A
    // lexical discovery projection may join one-character parser items only.
    const projection = (page) => {
      const items = page.text.split('\n');
      return items.length > 32 &&
        items.filter((text) => text.length <= 1).length / items.length > 0.95
        ? items.join('')
        : page.text;
    };
    documents.push({
      id: documentId,
      name: source.record.disclosure.title,
      version: source.record.originalSha256,
      pages: group.map(projection)
    });
    mapping.set(documentId, group);
  }
  if (!documents.length)
    return {
      schemaVersion: 'financial-evidence-query@1',
      id,
      query,
      status: 'no-evidence',
      sources: [],
      algorithm: 'bm25'
    };
  const catalog = normalizeDocumentCatalog({
    schemaVersion: 'document-catalog@1',
    id: 'financial-' + source.record.originalSha256,
    documents
  });
  const index = createKnowledgeIndex({
    catalog,
    allowedDocuments: documents.map((document) => document.id),
    config: { algorithm: 'bm25', maxResults: 8 }
  });
  const result = queryKnowledge(index, { query });
  return {
    schemaVersion: 'financial-evidence-query@1',
    id,
    query,
    status: result.status,
    algorithm: 'bm25',
    indexSha256: index.indexSha256,
    coverage: result.coverage,
    sources: result.sources.map((hit) => {
      const page = mapping.get(hit.documentId)[hit.page - 1];
      return {
        disclosureId: id,
        recordSha256: source.recordSha256,
        originalSha256: source.record.originalSha256,
        page: page.number,
        pageSha256: page.sha256,
        sourceRef: page.sourceRef,
        readOutcome: page.readOutcome,
        discoveryOnly: true,
        readCommand: `page --id ${id} --number ${page.number}`
      };
    })
  };
}

export async function listFinancialDisclosures(directory) {
  directory = await inspectFinancialWorkspace(directory);
  const files = (await readdir(join(directory, 'disclosures'))).sort();
  const list = [];
  for (const file of files) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.json$/.test(file)) fail('FINANCIAL_DISCLOSURE_CHANGED');
    const { record, recordSha256, evidence } = await loadFinancialDisclosure({
      directory,
      id: file.slice(0, -5)
    });
    list.push({
      ...record.disclosure,
      recordSha256,
      originalSha256: record.originalSha256,
      pages: evidence.pages.length,
      readablePages: evidence.pages.filter((page) => page.text.trim()).length
    });
  }
  return { schemaVersion: 'financial-disclosure-list@1', disclosures: list };
}
