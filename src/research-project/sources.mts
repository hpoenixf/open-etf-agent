import { validWebTextPage } from '../web-text-pages.mjs';
import { open, constants, realpath, mkdir, lstat } from 'node:fs/promises';
import { resolve, join, dirname, basename, extname } from 'node:path';
import { sha256, normalizeDocumentCatalog, documentCatalogBinding } from '../source.mjs';
import { publishImmutable } from '../storage-files.mjs';
import {
  preparePdfSnapshot,
  prepareUploadedPdfSnapshot,
  normalizePdfSnapshot,
  pdfSnapshotBinding
} from '../pdf-input.mjs';
import { normalizeWebProvenance, webDocumentIdentity, webOriginalBytes } from '../web-source.mjs';
import {
  normalizeWebAcquisitionPlan,
  validateWebTransportRecord,
  acquisitionHash,
  ACQUISITION_LIMITS
} from '../web-acquisition-records.mjs';

type SourceFile = {
  kind: 'text' | 'pdf';
  name: string;
  originalSha256: string;
  originalBytes: number;
  snapshotSha256: string | null;
  // Recomputed from the original bytes when opening a selection.
  pageMap: ReturnType<typeof pageMapFor> | null;
};
type FileBindings = {
  files: SourceFile[];
  catalogBinding: ReturnType<typeof documentCatalogBinding> | null;
  pdfBinding: ReturnType<typeof pdfSnapshotBinding> | null;
};
type LocalManifest = FileBindings & {
  schemaVersion: 'project-sources@1';
  webEntries?: never;
};
type WebManifest = FileBindings & {
  schemaVersion: 'project-sources@2';
  webEntries: { receiptSha256: string; snapshotSha256: string }[];
  acquisition: {
    projectId: string;
    id: string;
    admissionSha256: string;
    baseManifestSha256: string | null;
  };
};
type Manifest = LocalManifest | WebManifest;
type Selection = { projectDir?: string; signal?: AbortSignal };
type Directories = Awaited<ReturnType<typeof directories>>;
type SourceDocument = {
  id: string;
  name: string;
  version: string;
  pages: readonly string[];
  web?: ReturnType<typeof normalizeWebProvenance>;
  originalBase64?: string;
};
type WebObservation = {
  body: Buffer;
  pages: readonly string[];
  requestedUrl: string;
  finalUrl: string;
  fetchedAt: string;
  originalMediaType: string;
  extraction: { profile: string; coverage: string; visualInspection: string };
  redirects: readonly unknown[];
  robots: readonly unknown[];
  requestCount: number;
  networkProfile?: string;
  dnsObservations?: readonly unknown[];
  receivedBytes?: number;
  proxyConnectionAttempts?: number;
};

