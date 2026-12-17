import { caution } from '../pdf/visual-proof.mts';
import { webOriginalArtifactId } from './web-source.mts';
import { open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publishImmutable, safeDirectory } from '../storage/files.mts';
import { sha256 } from './source.mts';
import type {
  ArtifactStore,
  ArtifactEffect,
  ExportFailure,
  OutputProof,
  Dependency
} from './store.mts';
import type { SourceDescriptor, ResultReferenceBasis } from './result-contract.mts';
import type { StoredSource } from './result-store.mts';
import type { CalculationFact } from '../core/calculation.mts';

export type ReportReceipt = {
  operationId: string;
  fileId: string;
  path: 'report.md';
  sha256: string;
  bytes: number;
  mediaType: 'text/markdown; charset=utf-8';
  artifactId: string;
  revisionId: string;
  attachmentIds: readonly string[];
};
export type ReportBody = {
  text: string;
  selected: readonly StoredSource[];
  resultRefs: readonly SourceDescriptor[];
  calculations: readonly {
    ref: Extract<ResultReferenceBasis, { kind: 'calculation' }>;
    value: CalculationFact;
  }[];
  attachmentIds?: readonly unknown[];
};
type ReportRequest = ReportBody & {
  directory: string;
  store: ArtifactStore;
  methods: readonly Record<'id' | 'name' | 'version' | 'text' | 'sha256', string>[];
  callId: string;
  signal?: AbortSignal;
  protectedOutput?: { dependencies: readonly Dependency[]; register(proof: OutputProof): unknown };
};
export const REPORT_TEXT_MAX_BYTES = 256 * 1024;
const reportFileLimits = { 'report.md': 1048576, 'manifest.json': 5 * 1048576 } as const;
export function validateProtectedReportReceipt(input: unknown): ReportReceipt {
  const value = input as Record<string, unknown> | null;
  const keys = [
    'operationId',
    'fileId',
    'path',
    'sha256',
    'bytes',
    'mediaType',
    'artifactId',
    'revisionId',
    'attachmentIds'
  ];
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== keys.sort().join(',') ||
    typeof value.operationId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value.operationId) ||
    value.operationId.includes('://') ||
    typeof value.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sha256) ||
    value.fileId !== 'sha256:' + value.sha256 ||
    value.path !== 'report.md' ||
    typeof value.bytes !== 'number' ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 1 ||
    value.bytes > reportFileLimits['report.md'] ||
    value.mediaType !== 'text/markdown; charset=utf-8' ||
    typeof value.artifactId !== 'string' ||
    typeof value.revisionId !== 'string' ||
    !/^artifact:sha256:[a-f0-9]{64}$/.test(value.artifactId) ||
    !/^revision:sha256:[a-f0-9]{64}$/.test(value.revisionId) ||
    !Array.isArray(value.attachmentIds) ||
    value.attachmentIds.length > 16 ||
    new Set(value.attachmentIds).size !== value.attachmentIds.length ||
    value.attachmentIds.some(
      (id) =>
        typeof id !== 'string' ||
        !/^artifact:sha256:[a-f0-9]{64}$/.test(id) ||
        id === value.artifactId
    ) ||
    Object.keys(value.attachmentIds).length !== value.attachmentIds.length ||
    !Object.keys(value.attachmentIds).every((key, index) => key === String(index))
  )
    throw Object.assign(new Error('INVALID_PROTECTED_REPORT_RECEIPT'), {
      code: 'INVALID_PROTECTED_REPORT_RECEIPT'
    });
  return structuredClone(value as ReportReceipt);
}

// The caller supplies the checkpoint error contract, never a decision to accept.
type RejectMismatch = (message: string) => never;

async function readExportFile(
  directory: string,
  name: keyof typeof reportFileLimits,
  reject: (reason: 'unsafe' | 'oversized') => never
) {
  const limit = reportFileLimits[name];
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) reject('unsafe');
    const bytes = await file.readFile();
    if (bytes.length > limit) reject('oversized');
    return bytes;
  } finally {
    await file.close();
  }
}

// Prove the stored report and both immutable exports, not permission or registration.
export async function verifyRecoveredReport(
  directory: string,
  store: Pick<ArtifactStore, 'read' | 'readRevision'>,
  receipt: ReportReceipt,
  mismatch: RejectMismatch
) {
  const artifact = await store.read(receipt.artifactId);
  const revision = await store.readRevision(receipt.revisionId);
  if (
    receipt.path !== 'report.md' ||
    receipt.sha256 !== sha256(artifact.bytes) ||
    receipt.bytes !== artifact.bytes.length ||
    receipt.fileId !== 'sha256:' + receipt.sha256 ||
    receipt.mediaType !== artifact.mediaType ||
    revision.reportId !== receipt.artifactId ||
    JSON.stringify(revision.attachmentIds) !== JSON.stringify(receipt.attachmentIds)
  )
    mismatch('Recovered report receipt mismatch');

  function refuseFile(reason: 'unsafe' | 'oversized'): never {
    if (reason === 'unsafe') throw new Error('Unsafe recovered report');
    mismatch('Recovered report size limit');
  }
  const bytes = await readExportFile(directory, 'report.md', refuseFile);
  if (!bytes.equals(artifact.bytes)) mismatch('Recovered report bytes mismatch');
  const manifest = JSON.parse(
    (await readExportFile(directory, 'manifest.json', refuseFile)).toString()
  );
  if (JSON.stringify(manifest.receipt) !== JSON.stringify(receipt))
    mismatch('Recovered manifest receipt mismatch');
}

