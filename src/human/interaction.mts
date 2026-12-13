import type { ResponseCall, ResponseReceipt, ResultBasis, ResultView } from './response.mts';

type InteractionConfig = { schemaVersion: typeof INTERACTION_PROFILE; maxQuestions: number };
type InteractionFact = ResultBasis & {
  call: ResponseCall;
  adoption: { adoptedAt: number; checkpointHash: string } | null;
};
type InteractionRun = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  definition: unknown;
  snapshot: unknown;
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

import {
  responseFields,
  responseId,
  responseText,
  responseHash,
  responseCanonical,
  validateResponseCall,
  responseResult,
  responseState,
  responseInteger,
  resultKind
} from './response.mts';
export const INTERACTION_PROFILE = 'human-interaction@1';
export const INTERACTION_BINDING = Object.freeze({ id: 'ordinary-response', version: '3' });
export function hasInteractionBinding(bindings: unknown) {
  return (
    record(bindings) &&
    Array.isArray(bindings.adapters) &&
    bindings.adapters.some(
      (x: unknown) => responseCanonical(x) === responseCanonical(INTERACTION_BINDING)
    )
  );
}
function fail(): never {
  throw Object.assign(new Error('INVALID_HUMAN_INTERACTION'), {
    code: 'INVALID_HUMAN_INTERACTION'
  });
}
export function validateInteractionConfig(config: unknown): InteractionConfig {
  responseFields(config, ['schemaVersion', 'maxQuestions']);
  if (
    config.schemaVersion !== INTERACTION_PROFILE ||
    !responseInteger(config.maxQuestions) ||
    config.maxQuestions < 1 ||
    config.maxQuestions > 8
  )
    fail();
  return config as InteractionConfig;
}
export function validateInteractionDefinition(definition: unknown) {
  if (
    !record(definition) ||
    !record(definition.config) ||
    !hasInteractionBinding(definition.bindings) ||
    definition.config.ordinaryResponse !== INTERACTION_PROFILE ||
    definition.config.taskId != null ||
    definition.config.documentProtection !== undefined
  )
    fail();
  validateInteractionConfig(definition.config.interaction);
}
export function interactionResult(fact: ResultBasis) {
  const result = responseResult(fact);
  return { ...result, value: { ...result.value, kind: INTERACTION_PROFILE } };
}
export function interactionAdoptionHash(fact: ResultBasis) {
  return responseHash(
    responseCanonical({
      phase: 'result-committed',
      proposal: { kind: 'calls', calls: [fact.call] },
      cursor: 0,
      result: interactionResult(fact),
      questionId: fact.questionId
    })
  );
}
export function validateInteractionCheckpoint(raw: unknown, maxQuestions = 8) {
  const state = responseState(raw);
  const groups = (state.messages ?? []).filter(
    (m) => m.role === 'assistant' && m.calls?.some((c) => c.name === 'ask_response')
  );
  if (groups.length > maxQuestions + 1) fail();
  for (const group of groups) {
    if (group.calls?.length !== 1) fail();
    validateResponseCall(group.calls[0]);
  }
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
export function validateInteractionFacts(facts: unknown, run: InteractionRun) {
  const { snapshot: raw, definition } = run;
  if (!record(definition) || !record(definition.config)) fail();
  const deadlineAt = definition.deadlineAt,
    max = validateInteractionConfig(definition.config.interaction).maxQuestions,
    s = responseState(raw);
  validateInteractionCheckpoint(s, max);
  if (
    run.parentRunId !== null ||
    run.runId !== run.rootId ||
    !Array.isArray(facts) ||
    facts.length > max
  )
    fail();
  const calls = (s.messages ?? [])
      .flatMap((m) => m.calls ?? [])
      .filter((c) => c.name === 'ask_response'),
    known = new Map<string, InteractionFact>(),
    ids = new Set<string>();
  let previousTime = 0;
  let previous: InteractionFact | undefined;
  for (const [i, rawFact] of (facts as unknown[]).entries()) {
    if (!responseInteger(deadlineAt)) fail();
    responseFields(rawFact, [
      'schemaVersion',
      'ordinal',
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
      rawFact.schemaVersion !== INTERACTION_PROFILE ||
      rawFact.ordinal !== i + 1 ||
      rawFact.runId !== run.runId ||
      rawFact.rootId !== run.rootId ||
      rawFact.deadlineAt !== deadlineAt ||
      !responseInteger(rawFact.createdAt) ||
      rawFact.createdAt < previousTime ||
      rawFact.createdAt >= deadlineAt
    )
      fail();
    const createdAt = rawFact.createdAt;
    previousTime = createdAt;
    if (previous?.adoption && createdAt < previous.adoption.adoptedAt) fail();
    const questionId = responseId(rawFact.questionId),
      call = validateResponseCall(rawFact.call),
      questionHash = responseHash(call.arguments.question);
    if (ids.has(questionId) || known.has(call.id) || rawFact.questionHash !== questionHash) fail();
    ids.add(questionId);
    const found = calls.filter((c) => c.id === call.id);
    if (
      found.length !== 1 ||
      responseCanonical(found[0]) !== responseCanonical(call) ||
      !s.usedIds?.includes(call.id) ||
      (s.toolsDispatched ?? 0) < facts.length
    )
      fail();
    let receipt: ResponseReceipt | null = null;
    if (rawFact.receipt !== null) {
      const r = rawFact.receipt;
      responseFields(r, ['responseId', 'text', 'responseHash', 'receivedAt']);
      const responseIdValue = responseId(r.responseId),
        text = responseText(r.text);
      const receiptHash = responseHash(text);
      if (
        r.responseHash !== receiptHash ||
        !responseInteger(r.receivedAt) ||
        r.receivedAt < createdAt ||
        r.receivedAt >= deadlineAt
      )
        fail();
      receipt = {
        responseId: responseIdValue,
        text,
        responseHash: receiptHash,
        receivedAt: r.receivedAt
      };
    }
    const f: InteractionFact = {
      runId: run.runId,
      rootId: run.rootId,
      questionId,
      questionHash,
      call,
      receipt,
      adoption: null
    };
    if (rawFact.adoption !== null) {
      const a = rawFact.adoption;
      responseFields(a, ['adoptedAt', 'checkpointHash']);
      if (
        !f.receipt ||
        !responseInteger(a.adoptedAt) ||
        a.adoptedAt < f.receipt.receivedAt ||
        a.adoptedAt >= deadlineAt
      )
        fail();
      const checkpointHash = interactionAdoptionHash(f);
      if (a.checkpointHash !== checkpointHash) fail();
      f.adoption = { adoptedAt: a.adoptedAt, checkpointHash };
    }
    if (i < facts.length - 1 && !f.adoption) fail();
    known.set(call.id, f);
    previous = f;
    const paired = (s.messages ?? []).filter((m) => m.role === 'tool' && m.callId === f.call.id),
      pending = s.result?.callId === f.call.id ? s.result : null;
    if (f.adoption) {
      const expected = interactionResult(f);
      if (
        paired.length > 1 ||
        (paired.length === 1 &&
          responseCanonical(paired[0]) !==
            responseCanonical({ role: 'tool', callId: f.call.id, result: expected }))
      )
        fail();
      if (
        !paired.length &&
        (!pending ||
          (s.phase !== 'result-committed' && s.phase !== 'terminal') ||
          responseCanonical(pending) !== responseCanonical(expected))
      )
        fail();
    } else {
      if (paired.length || pending) fail();
      if (
        s.phase !== 'terminal' &&
        (s.phase !== 'awaiting-response' ||
          s.cursor !== 0 ||
          s.proposal?.calls?.length !== 1 ||
          responseCanonical(s.proposal.calls[0]) !== responseCanonical(f.call))
      )
        fail();
    }
  }
  if (previous ? s.responseQuestion !== previous.questionId : s.responseQuestion !== undefined)
    fail();
  const unrecorded = calls.filter((c) => typeof c.id !== 'string' || !known.has(c.id));
  if (unrecorded.length > 1) fail();
  for (const c of unrecorded) {
    if (
      (s.phase !== 'proposal-sealed' && s.phase !== 'terminal') ||
      s.cursor !== 0 ||
      s.proposal?.calls?.length !== 1 ||
      responseCanonical(c) !== responseCanonical(s.proposal.calls[0]) ||
      s.usedIds?.includes(c.id) ||
      s.result !== null
    )
      fail();
  }
  const checkResult = (r: ResultView | null | undefined) => {
    const kind = resultKind(r);
    if (kind === INTERACTION_PROFILE) {
      const f = typeof r?.callId === 'string' ? known.get(r.callId) : undefined;
      if (!f?.adoption || responseCanonical(r) !== responseCanonical(interactionResult(f))) fail();
    } else if (kind === 'ordinary-response@1') fail();
  };
  for (const m of s.messages ?? []) checkResult(m.result);
  checkResult(s.result);
  if (s.working) {
    const expected = [...known.values()].filter((f) => f.adoption),
      projected =
        s.working.messages
          ?.flatMap((m) => m.calls ?? [])
          .filter((c) => c.name === 'ask_response') ?? [];
    if (
      projected.length !== expected.length ||
      projected.some((c, i) => responseCanonical(c) !== responseCanonical(expected[i].call))
    )
      fail();
    for (const f of expected) {
      const replies = (s.working.messages ?? []).filter(
        (m) => m.role === 'tool' && m.callId === f.call.id
      );
      if (
        replies.length !== 1 ||
        responseCanonical(replies[0]) !==
          responseCanonical({ role: 'tool', callId: f.call.id, result: interactionResult(f) })
      )
        fail();
    }
    for (const m of s.working.messages ?? []) checkResult(m.result);
  }
  return facts;
}