export const PROJECT_SOURCE_LIMITS = Object.freeze({
  files: 64,
  originalBytes: 1048576,
  pageBytes: 64000,
  pages: 16,
  catalogBytes: 1048576,
  pdfs: 1
});
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (value: unknown, keys: string) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys.split(',').sort().join(',');
const cancel = (signal?: AbortSignal) => {
  if (signal?.aborted) fail('PROJECT_SOURCE_CANCELLED');
};
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
async function safeDirectory(path: string, create = false) {
  path = resolve(path);
  try {
    if (create) {
      try {
        await lstat(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        await safeDirectory(dirname(path), true);
        await mkdir(path).catch((e) => {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        });
      }
    }
    if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
      fail('PROJECT_SOURCE_UNSAFE_PATH');
    return path;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code?.startsWith('PROJECT_SOURCE_')) throw e;
    fail('PROJECT_SOURCE_UNAVAILABLE');
  }
}
async function readBounded(path: string, limit: number, signal?: AbortSignal) {
  let handle;
  try {
    cancel(signal);
    path = resolve(path);
    if ((await realpath(path)) !== path) fail('PROJECT_SOURCE_UNSAFE_PATH');
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) fail('PROJECT_SOURCE_UNSAFE_PATH');
    if (before.size > BigInt(limit)) fail('PROJECT_SOURCE_LIMIT_BYTES');
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      cancel(signal);
      const r = await handle.read(bytes, offset, bytes.length - offset);
      if (!r.bytesRead) break;
      offset += r.bytesRead;
    }
    const after = await handle.stat({ bigint: true }),
      named = await lstat(path, { bigint: true });
    if (offset > limit) fail('PROJECT_SOURCE_LIMIT_BYTES');
    if (
      (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const).some(
        (k) => before[k] !== after[k] || after[k] !== named[k]
      ) ||
      after.size !== BigInt(offset) ||
      (await realpath(path)) !== path
    )
      fail('PROJECT_SOURCE_CHANGED');
    cancel(signal);
    return bytes.subarray(0, offset);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code?.startsWith('PROJECT_SOURCE_')) throw e;
    fail(
      (e as NodeJS.ErrnoException).code === 'ELOOP'
        ? 'PROJECT_SOURCE_UNSAFE_PATH'
        : 'PROJECT_SOURCE_UNAVAILABLE'
    );
  } finally {
    await handle?.close();
  }
}
async function directories(projectDir: unknown, create: boolean) {
  if (typeof projectDir !== 'string' || !projectDir || projectDir.includes('\0'))
    fail('PROJECT_SOURCE_INVALID_INPUT');
  const root = await safeDirectory(projectDir, create);
  const sources = await safeDirectory(join(root, 'sources'), create);
  return {
    objects: await safeDirectory(join(sources, 'objects'), create),
    manifests: await safeDirectory(join(sources, 'manifests'), create)
  };
}
async function put(
  directory: string,
  bytes: Buffer,
  suffix: 'bin' | 'pdf' | 'json',
  signal?: AbortSignal
) {
  await safeDirectory(directory);
  cancel(signal);
  const digest = sha256(bytes),
    name = `${digest}.${suffix}`,
    path = join(directory, name);
  // Publish only a fully written, fsynced inode. Another importer may win the
  // link race; verify its complete bytes rather than overwriting its object.
  try {
    await publishImmutable(directory, name, bytes, signal);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const stored = await readBounded(path, bytes.length, signal);
  if (!stored.equals(bytes)) fail('PROJECT_SOURCE_HASH_MISMATCH');
  return digest;
}
function textDocument(bytes: Buffer, name: string) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail('PROJECT_SOURCE_INVALID_UTF8');
  }
  if (!text.length || text.includes('\0')) fail('PROJECT_SOURCE_EMPTY_OR_BINARY');
  const pages = [];
  let page = '',
    size = 0;
  for (const character of text) {
    const count = Buffer.byteLength(character);
    if (size + count > 64000) {
      pages.push(page);
      page = '';
      size = 0;
    }
    page += character;
    size += count;
  }
  if (page) pages.push(page);
  if (pages.length > 16) fail('PROJECT_SOURCE_LIMIT_PAGES');
  const digest = sha256(bytes);
  return { id: `text:${digest}`, name, version: `utf8-pages-v1:${digest}`, pages };
}
function pageMapFor(document: ReturnType<typeof textDocument>) {
  let offset = 0;
  return document.pages.map((text, index) => {
    const startByte = offset;
    offset += Buffer.byteLength(text);
    return { page: index + 1, startByte, endByte: offset, sha256: sha256(text) };
  });
}
function catalogFor(documents: readonly SourceDocument[]) {
  if (!documents.length) return null;
  const id = `selected:${sha256(encode(documents.map((d) => ({ id: d.id, name: d.name, version: d.version })).sort((a, b) => a.id.localeCompare(b.id))))}`;
  return normalizeDocumentCatalog({
    schemaVersion: documents.some((d) => d.web) ? 'document-catalog@2' : 'document-catalog@1',
    id,
    documents
  });
}
function validateManifest(input: unknown): Manifest {
  // Untrusted JSON: verify both manifest versions below before returning.
  const m = input as Manifest;
  if (m?.schemaVersion === 'project-sources@2') {
    if (
      !exact(m, 'schemaVersion,files,webEntries,acquisition,catalogBinding,pdfBinding') ||
      !Array.isArray(m.files) ||
      m.files.length > 64 ||
      !Array.isArray(m.webEntries) ||
      !m.webEntries.length ||
      m.webEntries.length > 16 ||
      m.files.length + m.webEntries.length > 64 ||
      !exact(m.acquisition, 'projectId,id,admissionSha256,baseManifestSha256') ||
      typeof m.acquisition.projectId !== 'string' ||
      typeof m.acquisition.id !== 'string' ||
      !hash(m.acquisition.admissionSha256) ||
      (m.acquisition.baseManifestSha256 !== null && !hash(m.acquisition.baseManifestSha256))
    )
      fail('PROJECT_SOURCE_INVALID_MANIFEST');
    if (m.files.length)
      validateManifest({
        schemaVersion: 'project-sources@1',
        files: m.files,
        catalogBinding: null,
        pdfBinding: m.pdfBinding
      });
    if (
      m.webEntries.some(
        (e) =>
          !exact(e, 'receiptSha256,snapshotSha256') ||
          !hash(e.receiptSha256) ||
          !hash(e.snapshotSha256)
      ) ||
      new Set(m.webEntries.map((e) => e.receiptSha256)).size !== m.webEntries.length
    )
      fail('PROJECT_SOURCE_INVALID_MANIFEST');
    return m;
  }
  if (
    !exact(m, 'schemaVersion,files,catalogBinding,pdfBinding') ||
    m.schemaVersion !== 'project-sources@1' ||
    !Array.isArray(m.files) ||
    !m.files.length ||
    m.files.length > 64
  )
    fail('PROJECT_SOURCE_INVALID_MANIFEST');
  const seen = new Set<string>();
  let pdfs = 0;
  for (const f of m.files) {
    if (
      !exact(f, 'kind,name,originalSha256,originalBytes,snapshotSha256,pageMap') ||
      !['text', 'pdf'].includes(f.kind) ||
      typeof f.name !== 'string' ||
      !f.name ||
      f.name.length > 200 ||
      /[\u0000-\u001f/\\]/.test(f.name) ||
      !hash(f.originalSha256) ||
      !Number.isSafeInteger(f.originalBytes) ||
      f.originalBytes < 1 ||
      f.originalBytes > 1048576 ||
      seen.has(f.originalSha256) ||
      (f.kind === 'text' ? f.snapshotSha256 !== null : !hash(f.snapshotSha256))
    )
      fail('PROJECT_SOURCE_INVALID_MANIFEST');
    seen.add(f.originalSha256);
    if (f.kind === 'pdf' && ++pdfs > 1) fail('PROJECT_SOURCE_LIMIT_PDFS');
  }
  return m;
}
// Explicit selection only. Original filesystem paths are never persisted or revisited on restore.
export async function importProjectSources({
  projectDir,
  files,
  signal
}: Selection & { files?: unknown } = {}) {
  cancel(signal);
  if (
    !Array.isArray(files) ||
    !files.length ||
    files.length > 64 ||
    files.some((p) => typeof p !== 'string' || !p || p.includes('\0') || p.includes('://'))
  )
    fail('PROJECT_SOURCE_INVALID_INPUT');
  if (files.some((p) => !['.txt', '.md', '.markdown', '.pdf'].includes(extname(p).toLowerCase())))
    fail('PROJECT_SOURCE_UNSUPPORTED_TYPE');
  if (files.filter((p) => extname(p).toLowerCase() === '.pdf').length > 1)
    fail('PROJECT_SOURCE_LIMIT_PDFS');
  const dirs = await directories(projectDir, true),
    entries: SourceFile[] = [],
    documents: SourceDocument[] = [],
    seen = new Set<string>();
  let pdfSnapshot = null;
  for (const path of files) {
    const name = basename(path);
    if (!name || name.length > 200 || /[\u0000-\u001f\\]/.test(name))
      fail('PROJECT_SOURCE_INVALID_INPUT');
    const bytes = await readBounded(path, 1048576, signal),
      digest = sha256(bytes),
      kind = extname(path).toLowerCase() === '.pdf' ? 'pdf' : 'text';
    if (seen.has(digest)) fail('PROJECT_SOURCE_DUPLICATE');
    seen.add(digest);
    let snapshotSha256 = null,
      pageMap = null;
    if (kind === 'text') {
      const document = textDocument(bytes, name);
      documents.push(document);
      pageMap = pageMapFor(document);
    }
    await put(dirs.objects, bytes, kind === 'pdf' ? 'pdf' : 'bin', signal);
    if (kind === 'pdf') {
      const selection = {
        input: { path: join(dirs.objects, `${digest}.pdf`) },
        signal
      };
      pdfSnapshot = await preparePdfSnapshot(selection);
      if (pdfSnapshot.originalSha256 !== digest) fail('PROJECT_SOURCE_HASH_MISMATCH');
      snapshotSha256 = await put(dirs.objects, encode(pdfSnapshot), 'json', signal);
    }
    entries.push({
      kind,
      name,
      originalSha256: digest,
      originalBytes: bytes.length,
      snapshotSha256,
      pageMap
    });
  }
  const catalog = catalogFor(documents),
    manifest = validateManifest({
      schemaVersion: 'project-sources@1',
      files: entries,
      catalogBinding: catalog ? documentCatalogBinding(catalog) : null,
      pdfBinding: pdfSnapshot ? pdfSnapshotBinding(pdfSnapshot) : null
    });
  const manifestSha256 = await put(dirs.manifests, encode(manifest), 'json', signal);
  return loadProjectSources({ projectDir, manifestSha256, signal });
}
// Direct upload is a host API, never a model tool or caller-owned path.
export async function importUploadedPdf({
  projectDir,
  bytes,
  name,
  signal
}: {
  projectDir: string;
  bytes: Buffer;
  name: string;
  signal?: AbortSignal;
}) {
  if (
    typeof name !== 'string' ||
    !name ||
    Buffer.byteLength(name) > 200 ||
    !/\.pdf$/i.test(name) ||
    /[\p{Cc}\p{Cf}/\\]/u.test(name)
  )
    fail('PROJECT_SOURCE_INVALID_INPUT');
  const snapshot = await prepareUploadedPdfSnapshot(bytes, { signal });
  if (!snapshot.pages.some((text: string) => text.trim())) fail('PDF_NO_TEXT_LAYER');
  const dirs = await directories(projectDir, true);
  const originalSha256 = await put(dirs.objects, bytes, 'pdf', signal);
  const snapshotSha256 = await put(dirs.objects, encode(snapshot), 'json', signal);
  const manifest = validateManifest({
    schemaVersion: 'project-sources@1',
    files: [
      {
        kind: 'pdf',
        name,
        originalSha256,
        originalBytes: bytes.length,
        snapshotSha256,
        pageMap: null
      }
    ],
    catalogBinding: null,
    pdfBinding: pdfSnapshotBinding(snapshot)
  });
  const manifestSha256 = await put(dirs.manifests, encode(manifest), 'json', signal);
  return { id: manifestSha256, name, pages: snapshot.pages.length };
}
export async function loadProjectSources({
  projectDir,
  manifestSha256,
  signal
}: Selection & { manifestSha256?: string | null } = {}) {
  cancel(signal);
  if (!hash(manifestSha256)) fail('PROJECT_SOURCE_INVALID_MANIFEST');
  const dirs = await directories(projectDir, false);
  const manifestBytes = await readBounded(
    join(dirs.manifests, `${manifestSha256}.json`),
    65536,
    signal
  );
  if (sha256(manifestBytes) !== manifestSha256) fail('PROJECT_SOURCE_HASH_MISMATCH');
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    fail('PROJECT_SOURCE_INVALID_MANIFEST');
  }
  const manifest = validateManifest(rawManifest);
  const documents: SourceDocument[] = [];
  let pdfSnapshot = null,
    webAcquisition = null;
  for (const f of manifest.files) {
    const bytes = await readBounded(
      join(dirs.objects, `${f.originalSha256}.${f.kind === 'pdf' ? 'pdf' : 'bin'}`),
      1048576,
      signal
    );
    if (bytes.length !== f.originalBytes || sha256(bytes) !== f.originalSha256)
      fail('PROJECT_SOURCE_HASH_MISMATCH');
    if (f.kind === 'text') {
      const document = textDocument(bytes, f.name);
      if (!same(f.pageMap, pageMapFor(document))) fail('PROJECT_SOURCE_BINDING_MISMATCH');
      documents.push(document);
    } else {
      if (f.pageMap !== null) fail('PROJECT_SOURCE_INVALID_MANIFEST');
      const snapshotBytes = await readBounded(
        join(dirs.objects, `${f.snapshotSha256}.json`),
        3145728,
        signal
      );
      if (sha256(snapshotBytes) !== f.snapshotSha256) fail('PROJECT_SOURCE_HASH_MISMATCH');
      try {
        pdfSnapshot = normalizePdfSnapshot(JSON.parse(snapshotBytes.toString('utf8')));
      } catch {
        fail('PROJECT_SOURCE_INVALID_SNAPSHOT');
      }
      if (
        pdfSnapshot.synthetic !== false ||
        pdfSnapshot.originalSha256 !== f.originalSha256 ||
        pdfSnapshot.originalBytes !== f.originalBytes ||
        !Buffer.from(pdfSnapshot.originalBase64, 'base64').equals(bytes)
      )
        fail('PROJECT_SOURCE_HASH_MISMATCH');
    }
  }
  if (manifest.schemaVersion === 'project-sources@2') {
    let project;
    try {
      project = JSON.parse(
        (await readBounded(join(resolve(projectDir!), 'project.json'), 2097152, signal)).toString(
          'utf8'
        )
      );
    } catch {
      fail('PROJECT_SOURCE_WEB_PROJECT_CHANGED');
    }
    if (project.projectId !== manifest.acquisition.projectId)
      fail('PROJECT_SOURCE_WEB_PROJECT_CHANGED');
    webAcquisition = await loadWebEntries(dirs, manifest, documents, signal);
  }
  const catalog = catalogFor(documents);
  if (
    !same(manifest.catalogBinding, catalog ? documentCatalogBinding(catalog) : null) ||
    !same(manifest.pdfBinding, pdfSnapshot ? pdfSnapshotBinding(pdfSnapshot) : null)
  )
    fail('PROJECT_SOURCE_BINDING_MISMATCH');
  return {
    manifest,
    manifestSha256,
    catalog,
    pdfSnapshot,
    ...(webAcquisition ? { webAcquisition } : {})
  };
}

