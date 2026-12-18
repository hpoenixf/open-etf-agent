import { validVisualPage, visualMarker, visualSourceId } from '../pdf/visual-proof.mts';
import { WEB_ORIGINAL_MAX_BYTES } from '../web/policy.mts';
import { validWebTextPage, webTextPageLimit } from './web-text-pages.mts';
import {
  normalizeWebProvenance,
  webDocumentIdentity,
  webOriginalBytes,
  validateWebPage
} from './web-source.mts';
import { validPdfCell, validPdfCellText, validPdfTables } from '../pdf/table-evidence.mts';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { StoredSource } from './result-store.mts';
import type { WebProvenance } from './web-source.mts';
type Fields = Record<string, unknown>;
type PageSelection = { documentId: string; page: number };
type CatalogEntry = Readonly<{
  id: string;
  version: string;
  name: string;
  pages: readonly string[];
  web?: WebProvenance;
  originalBase64?: string;
}>;
export type DocumentCatalog = Readonly<{
  id: string;
  schemaVersion: 'document-catalog@1' | 'document-catalog@2';
  documents: readonly CatalogEntry[];
}>;
export type AcquiredSource = StoredSource & {
  web?: WebProvenance;
  pdf?: {
    parser: 'pdf2json@4.1.0';
    tables?: readonly unknown[];
    extraction: 'text-layer' | 'visual-inference';
    visualInspection: 'not-performed' | 'unverified';
  };
};
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const acquiredStrings = [
  'sourceId',
  'documentId',
  'name',
  'version',
  'text',
  'sha256',
  'mediaType'
] as const;
function hasSourceIdentity(
  value: Fields
): value is Fields & Record<(typeof acquiredStrings)[number], string> & { page: number } {
  return (
    acquiredStrings.every((k) => typeof value[k] === 'string' && value[k].length > 0) &&
    integer(value.page)
  );
}
export const sha256 = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
export const READ_PAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    documentId: { type: 'string', enum: ['atlas-a', 'atlas-b'] },
    page: { type: 'integer', minimum: 1, maximum: 2 }
  },
  required: ['documentId', 'page']
};
const object = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(message: string): never {
  throw new Error(message);
}
export function validateSource(value: unknown): AcquiredSource {
  if (
    !object(value) ||
    !hasSourceIdentity(value) ||
    value.page < 1 ||
    Buffer.byteLength(value.text) >
      (value.web === undefined
        ? 64000
        : webTextPageLimit(normalizeWebProvenance(value.web).extraction.profile)) ||
    value.sha256 !== sha256(value.text) ||
    value.mediaType !== 'text/plain; charset=utf-8'
  )
    fail('Invalid acquired source snapshot');
  if (
    [value.sourceId, value.documentId, value.name, value.version].some(
      (s) => s.length > 200 || /[\u0000-\u001f]/.test(s)
    )
  )
    fail('Invalid source identity');
  if (value.pdf !== undefined) {
    const p = value.pdf;
    if (!object(p)) fail('Invalid PDF source provenance');
    const { cell, tables, visual } = p;
    const evidence =
      visual !== undefined
        ? ',visual'
        : cell !== undefined
          ? ',cell'
          : tables !== undefined
            ? ',tables'
            : '';
    if (
      Object.keys(p)
        .filter((k) => k !== 'cell' && k !== 'tables' && k !== 'visual')
        .sort()
        .join(',') !==
        'extraction,originalArtifactId,originalBytes,originalSha256,pageCount,parser,synthetic,visualInspection' ||
      Object.keys(p).length !== (evidence ? 9 : 8) ||
      (cell !== undefined &&
        (!object(cell) || !validPdfCell(cell) || !validPdfCellText(value.text))) ||
      (tables !== undefined &&
        (!Array.isArray(tables) ||
          !validPdfTables(tables) ||
          !tables.length ||
          Buffer.byteLength(JSON.stringify(tables)) > 24000)) ||
      typeof p.originalArtifactId !== 'string' ||
      typeof p.originalSha256 !== 'string' ||
      !/^artifact:sha256:[a-f0-9]{64}$/.test(p.originalArtifactId) ||
      !/^[a-f0-9]{64}$/.test(p.originalSha256) ||
      !integer(p.originalBytes) ||
      p.originalBytes < 5 ||
      p.originalBytes > 1048576 ||
      p.parser !== 'pdf2json@4.1.0' ||
      !integer(p.pageCount) ||
      p.pageCount < value.page ||
      p.pageCount > 16 ||
      typeof p.synthetic !== 'boolean' ||
      value.documentId !== 'pdf:' + p.originalSha256 ||
      (visual !== undefined
        ? !validVisualPage(visual) ||
          visual.originalSha256 !== p.originalSha256 ||
          visual.page !== value.page ||
          value.web !== undefined ||
          value.text !== visualMarker(visual) ||
          value.sourceId !== visualSourceId(visual) ||
          value.version !== 'selected-pdf-png@1:' + p.originalSha256 ||
          p.extraction !== 'visual-inference' ||
          p.visualInspection !== 'unverified'
        : p.extraction !== 'text-layer' ||
          p.visualInspection !== 'not-performed' ||
          value.sourceId !==
            `${value.documentId}:p${value.page}${cell ? `:t${cell.table}:r${cell.row}:c${cell.column}` : ''}` ||
          value.version !== p.parser + ':' + p.originalSha256)
    )
      fail('Invalid PDF source provenance');
  }
  if (value.web !== undefined) validateWebPage(value);
  // The nested wire identity, text digest and optional provenance have all been checked.
  return structuredClone(value) as AcquiredSource;
}
export async function readFixturePage({
  documentId,
  page
}: PageSelection): Promise<AcquiredSource> {
  const input: { documents: CatalogEntry[] } = JSON.parse(
    await readFile(new URL('../../fixtures/documents.json', import.meta.url), 'utf8')
  );
  const d = input.documents.find((d) => d.id === documentId);
  if (!d || !Number.isSafeInteger(page) || page < 1 || page > d.pages.length)
    fail('Unknown document or invalid page');
  const text = d.pages[page - 1];
  return {
    sourceId: `${d.id}@${d.version}:p${page}`,
    documentId,
    name: d.name,
    version: d.version,
    page,
    text,
    sha256: sha256(text),
    mediaType: 'text/plain; charset=utf-8'
  };
}

