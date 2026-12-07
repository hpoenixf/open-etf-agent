import { createHash } from 'node:crypto';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

// Both storage adapters must pass an already validated Session view.
export function readAdmissionReservation(runId, initial, value) {
  if (
    !value ||
    value.runId !== runId ||
    typeof value.rootId !== 'string' ||
    typeof value.owner !== 'string' ||
    !Number.isSafeInteger(value.fence) ||
    value.fence < 1
  )
    fail('ADMISSION_RESERVATION_REQUIRED');
  const round = value.snapshot?.rounds;
  const purpose = value.snapshot?.purpose;
  const input = purpose === 'compaction' ? value.snapshot.summaryRequest : value.snapshot?.working;
  if (purpose !== undefined && purpose !== 'compaction') fail('ADMISSION_RESERVATION_REQUIRED');
  if (
    purpose === 'compaction' &&
    (input?.schemaVersion !== 'summary-request@1' ||
      !Array.isArray(input.messages) ||
      input.hash !== createHash('sha256').update(JSON.stringify(input.messages)).digest('hex'))
  )
    fail('ADMISSION_RESERVATION_MISMATCH');
  if (
    initial &&
    (value.status !== 'active' ||
      value.rootStatus !== 'active' ||
      value.snapshot?.phase !== 'model-reserved' ||
      !Number.isSafeInteger(round) ||
      round < (purpose === 'compaction' ? 0 : 1) ||
      value.rootUsage?.model < 1)
  )
    fail('ADMISSION_RESERVATION_REQUIRED');
  return {
    rootId: value.rootId,
    runId,
    round,
    purpose,
    inputHash: input?.hash,
    owner: value.owner,
    fence: value.fence,
    leaseUntil: value.leaseUntil
  };
}
