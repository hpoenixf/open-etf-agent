import { open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from './storage-files.mjs';
import { startReader } from './reader.mjs';
import { sha256, validateSource } from './source.mjs';
async function manifest(directory) {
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
async function getBytes(url, max = 1048576) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('HTTP status');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('HTTP bytes bound');
    chunks.push(chunk);
  }
  return { response, bytes: Buffer.concat(chunks) };
}
export async function evaluateRuns({ cases }) {
  if (
    !Array.isArray(cases) ||
    cases.length > 4 ||
    new Set(cases.map((c) => c.caseId)).size !== cases.length ||
    cases.some((c) => !['T1', 'T2', 'T3', 'T4'].includes(c.caseId))
  )
    throw new Error('Invalid four-case inputs');
  const rows = [];
  for (const caseId of ['T1', 'T2', 'T3', 'T4']) {
    const selected = cases.find((c) => c.caseId === caseId);
    if (!selected || selected.status === 'not-run') {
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
    let reader;
    try {
      const expected = await manifest(selected.directory);
      if (
        expected.receipt?.sha256 !== selected.receipt.sha256 ||
        expected.receipt?.artifactId !== selected.receipt.artifactId ||
        expected.receipt?.revisionId !== selected.receipt.revisionId
      )
        throw new Error('Receipt mismatch');
      reader = await startReader({ directory: selected.directory });
      const report = await getBytes(reader.origin + '/artifacts/' + selected.receipt.artifactId);
      if (
        sha256(report.bytes) !== selected.receipt.sha256 ||
        report.bytes.length !== selected.receipt.bytes ||
        report.response.headers.get('content-type') !== selected.receipt.mediaType
      )
        throw new Error('Report mismatch');
      const revision = JSON.parse(
        (
          await getBytes(reader.origin + '/revisions/' + selected.receipt.revisionId, 5 * 1048576)
        ).bytes.toString('utf8')
      );
      if (
        revision.reportId !== selected.receipt.artifactId ||
        JSON.stringify(revision.attachmentIds) !== JSON.stringify(selected.receipt.attachmentIds) ||
        revision.sources.length !== expected.sources.length
      )
        throw new Error('Revision mismatch');
      const sourceKeys = [
        'sourceId',
        'documentId',
        'name',
        'version',
        'page',
        'text',
        'sha256',
        'mediaType'
      ];
      let windows = 0;
      for (let index = 0; index < expected.sources.length; index++) {
        const source = validateSource(expected.sources[index]);
        if (sourceKeys.some((key) => source[key] !== revision.sources[index][key]))
          throw new Error('Source identity mismatch');
        const actual = await getBytes(
          reader.origin + '/sources/' + selected.receipt.revisionId + '/' + index,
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
      if (
        !Array.isArray(expected.artifacts?.attachments) ||
        expected.artifacts.attachments.length !== revision.attachmentIds.length ||
        new Set(expected.artifacts.attachments.map((record) => record.artifactId)).size !==
          revision.attachmentIds.length
      )
        throw new Error('Attachment inventory mismatch');
      for (const record of expected.artifacts.attachments) {
        if (!revision.attachmentIds.includes(record.artifactId))
          throw new Error('Attachment mismatch');
        const metadata = JSON.parse(
          (await getBytes(reader.origin + '/metadata/' + record.artifactId, 4096)).bytes.toString(
            'utf8'
          )
        );
        if (
          ['artifactId', 'sha256', 'format', 'mediaType', 'bytes', 'contentPath'].some(
            (key) => metadata[key] !== record[key]
          )
        )
          throw new Error('Attachment identity mismatch');
        const actual = await getBytes(reader.origin + '/artifacts/' + record.artifactId);
        if (
          sha256(actual.bytes) !== record.sha256 ||
          actual.bytes.length !== record.bytes ||
          actual.response.headers.get('content-type') !== record.mediaType ||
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
        artifactId: selected.receipt.artifactId,
        revisionId: selected.receipt.revisionId,
        sha256: selected.receipt.sha256,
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
  return { denominator: 4, transport: 'actual-loopback-http', modelCalls: 0, cases: rows };
}