// Opt-in document revocation facts. Hash identity is not current permission.
export const DOCUMENT_REVOCATION_PROFILE = 'document-revocation@1';
function protectedFailure(): never {
  throw Object.assign(new Error('INVALID_PROTECTED_SOURCE_BINDING'), {
    code: 'INVALID_PROTECTED_SOURCE_BINDING'
  });
}
const exactProtected = (value: unknown, keys: readonly string[]): value is Fields =>
  object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const protectedId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
const protectedHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function validateDocumentManifest(value: unknown) {
  if (
    !exactProtected(value, [
      'schemaVersion',
      'documentId',
      'name',
      'version',
      'mediaType',
      'pages'
    ]) ||
    value.schemaVersion !== 'protected-document@1' ||
    (value.documentId !== 'atlas-a' && value.documentId !== 'atlas-b') ||
    !protectedId(value.version) ||
    typeof value.name !== 'string' ||
    !value.name ||
    value.name.length > 200 ||
    /[\u0000-\u001f]/.test(value.name) ||
    value.mediaType !== 'text/plain; charset=utf-8' ||
    !Array.isArray(value.pages) ||
    value.pages.length < 1 ||
    value.pages.length > 2
  )
    protectedFailure();
  const pages = value.pages.map((p: unknown, i) => {
    if (!exactProtected(p, ['page', 'sha256']) || p.page !== i + 1 || !protectedHash(p.sha256))
      protectedFailure();
    return { page: p.page, sha256: p.sha256 };
  });
  return {
    schemaVersion: 'protected-document@1' as const,
    documentId: value.documentId,
    name: value.name,
    version: value.version,
    mediaType: value.mediaType,
    pages
  };
}
export function documentManifestHash(value: unknown) {
  return sha256(JSON.stringify(validateDocumentManifest(value)));
}
export function validateDocumentAuthority(value: unknown) {
  if (
    !exactProtected(value, ['schemaVersion', 'authorityId', 'libraryId']) ||
    value.schemaVersion !== 'document-authority@1' ||
    !protectedId(value.authorityId) ||
    !protectedId(value.libraryId)
  )
    protectedFailure();
  return {
    schemaVersion: value.schemaVersion as 'document-authority@1',
    authorityId: value.authorityId,
    libraryId: value.libraryId
  };
}
export function bindProtectedSource({
  authority,
  manifest,
  source,
  resultRef
}: { authority?: unknown; manifest?: unknown; source?: unknown; resultRef?: unknown } = {}) {
  const a = validateDocumentAuthority(authority),
    m = validateDocumentManifest(manifest),
    s = validateSource(source);
  if (
    s.pdf !== undefined ||
    s.derived === true ||
    s.documentId !== m.documentId ||
    s.name !== m.name ||
    s.version !== m.version ||
    s.mediaType !== m.mediaType ||
    s.sourceId !== `${m.documentId}@${m.version}:p${s.page}` ||
    m.pages[s.page - 1]?.sha256 !== s.sha256
  )
    protectedFailure();
  const identity = Object.fromEntries(
    ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'].map((k) => [
      k,
      s[k]
    ])
  );
  if (resultRef !== 'result:sha256:' + sha256(JSON.stringify(identity))) protectedFailure();
  return {
    schemaVersion: 'protected-source-binding@1' as const,
    authorityId: a.authorityId,
    libraryId: a.libraryId,
    documentId: m.documentId,
    documentVersion: m.version,
    documentManifestHash: documentManifestHash(m),
    page: s.page,
    sourceId: s.sourceId,
    sourceSha256: s.sha256,
    resultRef
  };
}
export type ProtectedSourceBinding = ReturnType<typeof bindProtectedSource>;
export function validateProtectedSourceBinding(
  value: unknown,
  authority: unknown,
  manifest: unknown
): ProtectedSourceBinding {
  if (
    !exactProtected(value, [
      'schemaVersion',
      'authorityId',
      'libraryId',
      'documentId',
      'documentVersion',
      'documentManifestHash',
      'page',
      'sourceId',
      'sourceSha256',
      'resultRef'
    ])
  )
    protectedFailure();
  const a = validateDocumentAuthority(authority),
    m = validateDocumentManifest(manifest);
  if (
    value.schemaVersion !== 'protected-source-binding@1' ||
    value.authorityId !== a.authorityId ||
    value.libraryId !== a.libraryId ||
    value.documentId !== m.documentId ||
    value.documentVersion !== m.version ||
    value.documentManifestHash !== documentManifestHash(m) ||
    !integer(value.page) ||
    value.page < 1 ||
    m.pages[value.page - 1]?.sha256 !== value.sourceSha256 ||
    value.sourceId !== `${m.documentId}@${m.version}:p${value.page}`
  )
    protectedFailure();
  const identity = {
    sourceId: value.sourceId,
    documentId: m.documentId,
    name: m.name,
    version: m.version,
    page: value.page,
    sha256: value.sourceSha256,
    mediaType: m.mediaType
  };
  if (value.resultRef !== 'result:sha256:' + sha256(JSON.stringify(identity))) protectedFailure();
  return structuredClone(value) as ProtectedSourceBinding;
}

