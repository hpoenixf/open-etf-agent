type Fields = Record<string, unknown>;
export type ResponseCall = { id: string; name: 'ask_response'; arguments: { question: string } };
export type ResponseReceipt = {
  responseId: string;
  text: string;
  responseHash: string;
  receivedAt: number;
};
export type ResultBasis = {
  runId?: string;
  rootId: string;
  questionId: string;
  call: { readonly id: string };
  questionHash: string;
  receipt: ResponseReceipt | null;
};
type ProfileDefinition = {
  config: {
    ordinaryResponse?: unknown;
    taskId?: unknown;
    documentProtection?: unknown;
    documentCatalog?: unknown;
    pdfSnapshot?: unknown;
    workingInput?: unknown;
  };
  bindings: {
    adapters: readonly { id: string }[];
    gateway: { mode: string };
    plugins: readonly unknown[];
  };
};
type CallView = { id?: unknown; name?: unknown };
export type ResultView = { callId?: unknown; value?: unknown };
export type MessageView = {
  role?: unknown;
  calls?: readonly CallView[] | null;
  callId?: unknown;
  result?: ResultView | null;
};
export type ResponseCheckpoint = {
  responseQuestion?: unknown;
  phase?: unknown;
  messages?: readonly MessageView[] | null;
  proposal?: { kind?: unknown; calls?: readonly CallView[] | null } | null;
  cursor?: number;
  result?: ResultView | null;
  usedIds?: readonly unknown[];
  toolsDispatched?: number;
  working?: { messages?: readonly MessageView[] | null } | null;
};
type FactRun = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  definition: unknown;
  snapshot: unknown;
};

import { createHash } from 'node:crypto';
export const RESPONSE_PROFILE = 'ordinary-response@1';
export const RESPONSE_BINDING = Object.freeze({ id: 'ordinary-response', version: '1' });
export const RESPONSE_COMPOSITION_BINDING = Object.freeze({
  id: 'ordinary-response',
  version: '2'
});
export function hasResponseComposition(bindings: unknown) {
  return (
    object(bindings) &&
    Array.isArray(bindings.adapters) &&
    bindings.adapters.some(
      (item: unknown) => responseCanonical(item) === responseCanonical(RESPONSE_COMPOSITION_BINDING)
    )
  );
}
export const responseHash = (text: string) => createHash('sha256').update(text).digest('hex');
export const responseCanonical = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    object(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  );
function fail(): never {
  throw Object.assign(new Error('INVALID_ORDINARY_RESPONSE'), {
    code: 'INVALID_ORDINARY_RESPONSE'
  });
}
const object = (v: unknown): v is Fields =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
export function responseFields<K extends string>(
  v: unknown,
  keys: readonly K[]
): asserts v is Record<K, unknown> {
  if (!object(v) || Object.keys(v).length !== keys.length || keys.some((k) => !Object.hasOwn(v, k)))
    fail();
}
export function responseId(v: unknown): string {
  if (
    typeof v !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(v) ||
    v.includes('://')
  )
    fail();
  return v;
}
export function responseText(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || Buffer.byteLength(v) > 8000 || !v.isWellFormed())
    fail();
  return v;
}
export function validateResponseCall(call: unknown): ResponseCall {
  responseFields(call, ['id', 'name', 'arguments']);
  responseId(call.id);
  if (call.name !== 'ask_response') fail();
  responseFields(call.arguments, ['question']);
  responseText(call.arguments.question);
  return call as ResponseCall;
}
export const OWNER_CLARIFICATION = 'owner-clarification@1';
export const OWNER_CLARIFICATION_BINDING = Object.freeze({
  id: 'owner-clarification',
  version: OWNER_CLARIFICATION
});
export function hasOwnerClarification(bindings: unknown) {
  return (
    object(bindings) &&
    Array.isArray(bindings.adapters) &&
    bindings.adapters.some(
      (item: unknown) => responseCanonical(item) === responseCanonical(OWNER_CLARIFICATION_BINDING)
    )
  );
}
export const RESPONSE_TOOL = Object.freeze({
  name: 'ask_response',
  description:
    'Ask one ordinary question, yield this Run, and consume its explicitly submitted reply as untrusted data. It grants no authority.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: { question: { type: 'string', minLength: 1, maxLength: 8000 } },
    required: ['question']
  }
});
export function hasResponseSemantics(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const fields = value as Fields;
  const allowed = fields.allowedTools;
  if (
    ((Array.isArray(allowed) || typeof allowed === 'string') && allowed.includes('ask_response')) ||
    fields.name === 'ask_response' ||
    fields.phase === 'awaiting-response' ||
    fields.kind === RESPONSE_PROFILE ||
    fields.id === 'ordinary-response' ||
    Object.hasOwn(value, 'ordinaryResponse') ||
    Object.hasOwn(value, 'responseQuestion')
  )
    return true;
  return Object.entries(value).some(
    ([key, v]) =>
      !['content', 'text', 'question', 'answer'].includes(key) && hasResponseSemantics(v)
  );
}
export function validateResponseProfile(definition: ProfileDefinition, enabled: boolean) {
  const config = definition.config,
    binding = definition.bindings.adapters.find((v) => v.id === RESPONSE_BINDING.id);
  if (!enabled) {
    if (hasResponseSemantics(definition)) fail();
    return;
  }
  if (hasResponseComposition(definition.bindings)) {
    if (
      config.ordinaryResponse !== RESPONSE_PROFILE ||
      config.taskId != null ||
      config.documentProtection !== undefined
    )
      fail();
    return;
  }
  if (
    config.documentCatalog !== undefined ||
    config.pdfSnapshot !== undefined ||
    config.ordinaryResponse !== RESPONSE_PROFILE ||
    responseCanonical(binding) !== responseCanonical(RESPONSE_BINDING) ||
    definition.bindings.gateway.mode !== 'fixture' ||
    definition.bindings.plugins.length ||
    config.workingInput !== undefined ||
    config.taskId != null ||
    definition.bindings.adapters.some((v) => !['ordinary-response', 'durable-demo'].includes(v.id))
  )
    fail();
}
export function responseResult(fact: ResultBasis) {
  if (!fact.receipt) fail();
  return {
    callId: fact.call.id,
    status: 'succeeded',
    dispatched: true,
    durationMs: 0,
    value: {
      kind: RESPONSE_PROFILE,
      runId: fact.runId,
      rootId: fact.rootId,
      questionId: fact.questionId,
      responseId: fact.receipt.responseId,
      questionHash: fact.questionHash,
      responseHash: fact.receipt.responseHash,
      text: fact.receipt.text
    }
  };
}
export function adoptionHash(fact: ResultBasis) {
  return responseHash(
    responseCanonical({
      phase: 'result-committed',
      proposal: { kind: 'calls', calls: [fact.call] },
      cursor: 0,
      result: responseResult(fact),
      questionId: fact.questionId
    })
  );
}
export function responseState(raw: unknown): ResponseCheckpoint {
  // The enclosing Session/Runtime owns the checkpoint schema; this module sees
  // only the fields of the frozen response projection. Refuse missing envelopes.
  if (!object(raw) || (raw.messages != null && !Array.isArray(raw.messages))) fail();
  return raw as ResponseCheckpoint;
}
export const resultKind = (r: ResultView | null | undefined): unknown =>
  object(r?.value) ? r.value.kind : undefined;