async function readObject<T = unknown>(
  dirs: Directories,
  digest: string,
  maximum: number,
  signal?: AbortSignal
): Promise<T> {
  const bytes = await readBounded(join(dirs.objects, `${digest}.json`), maximum, signal);
  if (sha256(bytes) !== digest) fail('PROJECT_SOURCE_HASH_MISMATCH');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    fail('PROJECT_SOURCE_INVALID_MANIFEST');
  }
}
async function readBaseManifest(dirs: Directories, digest: string | null, signal?: AbortSignal) {
  if (digest === null) return null;
  const bytes = await readBounded(join(dirs.manifests, `${digest}.json`), 65536, signal);
  if (sha256(bytes) !== digest) fail('PROJECT_SOURCE_HASH_MISMATCH');
  let m;
  try {
    m = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('PROJECT_SOURCE_INVALID_MANIFEST');
  }
  return validateManifest(m);
}
async function loadWebEntries(
  dirs: Directories,
  manifest: WebManifest,
  documents: SourceDocument[],
  signal?: AbortSignal
) {
  const a = manifest.acquisition,
    plan = normalizeWebAcquisitionPlan(await readObject(dirs, a.admissionSha256, 65536, signal));
  if (
    plan.projectId !== a.projectId ||
    plan.acquisitionId !== a.id ||
    plan.baseManifestSha256 !== a.baseManifestSha256 ||
    acquisitionHash(plan) !== a.admissionSha256
  )
    fail('PROJECT_SOURCE_WEB_ADMISSION_CHANGED');
  const base = await readBaseManifest(dirs, a.baseManifestSha256, signal),
    prior = base?.webEntries ?? [];
  if (
    !same(manifest.files, base?.files ?? []) ||
    !same(manifest.webEntries.slice(0, prior.length), prior) ||
    manifest.webEntries.length !== prior.length + plan.urls.length
  )
    fail('PROJECT_SOURCE_WEB_BASE_CHANGED');
  let originalTotal = 0,
    textTotal = 0;
  const summary = {
    completedPages: 0,
    requestCount: 0,
    originalBytes: 0,
    textBytes: 0,
    ...(plan.schemaVersion === 'web-acquisition-plan@2' ? { receivedBytes: 0 } : {})
  };
  for (const [index, e] of manifest.webEntries.entries()) {
    const web = normalizeWebProvenance(await readObject(dirs, e.receiptSha256, 32768, signal));
    if (web.projectId !== a.projectId || sha256(encode(web)) !== e.receiptSha256)
      fail('PROJECT_SOURCE_WEB_ADMISSION_CHANGED');
    const originalPlan = normalizeWebAcquisitionPlan(
      await readObject(dirs, web.admissionSha256, 65536, signal)
    );
    if (
      originalPlan.projectId !== web.projectId ||
      originalPlan.acquisitionId !== web.acquisitionId ||
      originalPlan.baseManifestSha256 !== web.baseManifestSha256 ||
      acquisitionHash(originalPlan) !== web.admissionSha256
    )
      fail('PROJECT_SOURCE_WEB_ADMISSION_CHANGED');
    const transport = validateWebTransportRecord(
      await readObject(dirs, web.transportSha256, 131072, signal),
      originalPlan
    );
    if (
      (
        [
          'requestedUrl',
          'finalUrl',
          'retrievedAt',
          'originalSha256',
          'originalBytes',
          'originalMediaType'
        ] as const
      ).some((k) => transport[k] !== web[k]) ||
      !same(transport.extraction, web.extraction)
    )
      fail('PROJECT_SOURCE_WEB_TRANSPORT_CHANGED');
    if (
      index >= prior.length &&
      (web.admissionSha256 !== a.admissionSha256 ||
        web.requestedUrl !== plan.urls[index - prior.length])
    )
      fail('PROJECT_SOURCE_WEB_ADMISSION_CHANGED');
    const snapshot = await readObject<SourceDocument>(dirs, e.snapshotSha256, 1048576, signal),
      identity = webDocumentIdentity(web);
    if (
      !exact(snapshot, 'id,name,version,pages') ||
      snapshot.id !== identity.id ||
      snapshot.version !== identity.version ||
      !Array.isArray(snapshot.pages) ||
      snapshot.pages.length !== web.pageMap.length ||
      snapshot.pages.some(
        (text, i) =>
          !validWebTextPage(text, web.extraction.profile) ||
          sha256(text) !== web.pageMap[i].sha256 ||
          Buffer.byteLength(text) !== web.pageMap[i].bytes
      ) ||
      sha256(snapshot.pages.join('')) !== transport.textSha256
    )
      fail('PROJECT_SOURCE_WEB_SNAPSHOT_CHANGED');
    const original = await readBounded(
      join(dirs.objects, `${web.originalSha256}.bin`),
      web.originalBytes,
      signal
    );
    webOriginalBytes(web, original.toString('base64'));
    originalTotal += original.length;
    textTotal += snapshot.pages.reduce((n, text) => n + Buffer.byteLength(text), 0);
    if (
      originalTotal > ACQUISITION_LIMITS.originalBytes ||
      textTotal > ACQUISITION_LIMITS.textBytes
    )
      fail('PROJECT_SOURCE_WEB_LIMIT');
    documents.push({ ...snapshot, web, originalBase64: original.toString('base64') });
    if (index >= prior.length) {
      summary.completedPages++;
      summary.requestCount += transport.requestCount;
      if (plan.schemaVersion === 'web-acquisition-plan@2') {
        if (
          transport.schemaVersion !== 'web-fetch-observation@2' ||
          summary.receivedBytes === undefined
        )
          fail('PROJECT_SOURCE_WEB_TRANSPORT_CHANGED');
        summary.receivedBytes += transport.receivedBytes;
      }
      summary.originalBytes += original.length;
      summary.textBytes += snapshot.pages.reduce((n, text) => n + Buffer.byteLength(text), 0);
    }
  }
  if (
    summary.originalBytes > plan.limits.originalBytes ||
    summary.textBytes > plan.limits.textBytes ||
    summary.requestCount > plan.limits.requests ||
    (plan.schemaVersion === 'web-acquisition-plan@2' &&
      (summary.receivedBytes === undefined || summary.receivedBytes > plan.limits.networkBytes))
  )
    fail('PROJECT_SOURCE_WEB_LIMIT');
  return summary;
}

