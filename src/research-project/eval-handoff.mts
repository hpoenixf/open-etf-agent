// Publish an opt-in original to the local, pre-bound Fundlix Eval batch. Never grade or call a model.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publishImmutable, safeDirectory } from '../storage/files.mts';
import { readProjectJson } from './project-json.mts';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function reject(code: string): never {
  throw Object.assign(new Error(code), { code });
}
type Binding = {
  caseId: string;
  runId: string;
  promptSha256: string;
  rubricVersion: string;
  report: null;
};
type Handoff = { schema: string; sourceType: string; cases: Binding[] };
export async function handoffOriginal(
  batch: string,
  runId: string,
  question: string,
  output: unknown,
  redact: (s: string) => string
) {
  if (
    !output ||
    typeof output !== 'object' ||
    !('kind' in output) ||
    output.kind !== 'published-answer' ||
    !('status' in output) ||
    output.status !== 'completed' ||
    !('publicationStatus' in output) ||
    output.publicationStatus !== 'published' ||
    !('runId' in output) ||
    output.runId !== runId
  )
    return;
  const dir = await safeDirectory(batch),
    reports = await safeDirectory(join(dir, 'reports'));
  for (const d of [dir, reports]) {
    const attrs = await stat(d);
    if ((attrs.mode & 0o077) !== 0 || (process.getuid && attrs.uid !== process.getuid()))
      reject('CLI_EVAL_BATCH_NOT_PRIVATE');
  }
  const manifest = await readProjectJson<Handoff>(join(dir, 'manifest.json'), 65536);
  if (
    manifest.schema !== 'fundlix-cli-report-manifest@1' ||
    manifest.sourceType !== 'operator-capture' ||
    !Array.isArray(manifest.cases) ||
    manifest.cases.length > 200
  )
    reject('CLI_EVAL_BATCH_INVALID');
  const rows = manifest.cases.filter((r) => r?.runId === runId);
  if (rows.length !== 1) reject('CLI_EVAL_RUN_NOT_BOUND');
  const row = rows[0]!;
  if (
    !/^[a-z][a-z0-9-]{0,63}$/.test(row.caseId) ||
    row.report !== null ||
    row.rubricVersion !== '2' ||
    row.promptSha256 !== digest(question)
  )
    reject('CLI_EVAL_QUESTION_NOT_BOUND');
  const file = row.caseId + '.report.json',
    text = JSON.stringify(output) + '\n';
  if (Buffer.byteLength(text) > 2 * 1024 * 1024 || redact(text) !== text)
    reject('CLI_EVAL_REPORT_NOT_EXPORTABLE');
  try {
    await publishImmutable(reports, file, text);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
    if (!isDeepStrictEqual(await readProjectJson(join(reports, file)), JSON.parse(text)))
      reject('CLI_EVAL_ORIGINAL_CONFLICT');
  }
}