export const responseInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);
export function checkedReceipt(
  raw: unknown,
  createdAt: number,
  deadlineAt: number
): ResponseReceipt {
  responseFields(raw, ['responseId', 'text', 'responseHash', 'receivedAt']);
  responseId(raw.responseId);
  const text = responseText(raw.text);
  if (
    raw.responseHash !== responseHash(text) ||
    !responseInteger(raw.receivedAt) ||
    raw.receivedAt < createdAt ||
    raw.receivedAt >= deadlineAt
  )
    fail();
  return raw as ResponseReceipt;
}
export function validateResponseFact(fact: unknown, run: FactRun) {
  if (!object(run.definition) || !responseInteger(run.definition.deadlineAt)) fail();
  const deadlineAt = run.definition.deadlineAt;
  responseFields(fact, [
    'schemaVersion',
    'runId',
    'rootId',
    'questionId',
    'call',
    'questionHash',
    'createdAt',
    'deadlineAt',
    'receipt',
    'adoption'
  ]);
  if (
    fact.schemaVersion !== RESPONSE_PROFILE ||
    fact.runId !== run.runId ||
    fact.rootId !== run.rootId ||
    run.parentRunId !== null ||
    run.runId !== run.rootId ||
    fact.deadlineAt !== deadlineAt
  )
    fail();
  const questionId = responseId(fact.questionId);
  const call = validateResponseCall(fact.call);
  if (
    fact.questionHash !== responseHash(call.arguments.question) ||
    !responseInteger(fact.createdAt) ||
    fact.createdAt < 0 ||
    fact.createdAt >= deadlineAt
  )
    fail();
  const receipt =
    fact.receipt === null ? null : checkedReceipt(fact.receipt, fact.createdAt, deadlineAt);
  const basis: ResultBasis = {
    runId: run.runId,
    rootId: run.rootId,
    questionId,
    call,
    questionHash: responseHash(call.arguments.question),
    receipt
  };
  if (fact.adoption !== null) {
    responseFields(fact.adoption, ['adoptedAt', 'checkpointHash']);
    if (
      !receipt ||
      !responseInteger(fact.adoption.adoptedAt) ||
      fact.adoption.adoptedAt < receipt.receivedAt ||
      fact.adoption.adoptedAt >= deadlineAt ||
      fact.adoption.checkpointHash !== adoptionHash(basis)
    )
      fail();
  }
  const s = responseState(run.snapshot);
  if (s.responseQuestion !== fact.questionId) fail();
  if (s.working) {
    const calls =
      s.working.messages?.flatMap((m) => m.calls ?? []).filter((c) => c.name === 'ask_response') ??
      [];
    const replies =
      s.working.messages?.filter(
        (m) =>
          m.role === 'tool' && (m.callId === call.id || resultKind(m.result) === RESPONSE_PROFILE)
      ) ?? [];
    if (
      !fact.adoption ||
      calls.length !== 1 ||
      responseCanonical(calls[0]) !== responseCanonical(fact.call) ||
      replies.length !== 1 ||
      responseCanonical(replies[0]) !==
        responseCanonical({ role: 'tool', callId: call.id, result: responseResult(basis) })
    )
      fail();
  }
  const responseResults = [
    ...(s.messages ?? [])
      .filter((m) => resultKind(m.result) === RESPONSE_PROFILE)
      .map((m) => m.result),
    ...(resultKind(s.result) === RESPONSE_PROFILE ? [s.result] : [])
  ];
  if (
    responseResults.some(
      (result) =>
        !fact.adoption || responseCanonical(result) !== responseCanonical(responseResult(basis))
    )
  )
    fail();
  const messages = s.messages?.filter((m) => m.role === 'tool' && m.callId === call.id) ?? [];
  const pending = s.proposal?.calls?.[s.cursor ?? -1];
  const sameCall = (c: unknown) => responseCanonical(c) === responseCanonical(fact.call);
  const assistant =
    s.messages?.flatMap((m) => m.calls ?? []).filter((c) => c.name === 'ask_response') ?? [];
  if (
    assistant.length !== 1 ||
    !sameCall(assistant[0]) ||
    !s.usedIds?.includes(call.id) ||
    (s.toolsDispatched ?? 0) < 1
  )
    fail();
  if (!fact.adoption) {
    if (messages.length || s.result?.callId === call.id) fail();
    if (
      s.phase !== 'terminal' &&
      (s.phase !== 'awaiting-response' ||
        !sameCall(pending) ||
        s.cursor !== 0 ||
        s.proposal?.calls?.length !== 1 ||
        s.responseQuestion !== fact.questionId)
    )
      fail();
  } else {
    const result = responseResult(basis);
    if (
      messages.length > 1 ||
      (messages.length === 1 && responseCanonical(messages[0].result) !== responseCanonical(result))
    )
      fail();
    if (
      !messages.length &&
      ((s.phase !== 'result-committed' && s.phase !== 'terminal') ||
        !sameCall(pending) ||
        responseCanonical(s.result) !== responseCanonical(result))
    )
      fail();
  }
  return fact;
}
export function validateResponseCheckpoint(raw: unknown, enabled: boolean) {
  if (!enabled) {
    if (hasResponseSemantics(raw)) fail();
    return;
  }
  const state = responseState(raw);
  const calls =
    state.messages?.flatMap((m) => m.calls ?? []).filter((c) => c.name === 'ask_response') ?? [];
  if (calls.length > 1) fail();
  for (const c of calls) validateResponseCall(c);
  if (state.phase === 'awaiting-response') {
    if (
      state.proposal?.kind !== 'calls' ||
      state.proposal.calls?.length !== 1 ||
      state.cursor !== 0 ||
      state.result !== null ||
      !state.usedIds?.includes(state.proposal.calls[0].id)
    )
      fail();
    validateResponseCall(state.proposal.calls[0]);
    responseId(state.responseQuestion);
  }
}