// Host-supplied bounded data, never an instruction or authority to fetch more.
// The fixture remains an adapter; custom catalog identity binds every page byte.
export function normalizeDocumentCatalog(value: unknown): DocumentCatalog {
  function invalid(): never {
    throw Object.assign(new Error('INVALID_DOCUMENT_CATALOG'), {
      code: 'INVALID_DOCUMENT_CATALOG'
    });
  }
  if (
    !object(value) ||
    Object.keys(value).sort().join(',') !== 'documents,id,schemaVersion' ||
    (value.schemaVersion !== 'document-catalog@1' &&
      value.schemaVersion !== 'document-catalog@2') ||
    !protectedId(value.id) ||
    !Array.isArray(value.documents) ||
    value.documents.length < 1 ||
    value.documents.length > 64
  )
    invalid();
  const seen = new Set<string>();
  let bytes = 0,
    originalBytes = 0;
  const documents = value.documents
    .map((d: unknown): CatalogEntry => {
      if (
        !object(d) ||
        Object.keys(d).sort().join(',') !==
          (value.schemaVersion === 'document-catalog@2' && d.web !== undefined
            ? 'id,name,originalBase64,pages,version,web'
            : 'id,name,pages,version') ||
        !protectedId(d.id) ||
        seen.has(d.id) ||
        !protectedId(d.version) ||
        `${d.id}@${d.version}:p16`.length > 200 ||
        typeof d.name !== 'string' ||
        !d.name ||
        d.name.length > 200 ||
        /[\u0000-\u001f]/.test(d.name) ||
        !Array.isArray(d.pages) ||
        d.pages.length < 1 ||
        d.pages.length > 16
      )
        invalid();
      seen.add(d.id);
      const web = d.web === undefined ? undefined : normalizeWebProvenance(d.web);
      const pageLimit = web ? webTextPageLimit(web.extraction.profile) : 64000;
      const pages = d.pages.map((text: unknown) => {
        if (typeof text !== 'string' || !text || Buffer.byteLength(text) > pageLimit) invalid();
        bytes += Buffer.byteLength(text);
        if (bytes > 1048576) invalid();
        return text;
      });
      if (web) {
        const identity = webDocumentIdentity(web);
        if (
          d.id !== identity.id ||
          d.version !== identity.version ||
          pages.length !== web.pageMap.length
        )
          invalid();
        for (const [i, text] of pages.entries())
          if (
            !validWebTextPage(text, web.extraction.profile) ||
            web.pageMap[i].sha256 !== sha256(text) ||
            web.pageMap[i].bytes !== Buffer.byteLength(text)
          )
            invalid();
        originalBytes += webOriginalBytes(web, d.originalBase64).length;
        if (originalBytes > WEB_ORIGINAL_MAX_BYTES) invalid();
      }
      return Object.freeze({
        id: d.id,
        name: d.name,
        version: d.version,
        pages: Object.freeze(pages),
        ...(web ? { web, originalBase64: d.originalBase64 as string } : {})
      });
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (value.schemaVersion === 'document-catalog@2' && bytes > 524288) invalid();
  return Object.freeze({
    schemaVersion: value.schemaVersion,
    id: value.id,
    documents: Object.freeze(documents)
  });
}
export function documentCatalogBinding(value: unknown) {
  const catalog = normalizeDocumentCatalog(value);
  return {
    schemaVersion: catalog.schemaVersion,
    id: catalog.id,
    sha256: sha256(JSON.stringify(catalog))
  };
}
export function catalogReadPageSchema(catalog: unknown) {
  const value = normalizeDocumentCatalog(catalog);
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      documentId: { type: 'string', enum: value.documents.map((d) => d.id) },
      page: {
        type: 'integer',
        minimum: 1,
        maximum: Math.max(...value.documents.map((d) => d.pages.length))
      }
    },
    required: ['documentId', 'page']
  };
}
export function readCatalogPage(
  catalog: unknown,
  { documentId, page }: PageSelection
): AcquiredSource {
  const value = normalizeDocumentCatalog(catalog),
    d = value.documents.find((d) => d.id === documentId);
  if (!d || !Number.isSafeInteger(page) || page < 1 || page > d.pages.length)
    fail('Unknown document or invalid page');
  const text = d.pages[page - 1];
  return validateSource({
    sourceId: `${d.id}@${d.version}:p${page}`,
    documentId,
    name: d.name,
    version: d.version,
    page,
    text,
    sha256: sha256(text),
    mediaType: 'text/plain; charset=utf-8',
    ...(d.web ? { web: d.web } : {})
  });
}
