// Isolated linked-PDF source owner. Reads never fetch or parse again.
// A host resolver supplies already committed, same-run consumed HTML evidence.
// No URL, transport options, paths or permission flags are model tool parameters.
import { mkdir, open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readProjectJson } from '../research-project/project.mts';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from '../storage/files.mts';
import { verifyWebPdfLink } from '../web/extraction.mts';
import { acquireApprovedWebPdf, originalDirectGetTimeoutProof } from '../web/transport.mts';
import { retryableOriginalRead } from '../web/original-read-outcome.mts';
import { LINKED_PDF_LIMITS } from './parse-limits.mts';
import { WEB_TEXT_PAGE_BYTES, webTextPageSizes } from '../artifacts/web-text-pages.mts';
import { prepareLinkedWebPdfSnapshot, type PdfSnapshot } from './input.mts';
import {
  pdfCellLimits,
  validPdfTables,
  type PdfTable,
  type PdfCellLocation,
  type PdfCell
} from './table-evidence.mts';
type Wire = Record<string, unknown>;
type Scope = Readonly<{ projectId: string; accountId: string; runId: string }>;
type Authority = Scope & { kind: string; protected: boolean };
type Route = 'system-direct@1' | 'platform-doh-pinned@1';
type HtmlSource = {
  scope: Scope;
  status: string;
  protected: boolean;
  acquisitionId: string;
  body: Buffer;
  contentType: string;
  finalUrl: string;
  originalSha256: string;
  allowPublicNavigation?: boolean;
  networkProfile?: string;
};
type Resolver = (id: string, scope: Scope) => Promise<HtmlSource | null> | HtmlSource | null;
type FetchOptions = {
  url: string;
  signal?: AbortSignal;
  networkProfile: Route;
  recordLocalTimeoutClose?: boolean;
  classifyTemporaryHttp?: boolean;
};
type PdfTransport = (input: FetchOptions) => unknown;
export type LinkedPdfOptions = {
  projectDir?: string;
  authority?: Authority;
  resolveConsumedHtml?: Resolver;
  fetchPdf?: PdfTransport;
  networkProfile?: string;
  tableRevision?: string;
  boundedRead?: boolean;
};
type Admission = {
  schemaVersion: 'web-linked-pdf-admission@1';
  scope: Scope;
  linkId: string;
  parentAcquisitionId: string;
  parentFinalUrl: string;
  parentSha256: string;
  downloadUrl: string;
  networkProfile: Route;
};
type Proven = { binding: Admission; key: string };
type PageSnapshot = {
  originalSha256: string;
  originalBytes: number;
  parser: string;
  parserWorkerSha256: string;
  pages: readonly string[];
};
type TableSnapshot = readonly (readonly PdfTable[])[];
type SnapshotBinding = Awaited<ReturnType<typeof prepareLinkedWebPdfSnapshot>>['binding'];
type Base = {
  schemaVersion: 'web-linked-pdf-record@1' | 'web-linked-pdf-record@2';
  binding: Admission;
};
type Saved = Base & {
  status: 'saved';
  retrievedAt: string;
  snapshotBinding: SnapshotBinding;
  snapshot: PageSnapshot;
  pageSnapshotSha256: string;
  partial?: true;
  tableSnapshot?: TableSnapshot | null;
  tableSnapshotSha256?: string;
};
type Unavailable = Base & { status: 'unavailable'; code: string; localRequestClosed?: true };
type Retained = Saved | Unavailable;
type Acquisition = { kind: 'web-pdf-acquisition@1' } & (
  | { status: 'unknown' }
  | { status: 'unavailable'; code: string; localRequestClosed?: true; requestOutcome?: 'unknown' }
  | { status: 'saved'; originalSha256: string; pages: number; partial?: true }
);
type ReadOptions = { attempt?: number };
const object = (value: unknown): value is Wire =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const errorDetails = (e: unknown) => (object(e) ? e : {});
const integer = (value: unknown): value is number => Number.isSafeInteger(value);

const maxRecordBytes = 2097152;
export const LINKED_PDF_NATIVE_TABLES = 'linked-pdf-native-tables@1';

const digest = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex');
const id = (x: unknown): x is string =>
  typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(x);
