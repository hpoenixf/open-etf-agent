// Acceptance-only: no Gateway, scheduler, provider, product state or history.
import { join } from 'node:path';
import { ensureSafeDirectory, publishImmutable } from '../../src/storage/files.mts';

const stages = Object.freeze({
  authorization: ['authorized', 'refused'],
  reservation: ['held', 'refused'],
  'physical-dispatch': ['attempted', 'refused-before-dispatch'],
  'provider-receipt': [
    'response-received',
    'provider-rejected',
    'usage-incomplete',
    'outcome-unknown'
  ],
  'cold-read': ['verified', 'unchanged-after-failure', 'unavailable']
});
const fields = 'code,durationMs,stage,usageReceiptComplete';
const invalid = () => new Error('PAID_ACCEPTANCE_DIAGNOSTIC_INVALID');

/**
 * A bounded report for one synthetic sample/attempt. Supply observations from
 * the current acceptance, not events, raw errors, or records from the product.
 */
export async function writePaidRunDiagnostic({ directory, workflow, sample, observations }) {
  if (
    !['pdf', 'daily-watch'].includes(workflow) ||
    !Number.isSafeInteger(sample) ||
    sample < 1 ||
    sample > 999 ||
    !Array.isArray(observations) ||
    observations.length < 1 ||
    observations.length > 5
  )
    throw invalid();
  const sampleId = workflow + '-' + String(sample).padStart(3, '0');
  const order = Object.keys(stages);
  const seen = new Map();
  let previous = -1;
  const rows = observations.map((row) => {
    if (!row || Object.keys(row).sort().join(',') !== fields) throw invalid();
    const { stage, durationMs, code, usageReceiptComplete } = row;
    const at = order.indexOf(stage);
    if (
      at <= previous ||
      (previous === -1 && at !== 0) ||
      !stages[stage].includes(code) ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 0 ||
      durationMs > 86_400_000 ||
      typeof usageReceiptComplete !== 'boolean' ||
      (usageReceiptComplete && (stage !== 'provider-receipt' || code !== 'response-received')) ||
      (stage === 'reservation' && seen.get('authorization') !== 'authorized') ||
      (stage === 'physical-dispatch' &&
        code === 'attempted' &&
        seen.get('reservation') !== 'held') ||
      (stage === 'provider-receipt' && seen.get('physical-dispatch') !== 'attempted') ||
      (stage === 'cold-read' &&
        code === 'verified' &&
        seen.get('provider-receipt') !== 'response-received')
    )
      throw invalid();
    previous = at;
    seen.set(stage, code);
    // Never spread a caller-provided object into the artifact.
    return { sampleId, stage, durationMs, code, usageReceiptComplete };
  });
  const root = await ensureSafeDirectory(directory);
  const filename = sampleId + '.safe.json';
  await publishImmutable(root, filename, JSON.stringify(rows, null, 2) + '\n');
  return join(root, filename);
}
