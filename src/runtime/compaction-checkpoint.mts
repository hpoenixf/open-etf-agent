import { sha256 } from '../artifacts/source.mts';

// Checkpoint payloads are durable: keep the historical profile checks and error
// order together, independent of the state machine that drives new turns.
const failure = (code: string) => Object.assign(new Error(code), { code });
const summaryVersions = new Set<unknown>([
  'gateway-history-compaction@1',
  'gateway-history-compaction@2',
  'gateway-history-compaction@3'
]);

type Fields = Readonly<Record<string, unknown>>;
type CompactionCheckpoint = Readonly<{
  working?: Readonly<{ hash?: unknown; messages?: unknown }> | null;
  summaryRequest?: unknown;
  purpose?: unknown;
  compactionState?: unknown;
  messages: readonly unknown[];
}>;
type RuntimeDefinition = Readonly<{
  config?: Readonly<{
    workingInput?: Readonly<{
      compaction?: Readonly<{ version?: unknown; maxSummaryRounds?: number }>;
    }>;
  }>;
}>;

const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const hashPattern = /^[a-f0-9]{64}$/;
const noteRefPattern = /^note:sha256:[a-f0-9]{64}$/;
const hasHash = (value: unknown): boolean => hashPattern.test(value as string);
const hasNoteRef = (value: unknown): boolean => noteRefPattern.test(value as string);

// Check these legacy fields in their original order. No default version, floor,
// normalization or fabricated receipt is introduced during recovery.
export function validateCompactionCheckpoint(
  state: CompactionCheckpoint,
  definition: RuntimeDefinition
): void {
  if (state.working && state.working.hash !== sha256(JSON.stringify(state.working.messages)))
    throw failure('INVALID_WORKING_CHECKPOINT');
  if (state.summaryRequest !== undefined) {
    const summary = state.summaryRequest as Fields | null;
    if (
      !summaryVersions.has(definition.config?.workingInput?.compaction?.version) ||
      summary?.schemaVersion !== 'summary-request@1' ||
      Object.keys(summary).sort().join(',') !== 'hash,messages,schemaVersion' ||
      !Array.isArray(summary.messages) ||
      summary.hash !== sha256(JSON.stringify(summary.messages))
    )
      throw failure('INVALID_SUMMARY_CHECKPOINT');
  }
  if (
    state.purpose === 'compaction' &&
    summaryVersions.has(definition.config?.workingInput?.compaction?.version) &&
    !state.summaryRequest
  )
    throw failure('INVALID_SUMMARY_CHECKPOINT');
  if (state.compactionState !== undefined) {
    const c = state.compactionState as Fields | null;
    const config = definition.config?.workingInput?.compaction;
    const v3 = config?.version === 'gateway-history-compaction@3';
    if (
      (config?.version !== 'gateway-history-compaction@2' && !v3) ||
      !c ||
      Object.keys(c).sort().join(',') !==
        (v3 ? 'frontier,noGainHash,summaryAttempts' : 'frontier,summaryAttempts') ||
      (v3 && c.noGainHash !== null && !hasHash(c.noGainHash)) ||
      !safeInteger(c.summaryAttempts) ||
      c.summaryAttempts < 0 ||
      c.summaryAttempts > (config?.maxSummaryRounds as number)
    )
      throw failure('INVALID_COMPACTION_STATE');
    const f = c.frontier as Fields | null;
    if (
      f !== null &&
      (!f ||
        Object.keys(f).sort().join(',') !== 'basisHash,messageCount,noteRef,schemaVersion' ||
        f.schemaVersion !== 'compaction-frontier@1' ||
        !hasNoteRef(f.noteRef) ||
        !safeInteger(f.messageCount) ||
        f.messageCount < 1 ||
        f.messageCount > state.messages.length + 1 ||
        !hasHash(f.basisHash))
    )
      throw failure('INVALID_COMPACTION_STATE');
  }
}
