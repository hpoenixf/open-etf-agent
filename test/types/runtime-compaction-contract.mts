// Compile-only contract regression: this test is not shipped or executed.
import { compactWorkingView } from '../../src/runtime/compaction.mts';
import type {
  CompactionFrontier,
  CompactionOptions,
  CompactionOutcome
} from '../../src/runtime/compaction.mts';

declare const ordinary: Extract<CompactionOptions, { pressure?: undefined }>;
declare const receipt: CompactionFrontier;
declare const outcome: CompactionOutcome;

const accepted: Promise<CompactionOutcome> = compactWorkingView(ordinary);
void accepted;

// @ts-expect-error Encoded pressure can't be used without its encoded budget.
void compactWorkingView({ ...ordinary, pressure: { beforeBytes: 1024, scope: ['suite'] } });
// @ts-expect-error Mandatory original dependencies can't be omitted by a typed caller.
void compactWorkingView({ ...ordinary, lookupSource: undefined });
// @ts-expect-error A restored frontier preserves its immutable basis identity.
receipt.basisHash = 'rewritten';
const appliedWithoutReceipt = {
  messages: outcome.messages,
  observation: { status: 'applied', beforeBytes: 200, afterBytes: 100 },
  noteRef: null,
  frontier: null
} as const;
// @ts-expect-error A published summary must acknowledge a note and identify its frontier.
const missingReceipt: CompactionOutcome = appliedWithoutReceipt;
void missingReceipt;
