import { visualBinding, visualMarker, visualSourceId, type VisualPage } from './visual-proof.mts';
import { fork, type ChildProcess } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { open, constants, readFile, realpath } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { sha256, validateSource, type AcquiredSource } from '../artifacts/source.mts';
import { UPLOADED_PDF_LIMITS, LINKED_PDF_LIMITS, type PdfLimits } from './parse-limits.mts';
import {
  validPdfTables,
  type PdfTable,
  type PdfCellLocation,
  type PdfCell
} from './table-evidence.mts';
type Fields = Record<string, unknown>;
type TablePages = readonly (readonly PdfTable[])[];
type PdfOriginal = { bytes: Buffer; synthetic: boolean };
type ParsedPdf = {
  parser: typeof parser;
  pages: readonly string[];
  tables?: TablePages;
  partial?: true;
};
type ReadOptions = { signal?: AbortSignal };
export type PdfSnapshot = Readonly<{
  parser: typeof parser;
  parserWorkerSha256: string;
  originalBase64: string;
  originalSha256: string;
  originalBytes: number;
  synthetic: boolean;
  pages: readonly string[];
}> &
  (
    | Readonly<{ schemaVersion: 'pdf-input-snapshot@1'; tables?: never }>
    | Readonly<{ schemaVersion: 'pdf-input-snapshot@2'; tables: TablePages }>
  );
type PdfArtifact = { artifactId: string };
type PdfStore = {
  put(input: { format: 'pdf'; content: Buffer }, options: ReadOptions): Promise<PdfArtifact>;
};
type ParseOptions = ReadOptions & {
  timeoutMs?: number;
  workerUrl?: URL;
  onSpawn?: (pid: number | undefined) => void;
  onReady?: () => void;
};
const object = (input: unknown): input is Fields =>
  input !== null && typeof input === 'object' && !Array.isArray(input);
const failureCode = (reason: unknown) => (object(reason) ? reason.code : undefined);
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const parserWorkerUrl = () => new URL('./parser-worker.mts', import.meta.url);

const validTablePages = (tables: unknown, count: number): tables is TablePages =>
  Array.isArray(tables) &&
  tables.length === count &&
  tables.some((t) => t?.length) &&
  tables.every((t) => validPdfTables(t) && Buffer.byteLength(JSON.stringify(t)) <= 24000) &&
  Buffer.byteLength(JSON.stringify(tables)) <= 131072;
