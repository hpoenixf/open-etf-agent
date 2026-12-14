import { open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from '../storage/files.mts';
import { startReader } from '../reader/server.mts';
import { sha256, validateSource } from '../artifacts/source.mts';
const caseIds = ['T1', 'T2', 'T3', 'T4'] as const;
type CaseId = (typeof caseIds)[number];
type Row = { caseId: CaseId; semanticStatus: 'unreviewed' } & (
  | { status: 'not-run' }
  | { status: 'failed'; code: 'RUN_NOT_COMPLETED' | 'HTTP_ARTIFACT_CHECK_FAILED' }
  | {
      status: 'passed';
      reportBytesVerified: true;
      sourceWindowsVerified: number;
      attachmentsVerified: number;
      artifactId: string;
      revisionId: string;
      sha256: string;
    }
);
const list = (v: unknown): v is unknown[] => Array.isArray(v);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const field = (v: unknown, key: string) => (record(v) ? v[key] : undefined);
const caseIdOf = (v: unknown): v is CaseId => caseIds.some((id) => id === v);

async function manifest(directory: string): Promise<unknown> {
  await safeDirectory(directory);
  let file;
  try {
    file = await open(join(directory, 'manifest.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 5 * 1048576) throw new Error('Manifest bound');
    const buffer = Buffer.alloc(5 * 1048576 + 1);
    let at = 0;
    while (at < buffer.length) {
      const { bytesRead } = await file.read(buffer, at, buffer.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at > 5 * 1048576) throw new Error('Manifest bound');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, at)));
  } finally {
    await file?.close();
  }
}
async function getBytes(url: string, max = 1048576) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('HTTP status');
  }
  if (!response.body) throw new Error('HTTP body required');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let exhausted = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        exhausted = true;
        break;
      }
      size += chunk.value.length;
      if (size > max) throw new Error('HTTP bytes bound');
      chunks.push(chunk.value);
    }
  } finally {
    if (!exhausted) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return { response, bytes: Buffer.concat(chunks) };
}
export async function evaluateRuns({ cases }: { cases: unknown }) {
  if (
    !list(cases) ||
    cases.length > 4 ||
    new Set(cases.map((c) => field(c, 'caseId'))).size !== cases.length ||
    cases.some((c) => !caseIdOf(field(c, 'caseId')))
  )
    throw new Error('Invalid four-case inputs');
  const rows: Row[] = [];
  for (const caseId of caseIds) {
    const selected = cases.find((c) => field(c, 'caseId') === caseId);
    if (!record(selected) || selected.status === 'not-run') {
      rows.push({ caseId, status: 'not-run', semanticStatus: 'unreviewed' });
      continue;
    }
    if (selected.status !== 'completed' || !selected.receipt) {
      rows.push({
        caseId,
        status: 'failed',
        code: 'RUN_NOT_COMPLETED',
        semanticStatus: 'unreviewed'
      });
      continue;
    }
    let reader: Awaited<ReturnType<typeof startReader>> | undefined;
    try {
      const { directory, receipt } = selected;
      if (
        typeof directory !== 'string' ||
        !record(receipt) ||
        typeof receipt.artifactId !== 'string' ||
        typeof receipt.revisionId !== 'string' ||
        typeof receipt.sha256 !== 'string'
      )
        throw new Error('Receipt mismatch');
      const expected = await manifest(directory);
      if (!record(expected)) throw new Error('Receipt mismatch');
      if (
        field(expected.receipt, 'sha256') !== receipt.sha256 ||
        field(expected.receipt, 'artifactId') !== receipt.artifactId ||
        field(expected.receipt, 'revisionId') !== receipt.revisionId
      )
        throw new Error('Receipt mismatch');
      reader = await startReader({ directory });
      const report = await getBytes(reader.origin + '/artifacts/' + receipt.artifactId);
      if (
        sha256(report.bytes) !== receipt.sha256 ||
        report.bytes.length !== receipt.bytes ||
        report.response.headers.get('content-type') !== receipt.mediaType
      )
        throw new Error('Report mismatch');
      const revision: unknown = JSON.parse(
        (
          await getBytes(reader.origin + '/revisions/' + receipt.revisionId, 5 * 1048576)
        ).bytes.toString('utf8')
      );
      if (
        !record(revision) ||
        !list(revision.attachmentIds) ||
        !list(revision.sources) ||
        !list(expected.sources) ||
        revision.reportId !== receipt.artifactId ||
        JSON.stringify(revision.attachmentIds) !== JSON.stringify(receipt.attachmentIds) ||
        revision.sources.length !== expected.sources.length
      )
        throw new Error('Revision mismatch');
      const revisionSources = revision.sources;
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
      let windows = 0;
      for (let index = 0; index < expected.sources.length; index++) {
        const source = validateSource(expected.sources[index]);
        if (sourceKeys.some((key) => source[key] !== field(revisionSources[index], key)))
          throw new Error('Source identity mismatch');
        const actual = await getBytes(
          reader.origin + '/sources/' + receipt.revisionId + '/' + index,
          64000
        );
        if (
          sha256(actual.bytes) !== source.sha256 ||
          actual.bytes.toString('utf8') !== source.text ||
          actual.response.headers.get('content-type') !== source.mediaType
        )
          throw new Error('Source mismatch');
        windows++;
      }
      let attachments = 0;
      const inventory = field(expected.artifacts, 'attachments');
      if (
        !list(inventory) ||
        inventory.length !== revision.attachmentIds.length ||
        new Set(inventory.map((item) => field(item, 'artifactId'))).size !==
          revision.attachmentIds.length
      )
        throw new Error('Attachment inventory mismatch');
      for (const entry of inventory) {
        if (!record(entry) || typeof entry.artifactId !== 'string')
          throw new Error('Attachment mismatch');
        if (!revision.attachmentIds.includes(entry.artifactId))
          throw new Error('Attachment mismatch');
        const metadata: unknown = JSON.parse(
          (await getBytes(reader.origin + '/metadata/' + entry.artifactId, 4096)).bytes.toString(
            'utf8'
          )
        );
        if (
          ['artifactId', 'sha256', 'format', 'mediaType', 'bytes', 'contentPath'].some(
            (key) => field(metadata, key) !== entry[key]
          )
        )
          throw new Error('Attachment identity mismatch');
        const actual = await getBytes(reader.origin + '/artifacts/' + entry.artifactId);
        if (
          sha256(actual.bytes) !== entry.sha256 ||
          actual.bytes.length !== entry.bytes ||
          actual.response.headers.get('content-type') !== entry.mediaType ||
          !/^attachment;/.test(actual.response.headers.get('content-disposition') || '')
        )
          throw new Error('Attachment bytes mismatch');
        attachments++;
      }
      rows.push({
        caseId,
        status: 'passed',
        reportBytesVerified: true,
        sourceWindowsVerified: windows,
        attachmentsVerified: attachments,
        artifactId: receipt.artifactId,
        revisionId: receipt.revisionId,
        sha256: receipt.sha256,
        semanticStatus: 'unreviewed'
      });
    } catch {
      rows.push({
        caseId,
        status: 'failed',
        code: 'HTTP_ARTIFACT_CHECK_FAILED',
        semanticStatus: 'unreviewed'
      });
    } finally {
      await reader?.close();
    }
  }
  return {
    denominator: 4 as const,
    transport: 'actual-loopback-http' as const,
    modelCalls: 0 as const,
    cases: rows
  };
}