const linkRef = (x: unknown): x is string =>
  typeof x === 'string' && /^web-pdf-link:sha256:[a-f0-9]{64}$/.test(x);
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const syncDir = async (path: string) => {
  const handle = await open(path, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
};
const pageSnapshot = (snapshot: PdfSnapshot): PageSnapshot => ({
  originalSha256: snapshot.originalSha256,
  originalBytes: snapshot.originalBytes,
  parser: snapshot.parser,
  parserWorkerSha256: snapshot.parserWorkerSha256,
  pages: snapshot.pages
});
const hex = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function verifyPageSnapshot(value: unknown): value is PageSnapshot {
  const limits = LINKED_PDF_LIMITS;
  return (
    object(value) &&
    Object.keys(value).sort().join(',') ===
      'originalBytes,originalSha256,pages,parser,parserWorkerSha256' &&
    hex(value.originalSha256) &&
    hex(value.parserWorkerSha256) &&
    typeof value.parser === 'string' &&
    integer(value.originalBytes) &&
    value.originalBytes >= 5 &&
    value.originalBytes <= limits.bytes &&
    Array.isArray(value.pages) &&
    value.pages.length >= 1 &&
    value.pages.length <= limits.pages &&
    value.pages.every(
      (t) =>
        typeof t === 'string' && t.isWellFormed() && Buffer.byteLength(t) <= limits.pageTextBytes
    ) &&
    value.pages.reduce((sum, t) => sum + Buffer.byteLength(t), 0) <= limits.totalTextBytes
  );
}
const validTablePages = (pages: unknown, count: number): pages is TableSnapshot =>
  Array.isArray(pages) &&
  pages.length === count &&
  pages.every((t) => validPdfTables(t) && Buffer.byteLength(JSON.stringify(t)) <= 24000) &&
  pages.some((t) => t.length) &&
  Buffer.byteLength(JSON.stringify(pages)) <= 131072;
// Keep the old page receipt byte-for-byte independent of optional table data.
const tableDigest = (
  binding: Admission,
  snapshotBinding: SnapshotBinding,
  tables: TableSnapshot | null
) => digest(JSON.stringify([binding, snapshotBinding, tables]));
const successful = (r: unknown, url: string): r is Wire =>
  object(r) &&
  r.requestedUrl === url &&
  r?.finalUrl === url &&
  Array.isArray(r.redirects) &&
  r.redirects.length === 0;
const unavailableCodes = new Set([
  'WEB_ACCESS_DENIED',
  'WEB_ROBOTS_DISALLOWED',
  'WEB_REDIRECT_NOT_ADMITTED',
  'WEB_HTTP_STATUS',
  'WEB_DNS_UNAVAILABLE',
  'WEB_ROBOTS_INVALID',
  'WEB_CONTENT_ENCODING',
  'WEB_REDIRECT_LIMIT',
  'WEB_BODY_LIMIT',
  'WEB_PDF_CONTENT_TYPE',
  'WEB_PDF_INVALID_MAGIC',
  'WEB_TIMEOUT',
  'WEB_RATE_LIMITED',
  'WEB_ADDRESS_NOT_PUBLIC',
  'PDF_LIMIT_PAGES',
  'PDF_LIMIT_TEXT',
  'PDF_ENCRYPTED',
  'PDF_INVALID_FORMAT',
  'PDF_PARSE_FAILED',
  'PDF_TIMEOUT'
]);
const boundedUnavailableCodes = new Set([
  'WEB_HTTP_TEMPORARY',
  'WEB_DNS_TIMEOUT',
  'WEB_HTTP_INTERRUPTED',
  'WEB_ROBOTS_DELAY_UNSUPPORTED',
  'WEB_ROBOTS_REDIRECT',
  'WEB_ROBOTS_WORK_LIMIT',
  'WEB_URL_INVALID'
]);

export function openLinkedWebPdfOwner({
  projectDir: directory,
  authority,
  resolveConsumedHtml: resolveSource,
  fetchPdf = acquireApprovedWebPdf,
  networkProfile,
  tableRevision,
  boundedRead = false
}: LinkedPdfOptions = {}) {
  if (
    typeof directory !== 'string' ||
    !authority ||
    authority.kind !== 'authenticated-owner-public-web' ||
    authority.protected !== false ||
    !id(authority.projectId) ||
    !id(authority.runId) ||
    !id(authority.accountId) ||
    typeof resolveSource !== 'function'
  )
    fail('WEB_PDF_SCOPE_DENIED');
  if (tableRevision !== undefined && tableRevision !== LINKED_PDF_NATIVE_TABLES)
    fail('WEB_PDF_SCOPE_DENIED');
  const projectDir = directory;
  const resolveConsumedHtml = resolveSource;
  const withTables = tableRevision === LINKED_PDF_NATIVE_TABLES;
  const unavailable = (code: unknown): code is string =>
    typeof code === 'string' &&
    (unavailableCodes.has(code) || (boundedRead && boundedUnavailableCodes.has(code)));
  const scope = Object.freeze({
    projectId: authority.projectId,
    runId: authority.runId,
    accountId: authority.accountId
  });
  // Resolvers and transport are constructor-only capabilities owned by the host.
  async function context(linkId: string): Promise<Proven> {
    if (!linkRef(linkId)) fail('WEB_PDF_LINK_UNKNOWN');
    const source = await resolveConsumedHtml(linkId, scope);
    if (
      !source ||
      !isDeepStrictEqual(source.scope, scope) ||
      source.status !== 'consumed' ||
      source.protected !== false ||
      typeof source.acquisitionId !== 'string' ||
      !id(source.acquisitionId)
    )
      fail('WEB_PDF_LINK_UNKNOWN');
    const { body, contentType, finalUrl, originalSha256 } = source;
    const link: { url: string } | null = verifyWebPdfLink(body, contentType, {
      finalUrl,
      originalSha256,
      linkId,
      allowPublicNavigation: source.allowPublicNavigation !== false
    });
    if (!link) fail('WEB_PDF_LINK_UNKNOWN');
    const route = source.networkProfile ?? networkProfile ?? 'system-direct@1';
    if (route !== 'system-direct@1' && route !== 'platform-doh-pinned@1')
      fail('WEB_PDF_SCOPE_DENIED');
    const binding: Admission = {
      schemaVersion: 'web-linked-pdf-admission@1',
      scope,
      linkId,
      parentAcquisitionId: source.acquisitionId,
      parentFinalUrl: finalUrl,
      parentSha256: originalSha256,
      downloadUrl: link.url,
      networkProfile: route
    };
    return { binding, key: digest(JSON.stringify(binding)) };
  }
  async function readRecord(directory: string, binding: Admission): Promise<Retained | null> {
    let record: unknown;
    try {
      record = await readProjectJson(join(directory, 'final.json'), maxRecordBytes);
    } catch (e) {
      if (errorDetails(e).code === 'ENOENT') return null;
      throw e;
    }
    if (!object(record)) fail('WEB_PDF_RECORD_CHANGED');
    const tableRecord = record?.schemaVersion === 'web-linked-pdf-record@2';
    if (
      (!tableRecord && record?.schemaVersion !== 'web-linked-pdf-record@1') ||
      !isDeepStrictEqual(record.binding, binding)
    )
      fail('WEB_PDF_RECORD_CHANGED');
    if (record.status === 'unavailable' && unavailable(record.code)) {
      if (
        record.localRequestClosed !== undefined &&
        (!boundedRead || record.code !== 'WEB_TIMEOUT' || record.localRequestClosed !== true)
      )
        fail('WEB_PDF_RECORD_CHANGED');
      return record as Unavailable;
    }
    if (
      record.status !== 'saved' ||
      typeof record.retrievedAt !== 'string' ||
      !Number.isFinite(Date.parse(record.retrievedAt))
    )
      fail('WEB_PDF_RECORD_CHANGED');
    const snapshot = record.snapshot,
      receipt = record.snapshotBinding;
    if (
      !verifyPageSnapshot(snapshot) ||
      !object(receipt) ||
      !hex(receipt.snapshotSha256) ||
      (['originalSha256', 'originalBytes', 'parser', 'parserWorkerSha256'] as const).some(
        (k) => receipt[k] !== snapshot[k]
      ) ||
      (record.partial !== undefined &&
        (!boundedRead || record.partial !== true || !snapshot.pages.some((text) => text.trim()))) ||
      digest(
        JSON.stringify([record.snapshotBinding, snapshot, ...(record.partial ? [true] : [])])
      ) !== record.pageSnapshotSha256
    )
      fail('WEB_PDF_RECORD_CHANGED');
    return { ...(record as Saved), snapshot };
  }
  const safeSummary = (record: Retained | null): Acquisition => {
    if (!record) return { kind: 'web-pdf-acquisition@1', status: 'unknown' };
    if (record.status === 'unavailable')
      return {
        kind: 'web-pdf-acquisition@1',
        status: 'unavailable',
        code: record.code,
        ...(record.localRequestClosed
          ? { localRequestClosed: true, requestOutcome: 'unknown' }
          : {})
      };
    return {
      kind: 'web-pdf-acquisition@1',
      status: 'saved',
      originalSha256: record.snapshot.originalSha256,
      pages: record.snapshot.pages.length,
      ...(record.partial ? { partial: true } : {})
    };
  };
  function directoryName(context: Proven, attempt: number) {
    if (attempt === 1) return context.key;
    if (attempt !== 2 || !boundedRead) fail('WEB_PDF_SCOPE_DENIED');
    return context.key + '-retry';
  }
  async function existing(context: Proven, attempt = 1) {
    const root = join(await safeDirectory(projectDir), 'web-linked-pdf');
    const directory = join(root, directoryName(context, attempt));
    try {
      await safeDirectory(directory);
    } catch (e) {
      if (errorDetails(e).code === 'ENOENT') return null;
      throw e;
    }
    return readRecord(directory, context.binding);
  }
  async function retainedPage(linkId: string, page: number, attempt?: number) {
    if (!Number.isSafeInteger(page) || page < 1) fail('WEB_PDF_PAGE_INVALID');
    const proven = await context(linkId),
      record = await existing(proven, attempt);
    if (record?.status === 'saved' && page > record.snapshot.pages.length && !record.partial)
      fail('WEB_PDF_PAGE_INVALID');
    return { proven, record };
  }
  const tableMiss = (page: number, code: string) => ({
    kind: 'web-pdf-tables-unavailable@1' as const,
    status: 'unavailable',
    code,
    page
  });
  const outsidePrefix = (record: Saved, page: number) =>
    record?.partial && page > record.snapshot.pages.length;
  const missedPrefix = (record: Saved, page: number) => ({
    kind: 'web-pdf-page-unavailable@1' as const,
    status: 'unavailable',
    page,
    retainedPages: record.snapshot.pages.length,
    partial: true
  });
  const tableData = (record: Retained | null, page: number) => {
    if (record?.status !== 'saved') return { unavailable: safeSummary(record) };
    if (outsidePrefix(record, page)) return { unavailable: missedPrefix(record, page) };
    if (record.schemaVersion === 'web-linked-pdf-record@1')
      return { unavailable: tableMiss(page, 'WEB_PDF_TABLES_NOT_RETAINED') };
    const { tableSnapshot, snapshotBinding, binding, tableSnapshotSha256 } = record;
    const empty = Array.isArray(tableSnapshot) && !tableSnapshot.length;
    if (
      tableSnapshot === undefined ||
      snapshotBinding.schemaVersion !== (empty ? 'pdf-input-snapshot@1' : 'pdf-input-snapshot@2') ||
      (!empty &&
        tableSnapshot !== null &&
        !validTablePages(tableSnapshot, record.snapshot.pages.length)) ||
      tableDigest(binding, snapshotBinding, tableSnapshot) !== tableSnapshotSha256
    )
      fail('WEB_PDF_RECORD_CHANGED');
    if (tableSnapshot === null)
      return { unavailable: tableMiss(page, 'WEB_PDF_TABLE_EVIDENCE_LIMIT') };
    const tables = tableSnapshot[page - 1] ?? [];
    if (!tables.length) return { unavailable: tableMiss(page, 'WEB_PDF_NO_STRUCTURED_TABLE') };
    return {
      tables,
      common: {
        url: record.binding.downloadUrl,
        retrievedAt: record.retrievedAt,
        originalSha256: record.snapshot.originalSha256,
        page,
        pages: record.snapshot.pages.length,
        ...(record.partial ? { partial: true } : {})
      }
    };
  };
  return Object.freeze({
    ...(boundedRead
      ? {
          async target(linkId: string) {
            return (await context(linkId)).binding.downloadUrl;
          }
        }
      : {}),
    async acquire(
      linkId: string,
      { signal, attempt = 1 }: ReadOptions & { signal?: AbortSignal } = {}
    ): Promise<Acquisition> {
      signal?.throwIfAborted();
      const proven = await context(linkId);
      const name = directoryName(proven, attempt);
      if (attempt === 2) {
        const first = await existing(proven);
        if (first && first.status !== 'unavailable') return safeSummary(first);
        // A different consumed HTML receipt can name the same URL. It must not
        // bypass a held retry or enable an unrelated second acquisition slot.
        if (
          first?.status !== 'unavailable' ||
          first.localRequestClosed ||
          !retryableOriginalRead(first.code)
        )
          fail('WEB_PDF_SCOPE_DENIED');
      }
      const root = await ensureSafeDirectory(
          join(await safeDirectory(projectDir), 'web-linked-pdf')
        ),
        directory = join(root, name);
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (e) {
        if (errorDetails(e).code === 'EEXIST')
          return safeSummary(await readRecord(directory, proven.binding));
        throw e;
      }
      await syncDir(root);
      const base: Base = {
        schemaVersion: withTables ? 'web-linked-pdf-record@2' : 'web-linked-pdf-record@1',
        binding: proven.binding
      };
      let result: Retained;
      try {
        let response: unknown;
        try {
          response = await fetchPdf({
            url: proven.binding.downloadUrl,
            signal,
            networkProfile: proven.binding.networkProfile,
            ...(boundedRead && fetchPdf === acquireApprovedWebPdf
              ? { recordLocalTimeoutClose: true, classifyTemporaryHttp: true }
              : {})
          });
        } catch (e) {
          const { code, dispatchState } = errorDetails(e);
          if (
            boundedRead &&
            fetchPdf === acquireApprovedWebPdf &&
            code === 'WEB_TIMEOUT' &&
            originalDirectGetTimeoutProof(e)
          )
            throw e;
          if (dispatchState !== 'not-dispatched' && dispatchState !== 'response-observed') {
            const reason = typeof code === 'string' ? code : 'WEB_PDF_OUTCOME_UNKNOWN';
            throw Object.assign(new Error(reason), {
              code: reason,
              dispatchState: 'outcome-unknown'
            });
          }
          throw e;
        }
        signal?.throwIfAborted();
        if (!successful(response, proven.binding.downloadUrl)) fail('WEB_PDF_RESPONSE_UNBOUND');
        if (
          typeof response.contentType !== 'string' ||
          response.contentType.trim().toLowerCase() !== 'application/pdf'
        )
          fail('WEB_PDF_CONTENT_TYPE');
        if (!Buffer.isBuffer(response.body) || response.body.length > LINKED_PDF_LIMITS.bytes)
          fail('WEB_BODY_LIMIT');
        if (!response.body.subarray(0, 5).equals(Buffer.from('%PDF-')))
          fail('WEB_PDF_INVALID_MAGIC');
        if (
          typeof response.fetchedAt !== 'string' ||
          !Number.isFinite(Date.parse(response.fetchedAt))
        )
          fail('WEB_PDF_RESPONSE_UNBOUND');
        const { snapshot, binding, partial } = await prepareLinkedWebPdfSnapshot(response.body, {
          signal,
          allowPrefix: boundedRead
        });
        const pages = pageSnapshot(snapshot);
        if (!verifyPageSnapshot(pages)) fail('WEB_PDF_RECORD_CHANGED');
        result = {
          ...base,
          status: 'saved',
          retrievedAt: response.fetchedAt,
          snapshotBinding: binding,
          snapshot: pages,
          pageSnapshotSha256: digest(JSON.stringify([binding, pages, ...(partial ? [true] : [])])),
          ...(partial ? { partial: true } : {})
        };
        if (withTables) {
          // The parser strips unsupported/oversized grids before returning a
          // normalized snapshot. Even a future tighter local cap must not drop
          // valid page text or retroactively label those tables as verified.
          const tableSnapshot =
            snapshot.tables === undefined
              ? []
              : validTablePages(snapshot.tables, pages.pages.length)
                ? snapshot.tables
                : null;
          result = {
            ...result,
            tableSnapshot,
            tableSnapshotSha256: tableDigest(proven.binding, binding, tableSnapshot)
          };
        }
      } catch (e) {
        // Only explicit, settled facts may become unavailable. Unobserved transport
        // outcomes or host failure leave the reservation held and non-replayed.
        const { code, dispatchState } = errorDetails(e);
        const localClose =
          boundedRead &&
          fetchPdf === acquireApprovedWebPdf &&
          code === 'WEB_TIMEOUT' &&
          Boolean(originalDirectGetTimeoutProof(e));
        if (!unavailable(code) || (dispatchState === 'outcome-unknown' && !localClose)) throw e;
        result = {
          ...base,
          status: 'unavailable',
          code,
          ...(localClose ? { localRequestClosed: true } : {})
        };
      }
      signal?.throwIfAborted();
      const encoded = Buffer.from(JSON.stringify(result));
      const retained =
        encoded.length <= maxRecordBytes
          ? encoded
          : Buffer.from(JSON.stringify({ ...base, status: 'unavailable', code: 'PDF_LIMIT_TEXT' }));
      if (encoded !== retained) result = { ...base, status: 'unavailable', code: 'PDF_LIMIT_TEXT' };
      await publishImmutable(directory, 'final.json', retained, signal);
      await syncDir(directory);
      return safeSummary(result);
    },
    async readPage(linkId: string, page: number, { attempt }: ReadOptions = {}) {
      const { proven, record } = await retainedPage(linkId, page, attempt);
      if (record?.status !== 'saved') return safeSummary(record);
      if (outsidePrefix(record, page)) return missedPrefix(record, page);
      const text = record.snapshot.pages[page - 1];
      if (webTextPageSizes(text).some((n) => n > WEB_TEXT_PAGE_BYTES))
        return {
          kind: 'web-pdf-page-unavailable@1' as const,
          status: 'unavailable',
          code: 'WEB_PDF_PAGE_TEXT_LIMIT',
          page
        };
      if (!text.trim())
        return {
          kind: 'web-pdf-page-unavailable@1' as const,
          status: 'unavailable',
          code: 'WEB_PDF_NO_EXTRACTABLE_TEXT',
          page
        };
      return {
        kind: 'web-pdf-original-page' as const,
        url: record.binding.downloadUrl,
        retrievedAt: record.retrievedAt,
        originalSha256: record.snapshot.originalSha256,
        page,
        pages: record.snapshot.pages.length,
        text,
        sha256: digest(text),
        ...(record.partial ? { partial: true } : {}),
        sourceRef:
          'web-pdf-page:sha256:' +
          digest(
            JSON.stringify([proven.key, record.snapshotBinding.snapshotSha256, page, digest(text)])
          )
      };
    },
    ...(withTables
      ? {
          async readTables(linkId: string, page: number, { attempt }: ReadOptions = {}) {
            const { record } = await retainedPage(linkId, page, attempt);
            const { tables, common, unavailable } = tableData(record, page);
            return unavailable ?? { kind: 'web-pdf-original-tables@1' as const, ...common, tables };
          },
          async readCell(
            linkId: string,
            selection: PdfCellLocation & { page: number },
            { attempt }: ReadOptions = {}
          ) {
            if (
              !selection ||
              typeof selection !== 'object' ||
              Array.isArray(selection) ||
              Object.keys(selection).sort().join(',') !== 'column,page,row,table'
            )
              fail('WEB_PDF_CELL_INVALID');
            const { page, table, row, column } = selection;
            if (
              ![
                [table, pdfCellLimits.table],
                [row, pdfCellLimits.row],
                [column, pdfCellLimits.column]
              ].every(([n, limit]) => Number.isSafeInteger(n) && n >= 1 && n <= limit)
            )
              fail('WEB_PDF_CELL_INVALID');
            const { proven, record } = await retainedPage(linkId, page, attempt);
            const { tables, common, unavailable } = tableData(record, page);
            if (unavailable) return unavailable;
            if (record?.status !== 'saved' || !tables) fail('WEB_PDF_RECORD_CHANGED');
            const chosen = tables[table - 1],
              dataRow = chosen?.rows[row - 1],
              point = dataRow?.cells[column - 1];
            if (!point) return tableMiss(page, 'WEB_PDF_CELL_UNAVAILABLE');
            const cell: PdfCell = {
              schemaVersion: 'pdf-table-cell@1',
              table,
              row,
              column,
              caption: chosen.caption,
              rowLabel: dataRow.label,
              header: chosen.headers[column - 1],
              unit: chosen.unit,
              at: point.at
            };
            const text = point.text,
              sha256 = digest(text);
            return {
              kind: 'web-pdf-original-cell@1' as const,
              ...common,
              text,
              sha256,
              cell,
              sourceRef:
                'web-pdf-cell:sha256:' +
                digest(
                  JSON.stringify([
                    proven.key,
                    record.snapshotBinding.snapshotSha256,
                    page,
                    cell,
                    sha256
                  ])
                )
            };
          }
        }
      : {})
  });
}
