import { readFile, rm } from 'node:fs/promises';
import { writePaidRunDiagnostic } from '../../scripts/acceptance/paid-run-diagnostics.mjs';

export function observed(
  stage,
  code,
  started,
  ended = performance.now(),
  usageReceiptComplete = false
) {
  return { stage, code, durationMs: Math.round(ended - started), usageReceiptComplete };
}

export async function acceptanceDiagnostic(t, projectDir, workflow, sample, observations) {
  const retained = process.env.OPEN_ETF_ACCEPTANCE_DIAGNOSTICS_DIR;
  const directory = retained || projectDir + '-acceptance';
  if (!retained) t.after(() => rm(directory, { recursive: true, force: true }));
  const path = await writePaidRunDiagnostic({ directory, workflow, sample, observations });
  return JSON.parse(await readFile(path, 'utf8'));
}