const freezeTree = <T,>(value: T): T => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
};
const error = (code: string) => Object.assign(new Error(code), { code });
function fail(code: string): never {
  throw error(code);
}
const cancelled = (signal?: AbortSignal) => {
  if (signal?.aborted) fail('PDF_CANCELLED');
};
const parser = 'pdf2json@4.1.0';
const failures = new Set(['PDF_LIMIT_PAGES', 'PDF_LIMIT_TEXT', 'PDF_PARSE_FAILED']);
// Process options are a host-only testing seam, never model arguments.
export function parsePdfBytes(bytes: Buffer, options?: ParseOptions): Promise<ParsedPdf> {
  return parseBoundedPdfBytes(bytes, options);
}
async function parseBoundedPdfBytes(
  bytes: Buffer,
  { signal, timeoutMs = 5000, workerUrl = parserWorkerUrl(), onSpawn, onReady }: ParseOptions = {},
  linked = false,
  allowPrefix = false
) {
  const limits = linked ? LINKED_PDF_LIMITS : UPLOADED_PDF_LIMITS;
  cancelled(signal);
  if (!Buffer.isBuffer(bytes)) fail('PDF_INVALID_FORMAT');
  if (bytes.length > limits.bytes) fail('PDF_LIMIT_BYTES');
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) fail('PDF_INVALID_FORMAT');
  if (/\/Encrypt\b/.test(bytes.toString('latin1'))) fail('PDF_ENCRYPTED');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000)
    fail('PDF_INVALID_LIMIT');
  return new Promise<ParsedPdf>((resolveResult, reject) => {
    let child: ChildProcess | undefined,
      timer: NodeJS.Timeout | undefined,
      cleanupTimer: NodeJS.Timeout | undefined,
      settled = false,
      exited = false,
      outcome: { code: string } | { parsed: ParsedPdf };
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      signal?.removeEventListener('abort', abort);
    };
    const deliver = () => {
      cleanup();
      if ('code' in outcome) reject(error(outcome.code));
      else resolveResult(outcome.parsed);
    };
    const finish = (...[code, value]: [code: string] | [code: null, parsed: ParsedPdf]) => {
      if (settled) return;
      settled = true;
      outcome = code === null ? { parsed: value } : { code };
      clearTimeout(timer);
      if (!child || exited) {
        deliver();
        return;
      }
      // Successful IPC alone is not process termination. Await the owned exit.
      child.kill('SIGKILL');
      cleanupTimer = setTimeout(() => {
        cleanup();
        reject(error('PDF_CLEANUP_FAILED'));
      }, 1000);
    };
    const abort = () => finish('PDF_CANCELLED');
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish('PDF_TIMEOUT'), timeoutMs);
    try {
      cancelled(signal);
      child = fork(fileURLToPath(workerUrl), [], {
        execPath: process.execPath,
        execArgv: ['--max-old-space-size=128', '--disallow-code-generation-from-strings'],
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { LANG: 'C.UTF-8', TZ: 'UTC', PDF2JSON_DISABLE_LOGS: '1' }
      });
      child.once('error', () => finish('PDF_PARSE_FAILED'));
      child.once('exit', () => {
        exited = true;
        if (settled) deliver();
        else finish('PDF_PARSE_FAILED');
      });
      child.on('message', (message) => {
        if (settled) return;
        try {
          if (!object(message)) throw new Error('protocol');
          if (message?.kind === 'ready') {
            onReady?.();
            return;
          }
          if (
            message?.kind === 'failure' &&
            typeof message.code === 'string' &&
            failures.has(message.code)
          ) {
            finish(message.code);
            return;
          }
          if (
            message?.kind !== 'parsed' ||
            message.parser !== parser ||
            !Array.isArray(message.pages) ||
            !message.pages.length ||
            message.pages.length > limits.pages
          )
            throw new Error('protocol');
          let total = 0;
          for (const text of message.pages) {
            if (
              typeof text !== 'string' ||
              text.includes('\0') ||
              Buffer.byteLength(text) > limits.pageTextBytes
            )
              throw new Error('text');
            total += Buffer.byteLength(text);
          }
          if (total > limits.totalTextBytes) throw new Error('text');
          if (
            message.tables !== undefined &&
            !validTablePages(message.tables, message.pages.length)
          )
            throw new Error('table');
          if (
            message.partial !== undefined &&
            (!allowPrefix || message.partial !== true || !message.pages.some((text) => text.trim()))
          )
            throw new Error('partial');
          finish(null, {
            parser,
            pages: message.pages,
            ...(message.tables ? { tables: message.tables } : {}),
            ...(message.partial ? { partial: true } : {})
          });
        } catch {
          finish('PDF_PARSE_FAILED');
        }
      });
      onSpawn?.(child.pid);
      cancelled(signal);
      child.send(
        {
          bytes,
          ...(linked
            ? { profile: allowPrefix ? 'linked-web-pdf-bounded@1' : 'linked-web-pdf@1' }
            : {})
        },
        (sendError) => {
          if (sendError) finish('PDF_PARSE_FAILED');
        }
      );
    } catch (e) {
      finish(failureCode(e) === 'PDF_CANCELLED' ? 'PDF_CANCELLED' : 'PDF_PARSE_FAILED');
    }
  });
}
async function selectedBytes(input: Fields, signal?: AbortSignal): Promise<PdfOriginal> {
  cancelled(signal);
  if (Object.keys(input).length === 0) {
    const fixture = JSON.parse(
      await readFile(new URL('../../fixtures/local-pdf.json', import.meta.url), 'utf8')
    ).documents.text;
    const bytes = Buffer.from(fixture.base64, 'base64');
    if (fixture.synthetic !== true || sha256(bytes) !== fixture.sha256)
      fail('PDF_FIXTURE_IDENTITY');
    return { bytes, synthetic: true };
  }
  if (
    Object.keys(input).length !== 1 ||
    typeof input.path !== 'string' ||
    !input.path ||
    input.path.includes('\0')
  )
    fail('PDF_INVALID_INPUT');
  if (extname(input.path).toLowerCase() !== '.pdf') fail('PDF_INVALID_FORMAT');
  let handle;
  try {
    const path = resolve(input.path);
    if ((await realpath(path)) !== path) fail('PDF_UNSAFE_FILE');
    // A named pipe must not block before the regular-file check can run.
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await handle.stat();
    if (!before.isFile()) fail('PDF_UNSAFE_FILE');
    if (before.size > 1048576) fail('PDF_LIMIT_BYTES');
    const buffer = Buffer.alloc(1048577);
    let offset = 0;
    while (offset < buffer.length) {
      cancelled(signal);
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > 1048576) fail('PDF_LIMIT_BYTES');
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || after.size !== offset)
      fail('PDF_CHANGED_DURING_READ');
    return { bytes: buffer.subarray(0, offset), synthetic: false };
  } catch (e) {
    const code = failureCode(e);
    if (typeof code === 'string' && code.startsWith('PDF_')) throw e;
    return fail(code === 'ELOOP' ? 'PDF_UNSAFE_FILE' : 'PDF_INPUT_UNAVAILABLE');
  } finally {
    await handle?.close();
  }
}
// Prepared snapshots are host-owned recovery material, not model-provided parser
// claims. Admission pins all original and extracted bytes before execution starts.
export function normalizePdfSnapshot(value: unknown): PdfSnapshot {
  return normalizeBoundedPdfSnapshot(value, UPLOADED_PDF_LIMITS);
}
function normalizeBoundedPdfSnapshot(value: unknown, limits: PdfLimits): PdfSnapshot {
  function invalid(): never {
    return fail('PDF_INVALID_SNAPSHOT');
  }
  if (!object(value)) invalid();
  const typed = value.schemaVersion === 'pdf-input-snapshot@2';
  if (
    Object.keys(value).sort().join(',') !==
      'originalBase64,originalBytes,originalSha256,pages,parser,parserWorkerSha256,schemaVersion,synthetic' +
        (typed ? ',tables' : '') ||
    (!typed && value.schemaVersion !== 'pdf-input-snapshot@1') ||
    value.parser !== parser ||
    typeof value.parserWorkerSha256 !== 'string' ||
    !/^([a-f0-9]{64})$/.test(value.parserWorkerSha256) ||
    typeof value.synthetic !== 'boolean' ||
    typeof value.originalBase64 !== 'string' ||
    value.originalBase64.length > 4 * Math.ceil(limits.bytes / 3) ||
    !integer(value.originalBytes) ||
    value.originalBytes < 5 ||
    value.originalBytes > limits.bytes ||
    !Array.isArray(value.pages) ||
    !value.pages.length ||
    value.pages.length > limits.pages
  )
    invalid();
  const bytes = Buffer.from(value.originalBase64, 'base64');
  if (
    bytes.toString('base64') !== value.originalBase64 ||
    bytes.length !== value.originalBytes ||
    sha256(bytes) !== value.originalSha256 ||
    !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
    /\/Encrypt\b/.test(bytes.toString('latin1'))
  )
    invalid();
  let total = 0;
  const pages = value.pages.map((text: unknown) => {
    if (
      typeof text !== 'string' ||
      text.includes('\0') ||
      Buffer.byteLength(text) > limits.pageTextBytes
    )
      invalid();
    total += Buffer.byteLength(text);
    return text;
  });
  if (total > limits.totalTextBytes) invalid();
  const body = {
    parser: parser as typeof parser,
    parserWorkerSha256: value.parserWorkerSha256,
    originalBase64: value.originalBase64,
    originalSha256: value.originalSha256,
    originalBytes: value.originalBytes,
    synthetic: value.synthetic,
    pages: Object.freeze(pages)
  };
  if (typed) {
    if (!validTablePages(value.tables, pages.length)) invalid();
    return Object.freeze({
      schemaVersion: 'pdf-input-snapshot@2',
      ...body,
      tables: freezeTree(structuredClone(value.tables))
    });
  }
  return Object.freeze({ schemaVersion: 'pdf-input-snapshot@1', ...body });
}
export function pdfSnapshotBinding(snapshot: unknown, visual?: unknown) {
  const value = normalizePdfSnapshot(snapshot);
  return bindPdfSnapshot(value, visual === undefined ? undefined : visualBinding(value, visual));
}
function bindPdfSnapshot(value: PdfSnapshot, visual?: VisualPage) {
  return Object.freeze({
    schemaVersion: value.schemaVersion,
    parser: value.parser,
    parserWorkerSha256: value.parserWorkerSha256,
    originalSha256: value.originalSha256,
    originalBytes: value.originalBytes,
    snapshotSha256: sha256(JSON.stringify(visual ? { snapshot: value, visual } : value))
  });
}
export async function preparePdfSnapshot({
  input = {},
  signal
}: ReadOptions & { input?: unknown } = {}): Promise<PdfSnapshot> {
  if (!object(input)) fail('PDF_INVALID_INPUT');
  const original = await selectedBytes(structuredClone(input), signal);
  return freezePdfBytes(original, { signal });
}
export async function prepareUploadedPdfSnapshot(
  bytes: Buffer,
  { signal }: ReadOptions = {}
): Promise<PdfSnapshot> {
  return freezePdfBytes({ bytes, synthetic: false }, { signal });
}
// This path is called only by the linked source owner after URL and body validation.
export async function prepareLinkedWebPdfSnapshot(
  bytes: Buffer,
  { signal, allowPrefix = false }: ReadOptions & { allowPrefix?: boolean } = {}
) {
  const original = { bytes, synthetic: false },
    parsed = await parseBoundedPdfBytes(bytes, { signal }, true, allowPrefix);
  const snapshot = await freezeParsedPdf(original, parsed, signal, LINKED_PDF_LIMITS);
  return {
    snapshot,
    binding: bindPdfSnapshot(snapshot),
    ...(parsed.partial ? { partial: true } : {})
  };
}
async function freezePdfBytes(original: PdfOriginal, { signal }: ReadOptions) {
  return freezeParsedPdf(
    original,
    await parseBoundedPdfBytes(original.bytes, { signal }),
    signal,
    UPLOADED_PDF_LIMITS
  );
}
async function freezeParsedPdf(
  original: PdfOriginal,
  parsed: ParsedPdf,
  signal: AbortSignal | undefined,
  limits: PdfLimits
): Promise<PdfSnapshot> {
  cancelled(signal);
  return normalizeBoundedPdfSnapshot(
    {
      schemaVersion: parsed.tables ? 'pdf-input-snapshot@2' : 'pdf-input-snapshot@1',
      parser: parsed.parser,
      parserWorkerSha256: sha256(await readFile(parserWorkerUrl())),
      originalBase64: original.bytes.toString('base64'),
      originalSha256: sha256(original.bytes),
      originalBytes: original.bytes.length,
      synthetic: original.synthetic,
      pages: parsed.pages,
      ...(parsed.tables ? { tables: parsed.tables } : {})
    },
    limits
  );
}
function selectPdfCell(
  tables: readonly PdfTable[] | undefined,
  { table, row, column }: PdfCellLocation
): { text: string; cell: PdfCell } | null {
  const t = tables?.[table - 1],
    r = t?.rows[row - 1],
    c = r?.cells[column - 1];
  if (!c || !r || !t) return null;
  return {
    text: c.text,
    cell: {
      schemaVersion: 'pdf-table-cell@1',
      table,
      row,
      column,
      caption: t.caption,
      rowLabel: r.label,
      header: t.headers[column - 1],
      unit: t.unit,
      at: c.at
    }
  };
}
// Caller holds an admitted normalized snapshot. Do not reparse or repair
// original input to revalidate retained reports/checkpoints.
export function matchesFrozenPdfCell(snapshot: PdfSnapshot | undefined, source: unknown) {
  if (!object(source) || !object(source.pdf) || !integer(source.page) || !object(source.pdf.cell))
    return false;
  const cell = source.pdf.cell;
  if (!integer(cell.table) || !integer(cell.row) || !integer(cell.column)) return false;
  if (
    !cell ||
    snapshot?.schemaVersion !== 'pdf-input-snapshot@2' ||
    source.pdf.originalSha256 !== snapshot.originalSha256
  )
    return false;
  const expected = selectPdfCell(snapshot.tables[source.page - 1], {
    table: cell.table,
    row: cell.row,
    column: cell.column
  });
  return (
    expected !== null && source.text === expected.text && isDeepStrictEqual(cell, expected.cell)
  );
}
export function normalizePdfInput(input: { snapshot?: unknown; visual?: unknown }) {
  const snapshot = normalizePdfSnapshot(input.snapshot);
  if (
    Object.keys(input).sort().join(',') !==
    (input.visual === undefined ? 'snapshot' : 'snapshot,visual')
  )
    fail('PDF_INVALID_INPUT');
  return Object.freeze({
    snapshot,
    ...(input.visual === undefined ? {} : { visual: visualBinding(snapshot, input.visual) })
  });
}