// Internal trusted-host persistence: callers do not mint URL permission here.
// The public acquisition entry dispatches through the fixed transport owner.
export async function persistWebAcquisition({
  projectDir,
  admission,
  observations,
  signal
}: Selection & { admission?: unknown; observations?: WebObservation[] } = {}) {
  const plan = normalizeWebAcquisitionPlan(admission);
  if (!Array.isArray(observations) || observations.length !== plan.urls.length)
    fail('PROJECT_SOURCE_WEB_OBSERVATION_COUNT');
  const base =
    plan.baseManifestSha256 === null
      ? null
      : await loadProjectSources({ projectDir, manifestSha256: plan.baseManifestSha256, signal });
  if (
    base?.manifest.schemaVersion === 'project-sources@2' &&
    base.manifest.acquisition.projectId !== plan.projectId
  )
    fail('PROJECT_SOURCE_WEB_ADMISSION_CHANGED');
  const dirs = await directories(projectDir, true),
    admissionSha256 = await put(dirs.objects, encode(plan), 'json', signal),
    entries = [...(base?.manifest.webEntries ?? [])],
    documents: SourceDocument[] = [...(base?.catalog?.documents ?? [])];
  for (const [i, o] of observations.entries()) {
    if (
      !Buffer.isBuffer(o.body) ||
      !Array.isArray(o.pages) ||
      o.pages.some((t) => typeof t !== 'string') ||
      o.requestedUrl !== plan.urls[i]
    )
      fail('PROJECT_SOURCE_WEB_OBSERVATION_INVALID');
    const platform = plan.schemaVersion === 'web-acquisition-plan@2';
    const transport = validateWebTransportRecord(
      {
        schemaVersion: platform ? 'web-fetch-observation@2' : 'web-fetch-observation@1',
        requestedUrl: o.requestedUrl,
        finalUrl: o.finalUrl,
        retrievedAt: o.fetchedAt,
        originalSha256: sha256(o.body),
        originalBytes: o.body.length,
        originalMediaType: o.originalMediaType,
        extraction: o.extraction,
        textSha256: sha256(o.pages.join('')),
        redirects: o.redirects,
        robots: o.robots,
        requestCount: o.requestCount,
        ...(platform
          ? {
              networkProfile: o.networkProfile,
              dnsObservations: o.dnsObservations,
              receivedBytes: o.receivedBytes,
              proxyConnectionAttempts: o.proxyConnectionAttempts
            }
          : {})
      },
      plan
    );
    const transportSha256 = await put(dirs.objects, encode(transport), 'json', signal);
    const web = normalizeWebProvenance({
      schemaVersion: 'web-source@1',
      acquisitionId: plan.acquisitionId,
      projectId: plan.projectId,
      baseManifestSha256: plan.baseManifestSha256,
      admissionSha256,
      transportSha256,
      requestedUrl: transport.requestedUrl,
      finalUrl: transport.finalUrl,
      retrievedAt: transport.retrievedAt,
      originalSha256: transport.originalSha256,
      originalBytes: transport.originalBytes,
      originalMediaType: transport.originalMediaType,
      extraction: transport.extraction,
      pageMap: o.pages.map((text, index) => ({
        page: index + 1,
        sha256: sha256(text),
        bytes: Buffer.byteLength(text)
      }))
    });
    const snapshot = {
      ...webDocumentIdentity(web),
      name: `Web source ${i + 1}: ${new URL(web.requestedUrl).hostname}`.slice(0, 200),
      pages: o.pages
    };
    await put(dirs.objects, o.body, 'bin', signal);
    const receiptSha256 = await put(dirs.objects, encode(web), 'json', signal),
      snapshotSha256 = await put(dirs.objects, encode(snapshot), 'json', signal);
    entries.push({ receiptSha256, snapshotSha256 });
    documents.push({ ...snapshot, web, originalBase64: o.body.toString('base64') });
  }
  const catalog = catalogFor(documents),
    manifest: WebManifest = {
      schemaVersion: 'project-sources@2',
      files: base?.manifest.files ?? [],
      webEntries: entries,
      acquisition: {
        projectId: plan.projectId,
        id: plan.acquisitionId,
        admissionSha256,
        baseManifestSha256: plan.baseManifestSha256
      },
      catalogBinding: documentCatalogBinding(catalog),
      pdfBinding: base?.manifest.pdfBinding ?? null
    };
  validateManifest(manifest);
  // Full read/validation before the manifest is made visible. Partial objects
  // remain unreferenced evidence on failure, never a usable source selection.
  await loadWebEntries(dirs, manifest, [], signal);
  const manifestSha256 = await put(dirs.manifests, encode(manifest), 'json', signal);
  return loadProjectSources({ projectDir, manifestSha256, signal });
}

