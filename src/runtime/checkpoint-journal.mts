import { validateProposal } from './proposal.mts';
import type { RuntimeToolCall } from './proposal.mts';

const terminalKeys = [
  'answer',
  'status',
  'code',
  'rounds',
  'toolsDispatched',
  'unknownEffects',
  'partialEffects',
  'hookErrors',
  'gatewayOutcome',
  'controlObservations'
] as const;

type TerminalKey = (typeof terminalKeys)[number];
type Journal = Readonly<Partial<Record<TerminalKey, unknown>>> & {
  readonly schemaVersion: 'runtime-checkpoint@1';
  readonly messages: readonly unknown[];
  readonly usedIds: readonly string[];
  readonly rounds: number;
  readonly toolsDispatched: number;
  readonly cursor: number;
  readonly partialEffects: readonly unknown[];
  readonly unknownEffects: readonly unknown[];
  readonly hookErrors: readonly unknown[];
  readonly phase?: unknown;
  readonly proposal?: unknown;
  readonly host?: unknown;
  readonly outcome?: unknown;
};
type Definition = {
  readonly question: unknown;
  readonly limits: { readonly maxRounds: number; readonly maxTools: number };
};
type Canonicalize = (value: unknown) => string | undefined;

function field(value: unknown, key: string): unknown {
  return (value as Readonly<Record<string, unknown>> | null | undefined)?.[key];
}

function array(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function fail(
  code: 'INVALID_RUNTIME_CHECKPOINT' | 'INVALID_PAIRED_CHECKPOINT' | 'INVALID_TERMINAL_OUTCOME'
): never {
  throw Object.assign(new Error(code), { code });
}

function validateEnvelope(input: unknown, definition: Definition): asserts input is Journal {
  const raw = input as Readonly<Record<string, unknown>> | null | undefined;
  if (
    raw?.schemaVersion !== 'runtime-checkpoint@1' ||
    !array(raw.messages) ||
    field(raw.messages[0], 'role') !== 'user' ||
    field(raw.messages[0], 'content') !== definition.question ||
    !array(raw.usedIds) ||
    new Set(raw.usedIds).size !== raw.usedIds.length ||
    raw.usedIds.some((id) => typeof id !== 'string') ||
    !count(raw.rounds) ||
    raw.rounds > definition.limits.maxRounds ||
    !count(raw.toolsDispatched) ||
    raw.toolsDispatched > definition.limits.maxTools ||
    !count(raw.cursor) ||
    !array(raw.partialEffects) ||
    !array(raw.unknownEffects) ||
    !array(raw.hookErrors)
  )
    fail('INVALID_RUNTIME_CHECKPOINT');
}

// Hand back the same original value. Runtime continues to own profile, tool
// host and phase validation, and controls their historical error order.
export function checkedRuntimeJournal(input: unknown, definition: Definition): Journal {
  validateEnvelope(input, definition);
  return input;
}

function validatePairing(state: Journal, canonical: Canonicalize) {
  const allCalls = new Set<string>();
  let lastGroup: { calls: readonly RuntimeToolCall[]; settled: number } | undefined;
  for (let i = 1; i < state.messages.length;) {
    const group = state.messages[i++];
    if (field(group, 'role') !== 'assistant') fail('INVALID_PAIRED_CHECKPOINT');
    const proposal = { kind: 'calls' as const, calls: field(group, 'calls') };
    validateProposal(proposal);
    const { calls } = proposal;
    for (const call of calls) {
      if (allCalls.has(call.id)) fail('INVALID_PAIRED_CHECKPOINT');
      allCalls.add(call.id);
    }
    let settled = 0;
    for (const call of calls) {
      const message = state.messages[i];
      if (field(message, 'role') !== 'tool') break;
      if (
        field(message, 'callId') !== call.id ||
        field(field(message, 'result'), 'callId') !== call.id ||
        !state.usedIds.includes(call.id)
      )
        fail('INVALID_PAIRED_CHECKPOINT');
      settled++;
      i++;
    }
    if (settled < calls.length && i !== state.messages.length) fail('INVALID_PAIRED_CHECKPOINT');
    lastGroup = { calls, settled };
  }
  if (state.usedIds.some((id) => !allCalls.has(id))) fail('INVALID_PAIRED_CHECKPOINT');

  const openCalls = field(state.proposal, 'kind') === 'calls';
  if (
    openCalls &&
    (!lastGroup ||
      canonical(lastGroup.calls) !== canonical(field(state.proposal, 'calls')) ||
      state.cursor !== lastGroup.settled)
  )
    fail('INVALID_PAIRED_CHECKPOINT');
  if (lastGroup && lastGroup.settled < lastGroup.calls.length && !openCalls)
    fail('INVALID_PAIRED_CHECKPOINT');
}

// The same original canonicalizer still compares every paired group and outcome
// field, including optional legacy facts. A published receipt is never invented.
export function validateRuntimeJournal(state: Journal, canonical: Canonicalize): void {
  validatePairing(state, canonical);
  if (state.phase !== 'terminal' || !state.outcome) return;
  for (const key of terminalKeys)
    if (canonical(field(state.outcome, key)) !== canonical(state[key]))
      fail('INVALID_TERMINAL_OUTCOME');

  const receipt =
    state.host === null && (state.status === 'failed' || state.status === 'cancelled')
      ? null
      : field(state.host, 'receipt');
  if (canonical(field(state.outcome, 'receipt')) !== canonical(receipt))
    fail('INVALID_TERMINAL_OUTCOME');
}