export function openPdfInput({ input, store }: { input: unknown; store: PdfStore }) {
  if (!object(input) || !store?.put) fail('PDF_INVALID_INPUT');
  const configured = structuredClone(input);
  const scoped = Object.hasOwn(configured, 'snapshot') ? normalizePdfInput(configured) : undefined;
  const snapshot = scoped?.snapshot,
    visual = scoped?.visual;
  const lifetime = new AbortController();
  let pending: Promise<ParsedPdf & PdfOriginal> | undefined,
    artifact: Promise<PdfArtifact> | undefined,
    cleanupError: unknown;
  const load = (signal?: AbortSignal) =>
    (pending ??= (async () => {
      try {
        if (snapshot) {
          cancelled(signal);
          return {
            bytes: Buffer.from(snapshot.originalBase64, 'base64'),
            synthetic: snapshot.synthetic,
            parser: snapshot.parser,
            pages: snapshot.pages,
            tables: snapshot.tables
          };
        }
        const original = await selectedBytes(configured, signal);
        const parsed = await parsePdfBytes(original.bytes, { signal });
        return { ...original, ...parsed };
      } catch (e) {
        if (failureCode(e) === 'PDF_CLEANUP_FAILED') cleanupError = e;
        throw e;
      }
    })());
  async function readPage(
    page: number,
    { signal, selection }: ReadOptions & { selection?: PdfCellLocation } = {}
  ): Promise<AcquiredSource> {
    if (!Number.isSafeInteger(page) || page < 1 || page > 16) fail('PDF_INVALID_PAGE');
    const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    cancelled(combined);
    const value = await load(combined);
    cancelled(combined);
    if (page > value.pages.length) fail('PDF_INVALID_PAGE');
    const tablePage = value.tables?.[page - 1];
    let text = value.pages[page - 1],
      evidence: { cell?: PdfCell; tables?: readonly PdfTable[] } = {},
      suffix = '';
    if (visual) {
      if (selection || page !== visual.page) fail('PDF_VISUAL_SCOPE');
      text = visualMarker(visual);
    } else if (selection) {
      const { table, row, column } = selection,
        selected = selectPdfCell(tablePage, selection);
      if (!selected) fail('PDF_CELL_UNAVAILABLE');
      text = selected.text;
      suffix = `:t${table}:r${row}:c${column}`;
      evidence = { cell: selected.cell };
    } else if (tablePage?.length) evidence = { tables: tablePage };
    if (!text.trim()) fail('PDF_NO_TEXT');
    artifact ??= store.put({ format: 'pdf', content: value.bytes }, { signal: combined });
    const original = await artifact;
    try {
      cancelled(combined);
      const hash = sha256(value.bytes);
      return validateSource({
        sourceId: visual ? visualSourceId(visual) : `pdf:${hash}:p${page}${suffix}`,
        documentId: `pdf:${hash}`,
        name: value.synthetic ? 'Original synthetic local PDF' : 'Operator-selected local PDF',
        version: (visual ? visual.profile : parser) + ':' + hash,
        page,
        text,
        sha256: sha256(text),
        mediaType: 'text/plain; charset=utf-8',
        pdf: {
          originalArtifactId: original.artifactId,
          originalSha256: hash,
          originalBytes: value.bytes.length,
          parser,
          pageCount: value.pages.length,
          synthetic: value.synthetic,
          ...(visual
            ? { extraction: 'visual-inference', visualInspection: 'unverified', visual }
            : { extraction: 'text-layer', visualInspection: 'not-performed', ...evidence })
        }
      });
    } catch (e) {
      if (object(e)) e.artifactEffects = [{ kind: 'artifact', artifactId: original.artifactId }];
      throw e;
    }
  }
  return {
    readPage,
    visual,
    verifyCell(source: unknown) {
      return matchesFrozenPdfCell(snapshot, source);
    },
    readCell(
      { page, table, row, column }: PdfCellLocation & { page: number },
      context: ReadOptions = {}
    ) {
      return readPage(page, { ...context, selection: { table, row, column } });
    },
    async close() {
      lifetime.abort();
      await pending?.catch(() => {});
      await artifact?.catch(() => {});
      if (cleanupError) throw cleanupError;
    }
  };
}