// Local selection composition reuses the original objects and snapshots.
// It never re-reads paths or synthesizes a web acquisition.
type SelectedBundle = Awaited<ReturnType<typeof loadProjectSources>>;
export type EvidenceFreezeRecord = Readonly<{
  schemaVersion: 'research-evidence-freeze@1';
  scopeSha256: string;
  materials: readonly Readonly<{ id: string; revision: number; manifestSha256: string }>[];
  sourceManifestSha256: string;
}>;

export function prepareSelectedLocalEvidence(bundles: SelectedBundle[]) {
  if (
    bundles.length < 1 ||
    bundles.length > 2 ||
    bundles.some(
      (bundle) =>
        bundle.manifest.schemaVersion !== 'project-sources@1' || bundle.manifest.files.length !== 1
    )
  )
    fail('PROJECT_SOURCE_INVALID_INPUT');
  const files = bundles.map((bundle) => bundle.manifest.files[0]);
  const documents = bundles.flatMap((bundle) => bundle.catalog?.documents ?? []);
  const catalog = catalogFor(documents),
    pdf = bundles.find((bundle) => bundle.pdfSnapshot)?.pdfSnapshot;
  const manifest = validateManifest({
    schemaVersion: 'project-sources@1',
    files,
    catalogBinding: catalog ? documentCatalogBinding(catalog) : null,
    pdfBinding: pdf ? pdfSnapshotBinding(pdf) : null
  });
  return { manifest, manifestSha256: sha256(encode(manifest)) };
}

