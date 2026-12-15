import type { Call, CorrectionAuthority, Host, Message, State } from './contracts.mts';
import { canonical } from './checkpoint.mts';
import { verifyRecoveredCorrectionHistory } from './recovery-proof.mts';

type History = Pick<
  State,
  'messages' | 'corrections' | 'failureCode' | 'result' | 'proposal' | 'cursor' | 'working'
>;
// Recovery can inspect original proofs, never dispatch, reserve, reconcile or write.
type ProofReader = Pick<
  Host,
  | 'verifyResult'
  | 'verifyGroupRejections'
  | 'verifyGroupRejectionsAsync'
  | 'correctionEligible'
  | 'nativeSerialChildProofs'
  | 'verifyWorkingInput'
>;

function invalidHistory(): never {
  const code = 'INVALID_RUNTIME_CHECKPOINT';
  throw Object.assign(new Error(code), { code });
}

// Check the live journal on every Host request. Neither an unconsumed result nor a
// matching id by itself establishes that this Run consumed the original value.
export function hasConsumedDerived(
  messages: readonly Message[],
  record: { call: Call; value: unknown }
): boolean {
  const groups = messages.filter(
    (m) => m.role === 'assistant' && m.calls?.some((c) => c.id === record.call.id)
  );
  const pairs = messages.filter((m) => m.role === 'tool' && m.callId === record.call.id);
  return (
    groups.length === 1 &&
    pairs.length === 1 &&
    canonical(groups[0].calls!.find((c) => c.id === record.call.id)) === canonical(record.call) &&
    pairs[0].result!.status === 'succeeded' &&
    canonical(pairs[0].result!.value) === canonical(record.value)
  );
}

async function verifyNativeCorrectionHistory(state: History, host: ProofReader) {
  // Preserve identity, not just equal JSON: these facts belong to this
  // checkpoint's exact observed groups, not another Run or a later replay.
  const verified = new Set<Parameters<CorrectionAuthority['verifyGroupRejections']>[0]>();
  const corrected = new Set<Parameters<CorrectionAuthority['correctionEligible']>[1]>();
  for (let i = 1; i < state.messages.length; i++) {
    const group = state.messages[i];
    if (group.role !== 'assistant') continue;
    const calls = group.calls;
    if (!calls) invalidHistory();
    const paired = calls.map((_call, j) => state.messages[i + 1 + j]?.result);
    if (paired.some((r) => r?.validation?.schemaVersion === 'specialist-group-refusal@1')) {
      if ((await host.verifyGroupRejectionsAsync?.(calls, paired)) === true) verified.add(calls);
    } else if (
      host.nativeSerialChildProofs &&
      calls.length === 1 &&
      paired[0]?.validation?.schemaVersion === 'child-execution-input-validation@1' &&
      (await host.correctionEligible(calls[0], paired[0])) === true
    )
      corrected.add(paired[0]);
  }
  verifyRecoveredCorrectionHistory(state, {
    verifyGroupRejections: (calls) => verified.has(calls),
    correctionEligible: (call, result) =>
      host.nativeSerialChildProofs &&
      result?.validation?.schemaVersion === 'child-execution-input-validation@1'
        ? corrected.has(result)
        : host.correctionEligible(call, result) === true
  });
}

// Pairing and the Run binding have already been checked by the Runtime checkpoint
// validator. Recoveries must also prove the content with the original Host.
export async function admitRecoveredHistory(
  state: History,
  host: ProofReader | null,
  mode: 'fresh' | 'resume' | 'terminal'
): Promise<void> {
  if (!host && mode !== 'terminal') invalidHistory();
  if (mode !== 'fresh') {
    const calls = new Map<string, Call>();
    for (const message of state.messages) {
      if (message.role === 'assistant') {
        for (const call of message.calls ?? []) calls.set(call.id, call);
      } else if (message.role === 'tool') {
        const call = calls.get(message.callId);
        if (!host || !call) invalidHistory();
        await host.verifyResult(call, message.result);
      }
    }
    // On resume the result-consumption path rechecks and consumes the pending
    // result. A terminal read cannot enter that path, so it checks it here.
    if (mode === 'terminal' && state.result) {
      const call = state.proposal?.calls?.[state.cursor];
      if (call) {
        if (!host) invalidHistory();
        await host.verifyResult(call, state.result);
      }
    }
  }
  if (!host) return; // A stopped Run may have no Host or tool history.
  if (host.verifyGroupRejectionsAsync) await verifyNativeCorrectionHistory(state, host);
  else
    verifyRecoveredCorrectionHistory(state, {
      verifyGroupRejections: (calls, results) => host.verifyGroupRejections(calls, results),
      correctionEligible: (call, result) => host.correctionEligible(call, result) === true
    });
  if (mode !== 'terminal' && state.working)
    await host.verifyWorkingInput(state.working, state.messages);
}
