import { join } from 'node:path';
import { sha256 } from '../artifacts/source.mts';
import { compareIssuerPages } from '../finance/issuer-evidence.mts';
import { ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { inspectResearchProject, readProjectJson, readResearchOutput } from './project.mts';
import type { TaskRef } from './contracts.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

async function original(task: TaskRef) {
  const { projectId } = await inspectResearchProject(task);
  const output = await readResearchOutput(task);
  if (!('revision' in output) || !output.report || output.status !== 'completed')
    fail('ETF_SAVED_REPORT_REQUIRED');
  const { report, revision, receipt } = output;
  if (
    report.sha256 !== receipt.sha256 ||
    report.artifactId !== receipt.artifactId ||
    report.sha256 !== sha256(report.text)
  )
    fail('ETF_ORIGINAL_REPORT_CHANGED');
  return {
    binding: {
      projectId,
      runId: task.runId,
      revisionId: receipt.revisionId,
      reportSha256: report.sha256
    },
    pages: revision.sources
  };
}

function comparisonFor(source: Awaited<ReturnType<typeof original>>, start: string, asOf: string) {
  return {
    schemaVersion: 'issuer-comparison-report@1',
    ...source.binding,
    ...compareIssuerPages(source.pages, start, asOf)
  };
}

async function readFrozen(
  folder: string,
  digest: string,
  source: Awaited<ReturnType<typeof original>>
) {
  if (!/^[0-9a-f]{64}$/.test(digest)) fail('ETF_INVALID_COMPARISON_DIGEST');
  const saved = await readProjectJson<ReturnType<typeof comparisonFor>>(
    join(folder, digest + '.json')
  );
  if (
    sha256(JSON.stringify(saved)) !== digest ||
    typeof saved?.comparison?.window?.start !== 'string' ||
    typeof saved.comparison.window.end !== 'string'
  )
    fail('ETF_COMPARISON_CHANGED');
  // Verify only against the frozen original; current files and model prose never
  // become evidence, even if a different file was copied into the project.
  const expected = comparisonFor(
    source,
    saved.comparison.window.start,
    saved.comparison.window.end
  );
  if (sha256(JSON.stringify(expected)) !== digest) fail('ETF_COMPARISON_CHANGED');
  return { digest, ...saved };
}

export async function issuerReport(
  task: TaskRef,
  selection: { start: string; asOf: string } | { digest: string }
) {
  const source = await original(task);
  const folder = join(task.projectDir, 'issuer-comparisons');
  if ('digest' in selection) return readFrozen(folder, selection.digest, source);
  const bytes = JSON.stringify(comparisonFor(source, selection.start, selection.asOf));
  const digest = sha256(bytes);
  await ensureSafeDirectory(folder);
  try {
    await publishImmutable(folder, digest + '.json', bytes + '\n');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
  }
  return readFrozen(folder, digest, source);
}
