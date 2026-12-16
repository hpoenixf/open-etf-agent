import { WEB_ORIGINAL_MAX_BYTES } from '../web/policy.mts';
import { webOriginalArtifactId } from './web-source.mts';
import { validateProtectedReportReceipt } from './report.mts';
import { open, constants, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory, ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { sha256, validateSource, DOCUMENT_REVOCATION_PROFILE } from './source.mts';
import type { ReportReceipt } from './report.mts';
import type { StoredSource } from './result-store.mts';

const formats = {
  'web-original': { extension: 'bin', mediaType: 'application/octet-stream' },
  pdf: { extension: 'pdf', mediaType: 'application/pdf' },
  markdown: { extension: 'md', mediaType: 'text/markdown; charset=utf-8' },
  html: { extension: 'html', mediaType: 'text/html; charset=utf-8' },
  csv: { extension: 'csv', mediaType: 'text/csv; charset=utf-8' },
  svg: { extension: 'svg', mediaType: 'image/svg+xml; charset=utf-8' }
} as const;
export type ArtifactFormat = keyof typeof formats;
export type ArtifactProtection = Readonly<{
  profile: typeof DOCUMENT_REVOCATION_PROFILE;
  authorityId: string;
  libraryId: string;
  rootId: string;
  runId: string;
}>;
export type ArtifactDescriptor<F extends ArtifactFormat = ArtifactFormat> = {
  artifactId: string;
  sha256: string;
  format: F;
  mediaType: (typeof formats)[F]['mediaType'];
  bytes: number;
  contentPath: string;
};
type ProtectedDescriptor<F extends ArtifactFormat> = ArtifactDescriptor<F> & {
  schemaVersion: 'protected-artifact@1';
  protection: ArtifactProtection;
};
type OpenedArtifact = Omit<ArtifactDescriptor, 'bytes'> & { bytes: Buffer };
export type ArtifactEffect =
  | { kind: 'artifact-content'; sha256: string }
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'revision'; revisionId: string };
export type ExportFailure = Error & { artifactEffects?: ArtifactEffect[]; partialPaths?: string[] };
export type Dependency = Readonly<{
  resultRef: string;
  sourceId?: unknown;
  documentId?: unknown;
  documentVersion?: unknown;
  page?: unknown;
  sourceSha256?: unknown;
}>;
export type ProtectedOutput = {
  schemaVersion: 'protected-output@2';
  protection: ArtifactProtection;
  reportDescriptor: ProtectedDescriptor<'markdown'>;
  attachmentDescriptors: ProtectedDescriptor<'csv'>[];
  revisionId: string;
  revisionSha256: string;
  dependenciesHash: string;
  reportReceipt: ReportReceipt;
};
export type OutputProof = {
  output: ProtectedOutput;
  reportBytes: Buffer;
  revisionBytes: Buffer;
  attachmentBytes: Buffer[];
};
type RevisionRequest = {
  reportId: string;
  attachmentIds?: readonly unknown[];
  sources: readonly unknown[];
  dependencies?: readonly Dependency[];
};
type RevisionInput = RevisionRequest & { attachmentIds: readonly unknown[] };
type RevisionIdentity = {
  reportId: string;
  attachmentIds: readonly string[];
  sources: StoredSource[];
  revisionId: string;
};
type Revision = RevisionIdentity &
  (
    | { schemaVersion: 'open-etf-artifact-revision@1'; protection?: never; dependencies?: never }
    | {
        schemaVersion: 'protected-artifact-revision@2';
        protection: ArtifactProtection;
        dependencies: readonly Dependency[];
      }
  );
type StoreOptions = { directory: string; readOnly?: boolean; protection?: unknown };
type WriteOptions = { signal?: AbortSignal };
type ArtifactInput<F extends ArtifactFormat> = {
  format: F;
  content: F extends 'pdf' | 'web-original' ? Buffer : F extends 'csv' ? unknown : string;
};
export class ArtifactStoreValidationError extends Error {}