// A projection must reproduce the exact saved body. Its calculations are frozen at
// save time, not selected from the later (possibly larger) Result inventory.
export async function verifyReportProjection(
  {
    directory,
    receipt,
    originalBytes,
    readCalculation,
    ...body
  }: Required<Omit<ReportBody, 'calculations'>> & {
    directory: string;
    receipt: ReportReceipt;
    originalBytes: Buffer;
    readCalculation: (ref: string) => Promise<CalculationFact>;
  },
  mismatch: RejectMismatch
) {
  const raw = await readExportFile(directory, 'manifest.json', (reason) =>
    mismatch(
      reason === 'unsafe' ? 'Unsafe report projection manifest' : 'Report projection manifest size'
    )
  );
  const manifest = JSON.parse(raw.toString());
  if (
    !isDeepStrictEqual(manifest.receipt, receipt) ||
    !isDeepStrictEqual(manifest.sources, body.selected) ||
    !isDeepStrictEqual(manifest.resultRefs, body.resultRefs) ||
    !Array.isArray(manifest.calculations)
  )
    mismatch('Report projection basis mismatch');
  const calculations = manifest.calculations;
  for (const entry of calculations)
    if (!isDeepStrictEqual(await readCalculation(entry.ref.resultRef), entry.value))
      mismatch('Report projection calculation mismatch');
  if (!isDeepStrictEqual(body.attachmentIds, receipt.attachmentIds))
    mismatch('Report attachment identity mismatch');
  const bytes = Buffer.from(renderReportContent({ ...body, calculations }));
  if (
    !bytes.equals(originalBytes) ||
    bytes.length !== receipt.bytes ||
    sha256(bytes) !== receipt.sha256
  )
    mismatch('Report call text identity mismatch');
}