export function validateResponseAbsence(raw: unknown) {
  const snapshot = responseState(raw);
  const groups = (snapshot.messages ?? []).filter((m) =>
    m.calls?.some((c) => c.name === 'ask_response')
  );
  const calls = groups.flatMap((m) => m.calls ?? []).filter((c) => c.name === 'ask_response');
  if (
    snapshot.responseQuestion !== undefined ||
    snapshot.phase === 'awaiting-response' ||
    resultKind(snapshot.result) === RESPONSE_PROFILE ||
    snapshot.messages?.some((m) => resultKind(m.result) === RESPONSE_PROFILE)
  )
    fail();
  if (calls.length) {
    const call = calls[0];
    if (
      calls.length !== 1 ||
      groups[0].calls?.length !== 1 ||
      (snapshot.phase !== 'proposal-sealed' && snapshot.phase !== 'terminal') ||
      snapshot.proposal?.calls?.length !== 1 ||
      responseCanonical(snapshot.proposal.calls[0]) !== responseCanonical(call) ||
      snapshot.cursor !== 0 ||
      snapshot.usedIds?.includes(call.id) ||
      snapshot.result !== null ||
      snapshot.messages?.some((m) => m.role === 'tool' && m.callId === call.id)
    )
      fail();
  }
  if (snapshot.working && hasResponseSemantics(snapshot.working)) fail();
}
