// Compile-only tests, not executed or packaged.
import {
  assertSameRecoveredRun,
  createModelReservationAuthority,
  verifyRecoveredCorrectionHistory
} from '../../src/runtime/recovery-proof.mts';

const authority = createModelReservationAuthority();
declare const view: Parameters<typeof authority.mint>[0];
const receipt = authority.mint(view);
// @ts-expect-error A projected description is not a minted dispatch receipt.
const invalidReceipt: typeof receipt = authority.project(receipt)!;
void invalidReceipt;
// @ts-expect-error Only a durable model reservation can feed the typed mint.
authority.mint({ ...view, snapshot: { phase: 'ready', rounds: 1, working: { hash: 'digest' } } });
const noSummary = {
  ...view,
  snapshot: {
    phase: 'model-reserved',
    purpose: 'compaction',
    rounds: 1,
    working: { hash: 'digest' }
  }
} as const;
// @ts-expect-error Compaction reservations require a summary request, not the ordinary input hash.
authority.mint(noSummary);
declare const binding: Parameters<typeof assertSameRecoveredRun>[0];
// @ts-expect-error Recovery compares the authorized grant identity, not a numeric row ID.
assertSameRecoveredRun(binding, { ...binding, grantId: 7 }, JSON.stringify);
const unprovedAsync = { verifyGroupRejections: async () => true, correctionEligible: () => false };
// @ts-expect-error Recovery uses a synchronous recomputation of the known Host proof.
verifyRecoveredCorrectionHistory({ messages: [] }, unprovedAsync);
