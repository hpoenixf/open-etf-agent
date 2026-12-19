import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function observe(input) {
  const { selectFundObservation } = await import('@fundlix/data').catch(() => {
    throw Error('Data unavailable. Reinstall @fundlix/cli with --include=optional.');
  });
  const file = input ?? new URL('../../fixtures/fund-observations.v1.json', import.meta.url);
  const { query, observations } = JSON.parse(await readFile(file, 'utf8'));
  const result = selectFundObservation(query, observations);
  if (result.status !== 'available') throw Error('Observation unavailable');
  const row = result.observation;
  const runId = randomUUID();
  const report = {
    schema: 'fundlix-cli-observation@1',
    runId,
    synthetic: !input || row.source.identityEvidence === 'synthetic',
    result,
    answer: [
      row.fund.code,
      row.observedOn,
      row.metric,
      row.value,
      row.currency,
      row.unit,
      row.basis
    ].join(' ')
  };
  await mkdir('runs', { recursive: true });
  const directory = join('runs', runId);
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, 'report.json'), JSON.stringify(report) + '\n', { flag: 'wx' });
  return report;
}

export async function report(runId) {
  if (!/^[a-f0-9-]{36}$/.test(runId)) throw Error('Invalid observation Run ID');
  const saved = JSON.parse(await readFile(join('runs', runId, 'report.json'), 'utf8'));
  if (
    saved.schema !== 'fundlix-cli-observation@1' ||
    saved.runId !== runId ||
    !saved.answer?.trim()
  )
    throw Error('Missing original answer');
  return saved;
}
