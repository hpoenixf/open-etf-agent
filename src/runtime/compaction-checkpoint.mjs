import { sha256 } from '../source.mjs';

// Checkpoint payloads are durable: keep the historical profile checks and error
// order together, independent of the state machine that drives new turns.
const failure = (code) => Object.assign(new Error(code), { code });
export function validateCompactionCheckpoint(state, definition) {
  if (state.working && state.working.hash !== sha256(JSON.stringify(state.working.messages)))
    throw failure('INVALID_WORKING_CHECKPOINT');
  if (state.summaryRequest !== undefined) {
    const summary = state.summaryRequest;
    if (
      ![
        'gateway-history-compaction@1',
        'gateway-history-compaction@2',
        'gateway-history-compaction@3'
      ].includes(definition.config?.workingInput?.compaction?.version) ||
      summary?.schemaVersion !== 'summary-request@1' ||
      Object.keys(summary).sort().join(',') !== 'hash,messages,schemaVersion' ||
      !Array.isArray(summary.messages) ||
      summary.hash !== sha256(JSON.stringify(summary.messages))
    )
      throw failure('INVALID_SUMMARY_CHECKPOINT');
  }
  if (
    state.purpose === 'compaction' &&
    [
      'gateway-history-compaction@1',
      'gateway-history-compaction@2',
      'gateway-history-compaction@3'
    ].includes(definition.config?.workingInput?.compaction?.version) &&
    !state.summaryRequest
  )
    throw failure('INVALID_SUMMARY_CHECKPOINT');
  if (state.compactionState !== undefined) {
    const c = state.compactionState,
      config = definition.config?.workingInput?.compaction;
    const v3 = config?.version === 'gateway-history-compaction@3';
    if (
      !['gateway-history-compaction@2', 'gateway-history-compaction@3'].includes(config?.version) ||
      !c ||
      Object.keys(c).sort().join(',') !==
        (v3 ? 'frontier,noGainHash,summaryAttempts' : 'frontier,summaryAttempts') ||
      (v3 && c.noGainHash !== null && !/^[a-f0-9]{64}$/.test(c.noGainHash)) ||
      !Number.isSafeInteger(c.summaryAttempts) ||
      c.summaryAttempts < 0 ||
      c.summaryAttempts > config.maxSummaryRounds
    )
      throw failure('INVALID_COMPACTION_STATE');
    const f = c.frontier;
    if (
      f !== null &&
      (!f ||
        Object.keys(f).sort().join(',') !== 'basisHash,messageCount,noteRef,schemaVersion' ||
        f.schemaVersion !== 'compaction-frontier@1' ||
        !/^note:sha256:[a-f0-9]{64}$/.test(f.noteRef) ||
        !Number.isSafeInteger(f.messageCount) ||
        f.messageCount < 1 ||
        f.messageCount > state.messages.length + 1 ||
        !/^[a-f0-9]{64}$/.test(f.basisHash))
    )
      throw failure('INVALID_COMPACTION_STATE');
  }
}