async function verifySavedFile(directory: string, name: string, expected: Buffer) {
  await safeDirectory(directory);
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== expected.length || stat.size > 5242880)
      throw Object.assign(new Error('PROTECTED_REPORT_FILE_MISMATCH'), {
        code: 'PROTECTED_REPORT_FILE_MISMATCH'
      });
    const bytes = Buffer.alloc(expected.length + 1);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at !== expected.length || !bytes.subarray(0, at).equals(expected))
      throw Object.assign(new Error('PROTECTED_REPORT_FILE_MISMATCH'), {
        code: 'PROTECTED_REPORT_FILE_MISMATCH'
      });
  } finally {
    await file.close();
  }
}
const literal = (v: string) => v.replace(/[\\*_~<>\[\]`]/g, '\\$&');
export function renderReportContent({
  text,
  selected,
  resultRefs,
  calculations,
  attachmentIds = []
}: ReportBody): string {
  const citations = selected
    .map(
      (s, i) =>
        `- [${i + 1}] ${s.sourceId}: ${s.name}, version ${s.version}, physical page ${s.page}; SHA-256 ${s.sha256}; ResultRef ${resultRefs[i].resultRef}${s.pdf ? `; original PDF SHA-256 ${s.pdf.originalSha256}; ${s.pdf.originalBytes} bytes; ${s.pdf.originalArtifactId}; parser ${s.pdf.parser}; selected physical page ${s.page}/${s.pdf.pageCount}; ${s.pdf.visual ? 'visual inference only, not verified native text or table; PNG SHA-256 ' + s.pdf.visual.imageSha256 : 'text-layer only, visual inspection not performed'}${s.pdf.cell ? `; table ${s.pdf.cell.table} ${literal(s.pdf.cell.caption)}; row ${s.pdf.cell.row} ${literal(s.pdf.cell.rowLabel)}; column ${s.pdf.cell.column} ${literal(s.pdf.cell.header)}; value ${literal(s.text)}; unit ${literal(s.pdf.cell.unit)}; parser text origin (${s.pdf.cell.at.join(', ')})` : ''}` : ''}${s.web ? `; Web acquisition ${s.web.acquisitionId}; requested ${s.web.requestedUrl}; final ${s.web.finalUrl}; retrieved ${s.web.retrievedAt}; original ${s.web.originalMediaType} SHA-256 ${s.web.originalSha256}; ${s.web.originalBytes} bytes; ${webOriginalArtifactId(s.web)}; extraction ${s.web.extraction.profile}; ${s.web.extraction.coverage}; visual inspection not performed` : ''}`
    )
    .join('\n');
  const numeric = calculations
    .map((c, i) => {
      const b = c.value.binding;
      const provenance = b
        ? `; source ${b.sourceRef}; SHA-256 ${b.contentHash}; selected rows ${b.coverage.rowIndices.join(',')} (${b.coverage.returned}/${b.coverage.total} stored rows); baseline ${b.baseline.rowId} at ${b.baseline.rowIndex}, current ${b.current.rowId} at ${b.current.rowIndex}; window complete ${b.coverage.complete}; stored table complete ${b.coverage.storedTableComplete}; currency ${b.currency}; dataAsOf ${b.dataAsOf}; synthetic same-snapshot comparison, not upstream completeness or semantic review`
        : '';
      return `- [C${i + 1}] ${c.value.calculation}: inputs ${JSON.stringify(c.value.inputs)}; difference ${c.value.difference} ${c.value.unit}; current/baseline ${c.value.ratio}; increase/baseline ${c.value.increaseRatio}; ${c.ref.resultRef}${provenance}`;
    })
    .join('\n');
  const links = attachmentIds.length
    ? '\n\n## Registered attachments\n\n' + attachmentIds.map((id) => '- ' + id).join('\n')
    : '';
  const content =
    (selected.some((s) => s.pdf?.visual) ? '> ' + caution + '\n\n' : '') +
    text +
    '\n\n## Acquired sources\n\n' +
    citations +
    (numeric ? '\n\n## Actual numeric derivations\n\n' + numeric : '') +
    links +
    '\n';
  return content;
}
export async function saveReport({
  directory,
  store,
  text,
  selected,
  resultRefs,
  calculations,
  methods,
  attachmentIds = [],
  callId,
  signal,
  protectedOutput
}: ReportRequest): Promise<ReportReceipt> {
  if (
    store.protection &&
    (typeof protectedOutput?.register !== 'function' ||
      !Array.isArray(protectedOutput.dependencies))
  )
    throw Object.assign(new Error('PROTECTED_REPORT_OWNER_REQUIRED'), {
      code: 'PROTECTED_REPORT_OWNER_REQUIRED'
    });
  const content = renderReportContent({ text, selected, resultRefs, calculations, attachmentIds });
  const bytes = Buffer.from(content);
  const partialPaths: string[] = [];
  const artifactEffects: ArtifactEffect[] = [];
  try {
    const artifact = await store.put({ format: 'markdown', content }, { signal });
    artifactEffects.push({ kind: 'artifact', artifactId: artifact.artifactId });
    const revision = await store.revise(
      {
        reportId: artifact.artifactId,
        attachmentIds,
        sources: selected,
        ...(store.protection ? { dependencies: protectedOutput!.dependencies } : {})
      },
      { signal }
    );
    artifactEffects.push({ kind: 'revision', revisionId: revision.revisionId });
    const receipt: ReportReceipt = {
      operationId: callId,
      fileId: 'sha256:' + sha256(bytes),
      path: 'report.md',
      sha256: sha256(bytes),
      bytes: bytes.length,
      mediaType: artifact.mediaType,
      artifactId: artifact.artifactId,
      revisionId: revision.revisionId,
      // revise has reopened and verified all attachment IDs against immutable records.
      attachmentIds: [...attachmentIds] as string[]
    };
    const attachmentRecords = [];
    for (const id of attachmentIds) {
      const { bytes, ...metadata } = await store.read(id);
      attachmentRecords.push({ ...metadata, bytes: bytes.length });
    }
    const manifest = {
      artifacts: { report: artifact, attachments: attachmentRecords },
      schemaVersion: store.protection ? 'open-etf-protected-report@1' : 'open-etf-report@1',
      ...(store.protection ? { protection: store.protection } : {}),
      synthetic: selected.every((source) => !source.web && (!source.pdf || source.pdf.synthetic)),
      semanticStatus: 'unreviewed',
      receipt,
      sources: selected,
      resultRefs,
      calculations,
      methods
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    await publishImmutable(directory, 'report.md', bytes, signal);
    partialPaths.push('report.md');
    await publishImmutable(directory, 'manifest.json', manifestBytes, signal);
    partialPaths.push('manifest.json');
    if (store.protection) {
      const proof = await store.protectedOutputProof(receipt);
      await verifySavedFile(directory, 'report.md', bytes);
      await verifySavedFile(directory, 'manifest.json', manifestBytes);
      signal?.throwIfAborted();
      await protectedOutput!.register(proof);
    }
    return receipt;
  } catch (cause) {
    const error = cause as ExportFailure;
    error.partialPaths = partialPaths;
    error.artifactEffects = [...artifactEffects, ...(error.artifactEffects || [])];
    throw error;
  }
}