function fail(message: string): never {
  throw new ArtifactStoreValidationError(message);
}
function parseStoredRecord(bytes: Buffer, invalid: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) fail(invalid);
    throw error;
  }
}
const safeInteger = (v: unknown): v is number => Number.isSafeInteger(v);
const bytesOf = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
const artifactPattern = /^artifact:sha256:([a-f0-9]{64})$/;
const revisionPattern = /^revision:sha256:([a-f0-9]{64})$/;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function encodeCsv(rows: unknown): string {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 1000 ||
    !Array.isArray(rows[0]) ||
    !rows[0].length ||
    rows[0].length > 32
  )
    fail('Invalid CSV rows');
  const width = rows[0].length;
  let total = 0;
  const lines = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== width) fail('Invalid CSV width');
    const cells = [];
    for (let index = 0; index < width; index++) {
      const cell = row[index];
      if (typeof cell !== 'string' || Buffer.byteLength(cell) > 64000 || /\u0000/.test(cell))
        fail('Invalid CSV cell');
      let value = /^[\s]*[=+@-]/.test(cell) || /^[\t\r]/.test(cell) ? "'" + cell : cell;
      if (/[",\r\n]/.test(value)) value = '"' + value.replaceAll('"', '""') + '"';
      total += Buffer.byteLength(value) + (index ? 1 : 0);
      if (total > 1048576) fail('CSV too large');
      cells.push(value);
    }
    total += 2;
    if (total > 1048576) fail('CSV too large');
    lines.push(cells.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
function encode(format: ArtifactFormat, content: unknown): Buffer {
  if (format === 'web-original') {
    if (!Buffer.isBuffer(content) || !content.length || content.length > WEB_ORIGINAL_MAX_BYTES)
      fail('Invalid Web original artifact');
    return Buffer.from(content);
  }
  if (format === 'pdf') {
    if (
      !Buffer.isBuffer(content) ||
      content.length > 1048576 ||
      !content.subarray(0, 5).equals(Buffer.from('%PDF-'))
    )
      fail('Invalid PDF artifact');
    return Buffer.from(content);
  }
  if (!Object.hasOwn(formats, format)) fail('Unsupported artifact format');
  const text = format === 'csv' ? encodeCsv(content) : content;
  if (
    typeof text !== 'string' ||
    !text.length ||
    Buffer.byteLength(text) > 1048576 ||
    text.includes('\0')
  )
    fail('Invalid artifact content');
  const bytes = Buffer.from(text);
  if (new TextDecoder('utf-8', { fatal: true }).decode(bytes) !== text)
    fail('Invalid UTF-8 content');
  if (
    format === 'html' &&
    (!/^\s*(?:<!doctype html>\s*)?<html[\s>]/i.test(text) || !/<\/html>\s*$/i.test(text))
  )
    fail('HTML format mismatch');
  if (
    format === 'svg' &&
    (!/^\s*<svg\s[^>]*xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["'][^>]*>/i.test(text) ||
      !/<\/svg>\s*$/i.test(text) ||
      /<!DOCTYPE|<!ENTITY/i.test(text))
  )
    fail('SVG format mismatch');
  return bytes;
}
async function boundedRead(directory: string, filename: string, max: number) {
  await safeDirectory(directory);
  let handle;
  try {
    handle = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max) fail('Unsafe artifact file');
    const buffer = Buffer.alloc(max + 1);
    let at = 0;
    while (at < buffer.length) {
      const { bytesRead } = await handle.read(buffer, at, buffer.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at > max) fail('Artifact read limit');
    return buffer.subarray(0, at);
  } finally {
    await handle?.close();
  }
}
async function identicalPublish(
  directory: string,
  name: string,
  bytes: Buffer,
  signal?: AbortSignal
) {
  try {
    await publishImmutable(directory, name, bytes, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const old = await boundedRead(directory, name, Math.max(bytes.length, 1));
    if (!old.equals(bytes)) fail('Immutable artifact collision');
  }
}
function descriptor<F extends ArtifactFormat>(format: F, bytes: Buffer): ArtifactDescriptor<F> {
  const { extension, mediaType } = formats[format];
  const hash = sha256(bytes);
  const artifactId =
    'artifact:sha256:' + sha256(JSON.stringify({ sha256: hash, format, mediaType }));
  return {
    artifactId,
    sha256: hash,
    format,
    mediaType,
    bytes: bytes.length,
    contentPath: 'artifacts/objects/' + hash + '.' + extension
  };
}
// Portable recovery validates but never writes descriptors or parses an attachment.
export function verifyPortableArtifact(id: string, format: ArtifactFormat, bytes: Buffer) {
  const maximum = format === 'web-original' ? WEB_ORIGINAL_MAX_BYTES : 1048576;
  if (
    !Object.hasOwn(formats, format) ||
    !Buffer.isBuffer(bytes) ||
    !bytes.length ||
    bytes.length > maximum
  )
    fail('Invalid portable artifact bytes');
  const result = descriptor(format, bytes);
  if (result.artifactId !== id) fail('Portable artifact identity mismatch');
  return result;
}
function sourceSnapshot(input: unknown): StoredSource {
  const source = input as Record<string, unknown> | null;
  if (
    source?.derived === true ||
    source?.kind === 'derived-working-note' ||
    source?.origin === 'derived-summary'
  )
    fail('Derived observation is not an original source');
  const valid: StoredSource = validateSource(source);
  return {
    ...Object.fromEntries(
      ['sourceId', 'documentId', 'name', 'version', 'page', 'text', 'sha256', 'mediaType'].map(
        (key) => [key, valid[key]]
      )
    ),
    ...(valid.pdf ? { pdf: valid.pdf } : {}),
    ...(valid.web ? { web: valid.web } : {})
  } as StoredSource;
}
// Protected storage identities are not permissions. Session owns current grants.
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const denseArray = (value: unknown, max: number): value is unknown[] =>
  Array.isArray(value) &&
  value.length <= max &&
  Object.keys(value).length === value.length &&
  Object.keys(value).every((key, index) => key === String(index));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function protectedFail(): never {
  throw Object.assign(new Error('INVALID_PROTECTED_OUTPUT'), { code: 'INVALID_PROTECTED_OUTPUT' });
}
const protectedId = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(v) && !v.includes('://');
export function validateArtifactProtection(value: unknown): ArtifactProtection {
  if (
    !exact(value, ['profile', 'authorityId', 'libraryId', 'rootId', 'runId']) ||
    value.profile !== DOCUMENT_REVOCATION_PROFILE ||
    ['authorityId', 'libraryId', 'rootId', 'runId'].some((k) => !protectedId(value[k])) ||
    value.rootId !== value.runId
  )
    protectedFail();
  return {
    profile: value.profile,
    authorityId: value.authorityId,
    libraryId: value.libraryId,
    rootId: value.rootId,
    runId: value.runId
  } as ArtifactProtection;
}
function protectedDescriptor<F extends ArtifactFormat>(
  format: F,
  bytes: Buffer,
  input: unknown
): ProtectedDescriptor<F> {
  const protection = validateArtifactProtection(input);
  if (!['markdown', 'csv'].includes(format) || !Buffer.isBuffer(bytes)) protectedFail();
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    protectedFail();
  }
  if (!encode('markdown', text).equals(bytes)) protectedFail();
  const base = descriptor(format, bytes);
  const schemaVersion = 'protected-artifact@1';
  return {
    schemaVersion,
    protection,
    artifactId:
      'artifact:sha256:' +
      sha256(
        JSON.stringify({
          schemaVersion,
          protection,
          sha256: base.sha256,
          format,
          mediaType: base.mediaType
        })
      ),
    sha256: base.sha256,
    format,
    mediaType: base.mediaType,
    bytes: base.bytes,
    contentPath: base.contentPath
  };
}
const sourceKeys = [
  'sourceId',
  'documentId',
  'name',
  'version',
  'page',
  'text',
  'sha256',
  'mediaType'
] as const;
export function validateProtectedSourcePayload(value: unknown): StoredSource {
  if (!exact(value, sourceKeys)) protectedFail();
  const s: StoredSource = validateSource(value);
  return Object.fromEntries(sourceKeys.map((k) => [k, s[k]])) as StoredSource;
}
export function protectedDependenciesHash(dependencies: readonly Dependency[] | undefined): string {
  if (!Array.isArray(dependencies) || !dependencies.length || dependencies.length > 4)
    protectedFail();
  return sha256(
    JSON.stringify([...dependencies].sort((a, b) => a.resultRef.localeCompare(b.resultRef)))
  );
}
export const PROTECTED_OUTPUT_BYTES = 65536;
export function validateProtectedArtifactDescriptor<F extends 'markdown' | 'csv'>(
  value: unknown,
  protection: unknown,
  format: F
): ProtectedDescriptor<F> {
  const a = validateArtifactProtection(protection),
    d = value;
  if (
    !['markdown', 'csv'].includes(format) ||
    !exact(d, [
      'schemaVersion',
      'protection',
      'artifactId',
      'sha256',
      'format',
      'mediaType',
      'bytes',
      'contentPath'
    ]) ||
    d.schemaVersion !== 'protected-artifact@1' ||
    !same(d.protection, a) ||
    d.format !== format ||
    d.mediaType !== formats[format].mediaType ||
    !safeInteger(d.bytes) ||
    d.bytes < 1 ||
    d.bytes > 1048576 ||
    typeof d.artifactId !== 'string' ||
    !artifactPattern.test(d.artifactId) ||
    typeof d.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(d.sha256) ||
    d.contentPath !== 'artifacts/objects/' + d.sha256 + '.' + formats[format].extension
  )
    protectedFail();
  if (
    d.artifactId !==
    'artifact:sha256:' +
      sha256(
        JSON.stringify({
          schemaVersion: d.schemaVersion,
          protection: a,
          sha256: d.sha256,
          format: d.format,
          mediaType: d.mediaType
        })
      )
  )
    protectedFail();
  return structuredClone(d as ProtectedDescriptor<F>);
}
export function validateProtectedOutputFact(value: unknown, protection: unknown): ProtectedOutput {
  const a = validateArtifactProtection(protection);
  if (
    !exact(value, [
      'schemaVersion',
      'protection',
      'reportDescriptor',
      'attachmentDescriptors',
      'revisionId',
      'revisionSha256',
      'dependenciesHash',
      'reportReceipt'
    ]) ||
    value.schemaVersion !== 'protected-output@2' ||
    !same(value.protection, a) ||
    typeof value.revisionId !== 'string' ||
    !revisionPattern.test(value.revisionId) ||
    ![value.revisionSha256, value.dependenciesHash].every(
      (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
    ) ||
    Buffer.byteLength(JSON.stringify(value)) > PROTECTED_OUTPUT_BYTES
  )
    protectedFail();
  const d = validateProtectedArtifactDescriptor(value.reportDescriptor, a, 'markdown');
  if (!denseArray(value.attachmentDescriptors, 16)) protectedFail();
  const attachments = value.attachmentDescriptors.map((item) =>
      validateProtectedArtifactDescriptor(item, a, 'csv')
    ),
    ids = attachments.map((item) => item.artifactId);
  if (new Set(ids).size !== ids.length || ids.includes(d.artifactId)) protectedFail();
  const receipt = validateProtectedReportReceipt(value.reportReceipt);
  if (
    receipt.fileId !== 'sha256:' + d.sha256 ||
    receipt.path !== 'report.md' ||
    receipt.sha256 !== d.sha256 ||
    receipt.bytes !== d.bytes ||
    receipt.mediaType !== d.mediaType ||
    receipt.artifactId !== d.artifactId ||
    receipt.revisionId !== value.revisionId ||
    !same(receipt.attachmentIds, ids)
  )
    protectedFail();
  return structuredClone(value as ProtectedOutput);
}
export function validateProtectedOutputProof(
  proof: unknown,
  protection: unknown,
  dependencies: readonly Dependency[]
): ProtectedOutput {
  if (
    !exact(proof, ['output', 'reportBytes', 'revisionBytes', 'attachmentBytes']) ||
    !Buffer.isBuffer(proof.reportBytes) ||
    !Buffer.isBuffer(proof.revisionBytes) ||
    proof.reportBytes.length > 1048576 ||
    proof.revisionBytes.length > 5242880
  )
    protectedFail();
  const output = validateProtectedOutputFact(proof.output, protection),
    sorted = [...dependencies].sort((a, b) => a.resultRef.localeCompare(b.resultRef));
  if (
    !denseArray(proof.attachmentBytes, 16) ||
    proof.attachmentBytes.length !== output.attachmentDescriptors.length
  )
    protectedFail();
  let bytes = proof.reportBytes.length + proof.revisionBytes.length;
  for (let i = 0; i < proof.attachmentBytes.length; i++) {
    const content = proof.attachmentBytes[i];
    if (
      !Buffer.isBuffer(content) ||
      content.length > 1048576 ||
      !same(output.attachmentDescriptors[i], protectedDescriptor('csv', content, protection))
    )
      protectedFail();
    bytes += content.length;
  }
  if (bytes > 22 * 1048576) protectedFail();
  if (
    output.dependenciesHash !== protectedDependenciesHash(sorted) ||
    !same(
      output.reportDescriptor,
      protectedDescriptor('markdown', proof.reportBytes, protection)
    ) ||
    output.revisionSha256 !== sha256(proof.revisionBytes)
  )
    protectedFail();
  let record: unknown;
  try {
    record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(proof.revisionBytes));
  } catch {
    protectedFail();
  }
  if (
    !exact(record, [
      'schemaVersion',
      'protection',
      'reportId',
      'attachmentIds',
      'sources',
      'dependencies',
      'revisionId'
    ]) ||
    record.schemaVersion !== 'protected-artifact-revision@2' ||
    !same(record.protection, validateArtifactProtection(protection)) ||
    record.reportId !== output.reportDescriptor.artifactId ||
    !same(record.attachmentIds, output.reportReceipt.attachmentIds) ||
    !same(record.dependencies, sorted) ||
    record.revisionId !== output.revisionId ||
    !bytesOf(record).equals(proof.revisionBytes)
  )
    protectedFail();
  const { revisionId, ...body } = record;
  if (
    revisionId !== 'revision:sha256:' + sha256(JSON.stringify(body)) ||
    !Array.isArray(record.sources) ||
    !record.sources.length ||
    record.sources.length > 4
  )
    protectedFail();
  const seen = new Set<string>();
  for (const item of record.sources) {
    const source = validateProtectedSourcePayload(item);
    if (seen.has(source.sourceId)) protectedFail();
    seen.add(source.sourceId);
    const dep = sorted.find((x) => x.sourceId === source.sourceId);
    if (
      !dep ||
      dep.documentId !== source.documentId ||
      dep.documentVersion !== source.version ||
      dep.page !== source.page ||
      dep.sourceSha256 !== source.sha256
    )
      protectedFail();
    const identity = Object.fromEntries(
      ['sourceId', 'documentId', 'name', 'version', 'page', 'sha256', 'mediaType'].map((k) => [
        k,
        source[k]
      ])
    );
    if (dep.resultRef !== 'result:sha256:' + sha256(JSON.stringify(identity))) protectedFail();
  }
  return output;
}
export async function openArtifactStore({
  directory: inputDirectory,
  readOnly = false,
  protection: owner
}: StoreOptions) {
  const directory: string = await safeDirectory(inputDirectory);
  const protection = owner === undefined ? undefined : validateArtifactProtection(owner);
  const root = join(directory, 'artifacts');
  const objects = join(root, 'objects');
  const records = join(root, 'records');
  const revisions = join(root, 'revisions');
  const markerName = 'protection.json',
    markerPath = join(root, markerName);
  let rootExists = false;
  try {
    await safeDirectory(root);
    rootExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (protection) {
    const marker = { schemaVersion: 'protected-artifact-root@1', protection };
    if (!rootExists) {
      if (readOnly) protectedFail();
      await ensureSafeDirectory(root);
      await publishImmutable(root, markerName, bytesOf(marker));
    }
    const actual = await boundedRead(root, markerName, 4096);
    if (!actual.equals(bytesOf(marker))) protectedFail();
  } else if (rootExists) {
    try {
      await lstat(markerPath);
      protectedFail();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  for (const path of [root, objects, records, revisions])
    await (readOnly ? safeDirectory(path) : ensureSafeDirectory(path));
  async function checkMarker() {
    if (protection) {
      const actual = await boundedRead(root, markerName, 4096);
      if (!actual.equals(bytesOf({ schemaVersion: 'protected-artifact-root@1', protection })))
        protectedFail();
    } else {
      try {
        await lstat(markerPath);
        protectedFail();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  async function read(id: unknown): Promise<OpenedArtifact> {
    await checkMarker();
    const match = typeof id === 'string' && artifactPattern.exec(id);
    if (!match) fail('Invalid artifact ID');
    const record = parseStoredRecord(
      await boundedRead(records, match[1] + '.json', 4096),
      'Invalid artifact record'
    );
    if (
      !object(record) ||
      !Object.hasOwn(formats, record.format as PropertyKey) ||
      typeof record.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.sha256)
    )
      fail('Invalid artifact record');
    const format = record.format as ArtifactFormat;
    const filename = record.sha256 + '.' + formats[format].extension;
    const bytes = await boundedRead(
      objects,
      filename,
      format === 'web-original' ? WEB_ORIGINAL_MAX_BYTES : 1048576
    );
    const expected = protection
      ? protectedDescriptor(format, bytes, protection)
      : descriptor(format, bytes);
    if (JSON.stringify(record) !== JSON.stringify(expected) || record.artifactId !== id)
      fail('Artifact identity or bytes mismatch');
    return { ...record, bytes } as OpenedArtifact;
  }
  async function readRevision(id: unknown): Promise<Revision> {
    await checkMarker();
    const match = typeof id === 'string' && revisionPattern.exec(id);
    if (!match) fail('Invalid revision ID');
    const record = parseStoredRecord(
      await boundedRead(revisions, match[1] + '.json', 5 * 1048576),
      'Invalid revision record'
    );
    if (
      !object(record) ||
      record.revisionId !== id ||
      record.schemaVersion !==
        (protection ? 'protected-artifact-revision@2' : 'open-etf-artifact-revision@1')
    )
      fail('Invalid revision record');
    const body = protection
      ? {
          schemaVersion: record.schemaVersion,
          protection: validateArtifactProtection(record.protection),
          reportId: record.reportId,
          attachmentIds: record.attachmentIds,
          sources: record.sources,
          dependencies: record.dependencies
        }
      : {
          schemaVersion: record.schemaVersion,
          reportId: record.reportId,
          attachmentIds: record.attachmentIds,
          sources: record.sources
        };
    if (
      protection &&
      (!same(body.protection, protection) || !same(record, { ...body, revisionId: id }))
    )
      protectedFail();
    if ('revision:sha256:' + sha256(JSON.stringify(body)) !== id)
      fail('Revision identity mismatch');
    await validateRevision(body as RevisionInput);
    return structuredClone(record as Revision);
  }
  async function validateRevision({
    reportId,
    attachmentIds,
    sources,
    dependencies
  }: RevisionInput) {
    if (protection) {
      protectedDependenciesHash(dependencies);
      for (const source of sources ?? []) validateProtectedSourcePayload(source);
    }
    const report = await read(reportId);
    if (!['markdown', 'html'].includes(report.format)) fail('Invalid report format');
    if (
      !Array.isArray(attachmentIds) ||
      attachmentIds.length > 16 ||
      new Set(attachmentIds).size !== attachmentIds.length ||
      attachmentIds.includes(reportId)
    )
      fail('Invalid attachments');
    const originalAttachments = new Map<string, OpenedArtifact>();
    for (const id of attachmentIds) {
      const attachment = await read(id);
      originalAttachments.set(id, attachment);
      if (protection && attachment.format !== 'csv') protectedFail();
    }
    if (!Array.isArray(sources) || !sources.length || sources.length > 64)
      fail('Missing original sources');
    const ids = new Set<string>();
    for (const source of sources) {
      const valid = sourceSnapshot(source);
      if (JSON.stringify(valid) !== JSON.stringify(source) || ids.has(valid.sourceId))
        fail('Invalid or duplicate source snapshot');
      ids.add(valid.sourceId);
      if (valid.pdf) {
        const original = originalAttachments.get(valid.pdf.originalArtifactId);
        if (
          !original ||
          original.format !== 'pdf' ||
          original.sha256 !== valid.pdf.originalSha256 ||
          original.bytes.length !== valid.pdf.originalBytes ||
          !attachmentIds.includes(original.artifactId)
        )
          fail('PDF original attachment mismatch');
      }
      if (valid.web) {
        const original = originalAttachments.get(webOriginalArtifactId(valid.web));
        if (
          !original ||
          original.format !== 'web-original' ||
          original.sha256 !== valid.web.originalSha256 ||
          original.bytes.length !== valid.web.originalBytes ||
          !attachmentIds.includes(original.artifactId)
        )
          fail('Web original attachment mismatch');
      }
    }
  }
  return {
    async put<F extends ArtifactFormat>(
      { format, content }: ArtifactInput<F>,
      { signal }: WriteOptions = {}
    ) {
      if (readOnly) fail('Read-only artifact store');
      await checkMarker();
      const bytes = encode(format, content);
      const record = protection
        ? protectedDescriptor(format, bytes, protection)
        : descriptor(format, bytes);
      const effects: ArtifactEffect[] = [];
      try {
        await identicalPublish(
          objects,
          record.sha256 + '.' + formats[format].extension,
          bytes,
          signal
        );
        effects.push({ kind: 'artifact-content', sha256: record.sha256 });
        await identicalPublish(
          records,
          record.artifactId.slice('artifact:sha256:'.length) + '.json',
          bytesOf(record),
          signal
        );
        return structuredClone(record);
      } catch (error) {
        (error as ExportFailure).artifactEffects = effects;
        throw error;
      }
    },
    read,
    async verifyProtection() {
      await checkMarker();
      return protection ? structuredClone(protection) : null;
    },
    protection: protection ? Object.freeze(structuredClone(protection)) : undefined,
    async protectedOutputProof(receipt: ReportReceipt): Promise<OutputProof> {
      if (!protection) protectedFail();
      await checkMarker();
      validateProtectedReportReceipt(receipt);
      const report = await read(receipt.artifactId),
        revision = await readRevision(receipt.revisionId);
      const revisionBytes = await boundedRead(
        revisions,
        receipt.revisionId.slice('revision:sha256:'.length) + '.json',
        5242880
      );
      const bytes = report.bytes,
        reportDescriptor = protectedDescriptor(report.format, bytes, protection),
        attachmentDescriptors = [],
        attachmentBytes = [];
      for (const id of revision.attachmentIds) {
        const item = await read(id);
        if (item.format !== 'csv') protectedFail();
        attachmentDescriptors.push(protectedDescriptor('csv', item.bytes, protection));
        attachmentBytes.push(item.bytes);
      }
      const output = {
        schemaVersion: 'protected-output@2' as const,
        protection,
        reportDescriptor,
        attachmentDescriptors,
        revisionId: revision.revisionId,
        revisionSha256: sha256(revisionBytes),
        dependenciesHash: protectedDependenciesHash(revision.dependencies),
        reportReceipt: structuredClone(receipt)
      };
      const proof = { output, reportBytes: bytes, revisionBytes, attachmentBytes };
      validateProtectedOutputProof(proof, protection, revision.dependencies!);
      // validateProtectedOutputProof has tied the revision, format and bytes to the owner.
      return proof as OutputProof;
    },
    async revise(
      { reportId, attachmentIds = [], sources, dependencies }: RevisionRequest,
      { signal }: WriteOptions = {}
    ): Promise<Revision> {
      if (readOnly) fail('Read-only artifact store');
      await checkMarker();
      if (!Array.isArray(sources)) fail('Missing sources');
      const body = protection
        ? {
            schemaVersion: 'protected-artifact-revision@2',
            protection,
            reportId,
            attachmentIds: structuredClone(attachmentIds),
            sources: sources.map(validateProtectedSourcePayload),
            dependencies: [...dependencies!].sort((a, b) => a.resultRef.localeCompare(b.resultRef))
          }
        : {
            schemaVersion: 'open-etf-artifact-revision@1',
            reportId,
            attachmentIds: structuredClone(attachmentIds),
            sources: sources.map(sourceSnapshot)
          };
      await validateRevision(body);
      const revisionId = 'revision:sha256:' + sha256(JSON.stringify(body));
      const record = { ...body, revisionId };
      await identicalPublish(
        revisions,
        revisionId.slice('revision:sha256:'.length) + '.json',
        bytesOf(record),
        signal
      );
      return structuredClone(record as Revision);
    },
    readRevision,
    async listRevisions() {
      const names = (await readdir(await safeDirectory(revisions))).sort();
      const result = [];
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const r = await readRevision('revision:sha256:' + name.slice(0, -5));
        result.push({
          revisionId: r.revisionId,
          reportId: r.reportId,
          attachmentIds: r.attachmentIds
        });
        if (result.length > 1000) fail('Revision listing limit');
      }
      return result;
    }
  };
}
// Only typed known identities leave an Artifact failure; never arbitrary filesystem paths or text.
export function projectArtifactEffects(value: unknown) {
  if (!Array.isArray(value) || value.length > 20) return undefined;
  const projected = [];
  for (const effect of value) {
    if (!object(effect)) return undefined;
    if (effect.kind === 'artifact' && artifactPattern.test(effect.artifactId as string))
      projected.push({ kind: 'artifact' as const, artifactId: effect.artifactId });
    else if (effect.kind === 'revision' && revisionPattern.test(effect.revisionId as string))
      projected.push({ kind: 'revision' as const, revisionId: effect.revisionId });
    else if (
      effect.kind === 'artifact-content' &&
      typeof effect.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(effect.sha256)
    )
      projected.push({ kind: 'artifact-content' as const, sha256: effect.sha256 });
    else return undefined;
  }
  return projected.length ? projected : undefined;
}

export type ArtifactStore = Awaited<ReturnType<typeof openArtifactStore>>;