/** Existing immutable manifest CAS. This record marks a selection, not a new source or grant. */
export async function writeFrozenEvidenceRecord({
  projectDir,
  manifest,
  receipt,
  signal
}: Selection & { manifest: Manifest; receipt: EvidenceFreezeRecord }) {
  if (
    manifest.schemaVersion !== 'project-sources@1' ||
    sha256(encode(manifest)) !== receipt.sourceManifestSha256
  )
    fail('PROJECT_SOURCE_BINDING_MISMATCH');
  const dirs = await directories(projectDir, false);
  await put(dirs.manifests, encode(manifest), 'json', signal);
  await loadProjectSources({ projectDir, manifestSha256: receipt.sourceManifestSha256, signal });
  return put(dirs.manifests, encode(receipt), 'json', signal);
}

export async function readFrozenEvidenceRecord({
  projectDir,
  reference,
  signal
}: Selection & { reference: string }): Promise<unknown> {
  if (!hash(reference)) fail('PROJECT_SOURCE_INVALID_MANIFEST');
  const dirs = await directories(projectDir, false);
  const bytes = await readBounded(join(dirs.manifests, reference + '.json'), 4096, signal);
  if (sha256(bytes) !== reference) fail('PROJECT_SOURCE_HASH_MISMATCH');
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('PROJECT_SOURCE_INVALID_MANIFEST');
  }
}
