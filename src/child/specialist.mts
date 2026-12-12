import type { RuntimeToolCall } from '../runtime/proposal.mts';
import type { Gateway } from '../runtime/contracts.mts';
import type { Call, Claim } from '../session/contracts.mts';
import type { HostSnapshot, ToolExtension, DispatchContext } from '../tools/host-contract.mts';
import type { ChildRun } from './execution-readback.mts';
import { childBindings } from './execution-readback.mts';

type ScopeInput = {
  question?: unknown;
  documents?: unknown;
  documentCatalog?: unknown;
  method?: unknown;
};
type Row = ChildRun & { snapshot: { outcome?: { unknownEffects?: unknown[] } } };
type Rows = {
  inspect(runId: string): Row;
  findChild(runId: string, task: string): Row | null;
  readChildParentContextAsync?: (parentRunId: string) => Promise<ParentRows>;
  readChildParentClaimAsync?: (token: Claim) => Promise<Row>;
};
type ParentRows = { parent: Row; children?: Row[] };
type ParentRead = { token: Claim | undefined; saved: Row; children?: Row[] };
type MaybePromise<T> = T | Promise<T>;
type GroupProof = {
  schemaVersion: 'specialist-group-refusal@1';
  runId: string;
  ownerBinding: ReturnType<typeof sourceCheckBinding>;
  groupHash: string;
  callIds: string[];
  ownerCallId: string;
};
// Legacy method parser validates and freezes this descriptor before it crosses the boundary.
type SourceMethod = Readonly<{
  schemaVersion: 'child-method@1' | 'child-method@2';
  id: string;
  version: string;
  text: string;
  contentSha256: string;
  allowedTools: readonly ('read_page' | 'read_result')[];
  limits: Readonly<{ maxRounds: number; maxTools: number; timeoutMs: number }>;
  input: Readonly<{
    maxQuestionBytes: number;
    maxDocuments: number;
    mode?: 'independent-evidence';
  }>;
  output: Readonly<{ maxSummaryBytes?: number }>;
}>;
type Selected = ReturnType<typeof scope>;
type PromptInput = {
  question: string;
  localQuestion: string;
  documents: string[];
  callId: string;
};
type HandoffInput = ScopeInput & {
  store: Rows;
  parentRunId: string;
  callId?: unknown;
  checkpointAccess?: string;
};
type FactoryInput = ScopeInput & {
  store: Rows;
  parentClaim: () => Claim | undefined;
  parentRunId?: string;
  outputRoot: string;
  gatewayFactory: () => Gateway;
  checkpointAccess?: string;
};
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

import {
  SOURCE_CHECK_METHOD,
  SOURCE_CHECK_LIMITS,
  sourceCheckQuestion,
  runSourceCheckingChild,
  normalizeChildMethod,
  childMethodQuestion,
  runMethodChild
} from '../child.mjs';
import { readChildSources } from '../child-results.mjs';
import { validateRuntimeCheckpoint } from '../runtime.mjs';
import { createToolHost } from '../tools.mjs';
import { sha256, normalizeDocumentCatalog, documentCatalogBinding } from '../source.mjs';
const TASK = 'source-check-v1';
const groupOwners = new WeakMap<
    object,
    (calls: readonly RuntimeToolCall[], historical: boolean) => MaybePromise<GroupProof | null>
  >(),
  nativeOwners = new WeakSet<object>();
export const isNativeSpecialistProofOwner = (binding: unknown) =>
  object(binding) && nativeOwners.has(binding);
export function specialistGroupRefusal(
  binding: unknown,
  calls: readonly RuntimeToolCall[],
  historical = false
) {
  return object(binding) ? (groupOwners.get(binding)?.(calls, historical) ?? null) : null;
}
const groupHistoryOwners = new WeakMap<
  object,
  (callId: string) => MaybePromise<readonly Call[] | null>
>();
export function specialistHistoricalGroup(binding: unknown, callId: string) {
  return object(binding) ? (groupHistoryOwners.get(binding)?.(callId) ?? null) : null;
}
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    object(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  );
function scope({ question, documents, documentCatalog, method }: ScopeInput) {
  const catalog =
      documentCatalog === undefined ? undefined : normalizeDocumentCatalog(documentCatalog),
    allowed = catalog?.documents.map((d: { id: string }) => d.id) ?? ['atlas-a', 'atlas-b'];
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    Buffer.byteLength(question) > 16000 ||
    !Array.isArray(documents) ||
    !documents.length ||
    documents.length > 2 ||
    new Set(documents).size !== documents.length ||
    !documents.every((d: unknown): d is string => typeof d === 'string' && allowed.includes(d))
  )
    fail('INVALID_SPECIALIST_SCOPE');
  const normalized: SourceMethod | undefined =
    method === undefined ? undefined : normalizeChildMethod(method);
  if (normalized && documents.length > normalized.input.maxDocuments)
    fail('INVALID_CHILD_METHOD_INPUT');
  return {
    question,
    documents: [...documents],
    ...(catalog ? { documentCatalog: catalog } : {}),
    ...(normalized ? { method: normalized } : {})
  };
}
function args(
  value: unknown,
  method: SourceMethod | undefined
): asserts value is { question: string } {
  if (
    !object(value) ||
    Object.keys(value).join(',') !== 'question' ||
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    Buffer.byteLength(value.question) > (method?.input.maxQuestionBytes ?? 2000)
  )
    fail('INVALID_SPECIALIST_QUESTION');
}
function profile(selected: Selected) {
  const method = selected.method;
  return method
    ? {
        task: 'method-' + sha256(canonical(method)).slice(0, 48),
        limits: method.limits,
        tools: method.allowedTools,
        prompt: (input: PromptInput) =>
          childMethodQuestion({ ...input, method, projection: undefined })
      }
    : {
        task: TASK,
        limits: SOURCE_CHECK_LIMITS,
        tools: ['read_page'],
        prompt: sourceCheckQuestion
      };
}
export function sourceCheckBinding(input: ScopeInput) {
  const selected = scope(input);
  if (selected.method)
    return Object.freeze({
      id: 'serial-child-method',
      version: '1',
      contentSha256: sha256(canonical(selected))
    });
  return Object.freeze({
    id: 'serial-source-check',
    version: input.documentCatalog ? '2' : '1',
    contentSha256: sha256(canonical({ method: SOURCE_CHECK_METHOD, ...selected }))
  });
}
function authority(parent: Row, selected: Selected) {
  validateRuntimeCheckpoint(parent.snapshot, parent.definition);
  const expected = sourceCheckBinding(selected);
  if (
    canonical(parent.definition.config.documentCatalog ?? null) !==
    canonical(selected.documentCatalog ? documentCatalogBinding(selected.documentCatalog) : null)
  )
    fail('SPECIALIST_BINDING_MISMATCH');
  if (
    parent.parentRunId !== null ||
    parent.rootId !== parent.runId ||
    parent.definition.question !== selected.question ||
    parent.definition.bindings.plugins.length ||
    !parent.definition.bindings.adapters.some((a) => canonical(a) === canonical(expected))
  )
    fail('SPECIALIST_BINDING_MISMATCH');
  return expected;
}
function originalCall(parent: Row, callId: string, method: SourceMethod | undefined) {
  const calls = parent.snapshot.messages
    .flatMap((m) => m.calls || [])
    .filter((c) => c.id === callId);
  if (calls.length !== 1 || calls[0].name !== 'source_check') fail('SPECIALIST_CALL_IDENTITY');
  args(calls[0].arguments, method);
  return calls[0];
}
function knownChild(store: Rows, saved: Row, task: string, children?: Row[]) {
  if (!children) return store.findChild(saved.runId, task);
  const matches = children.filter((child) => child.definition.config.taskId === task);
  if (matches.length > 1) fail('CORRUPT_CHILD_RELATION');
  return matches[0] ?? null;
}
function readNativeParent(store: Rows, parentRunId: string, access: string) {
  if (access !== 'postgres-async@1' || typeof store.readChildParentContextAsync !== 'function')
    fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  return store.readChildParentContextAsync(parentRunId);
}
export async function readSpecialistHandoff({
  store,
  parentRunId,
  question,
  documents,
  callId,
  documentCatalog,
  method,
  checkpointAccess
}: HandoffInput) {
  const selected = scope({ question, documents, documentCatalog, method });
  const context: ParentRows =
    checkpointAccess === undefined
      ? { parent: store.inspect(parentRunId) }
      : await readNativeParent(store, parentRunId, checkpointAccess);
  const { parent, children } = context;
  authority(parent, selected);
  const selectedProfile = profile(selected);
  const child = knownChild(store, parent, selectedProfile.task, children);
  if (!child) fail('SPECIALIST_NOT_FOUND');
  const binding = sourceCheckBinding(selected);
  if (
    child.parentRunId !== parent.runId ||
    child.rootId !== parent.rootId ||
    child.definition.config.taskId !== selectedProfile.task ||
    child.definition.grantId !== parent.definition.grantId ||
    canonical(child.definition.bindings) !== canonical(childBindings(parent.definition.bindings)) ||
    child.definition.deadlineAt > parent.definition.deadlineAt ||
    canonical(child.definition.config) !==
      canonical({
        requireReport: false,
        ...(selected.documentCatalog
          ? { documentCatalog: documentCatalogBinding(selected.documentCatalog) }
          : {}),
        allowedTools: selectedProfile.tools,
        allowedDocuments: selected.documents,
        taskId: selectedProfile.task
      }) ||
    canonical(child.definition.limits) !== canonical(selectedProfile.limits)
  )
    fail('SPECIALIST_IDENTITY_MISMATCH');
  // The original question canonically binds the delegation call, not whichever call asks now.
  const candidates = parent.snapshot.messages
    .flatMap((m) => m.calls || [])
    .filter((c) => c.name === 'source_check')
    .filter((c) => {
      try {
        args(c.arguments, selected.method);
        return (
          child.definition.question ===
          selectedProfile.prompt({ ...selected, localQuestion: c.arguments.question, callId: c.id })
        );
      } catch {
        return false;
      }
    });
  if (candidates.length !== 1 || (callId !== undefined && candidates[0].id !== callId))
    fail('SPECIALIST_CALL_IDENTITY');
  const original = candidates[0];
  originalCall(parent, original.id, selected.method);
  if (child.status === 'active' || child.snapshot.phase !== 'terminal')
    fail('SPECIALIST_UNSETTLED');
  validateRuntimeCheckpoint(child.snapshot, child.definition);
  const out = child.snapshot.outcome;
  if (
    !out ||
    out.runId !== child.runId ||
    out.rootId !== child.rootId ||
    out.directory !== child.directory ||
    out.taskId !== selectedProfile.task ||
    out.status !== child.status ||
    out.code !== child.snapshot.code ||
    !Array.isArray(out.unknownEffects) ||
    !Array.isArray(out.partialEffects) ||
    !['completed', 'failed'].includes(out.status)
  )
    fail('SPECIALIST_OUTCOME_UNAVAILABLE');
  // Legacy checkpoints have no explicit Gateway outcome. Preserve their original
  // conservative read contract; do not backfill a new settlement fact from error text.
  const unknownGateway =
    child.snapshot.gatewayOutcome === undefined
      ? Boolean(child.snapshot.working && out.code !== 'ROOT_BUDGET_EXHAUSTED')
      : child.snapshot.gatewayOutcome !== 'settled';
  if (
    out.unknownEffects.length ||
    out.code === 'MODEL_OUTCOME_UNKNOWN' ||
    out.code === 'TOOL_OUTCOME_UNKNOWN' ||
    (out.status !== 'completed' && unknownGateway)
  )
    fail('SPECIALIST_EFFECT_UNKNOWN');
  if (out.status === 'completed' && out.code !== null) fail('SPECIALIST_OUTCOME_MISMATCH');
  if (typeof out.answer !== 'string') fail('SPECIALIST_OUTCOME_MISMATCH');
  const persistedHost: unknown = child.snapshot.host;
  const host = await createToolHost({
    directory: child.directory,
    documentCatalog: selected.documentCatalog,
    allowedTools: selectedProfile.tools,
    allowedDocuments: selected.documents,
    // Preserve the persisted snapshot verbatim for the Host version and integrity checks.
    restore: persistedHost as HostSnapshot | undefined,
    readOnly: true
  });
  const owned = await host.getResultRefs();
  if (canonical(owned) !== canonical(out.resultRefs)) fail('SPECIALIST_SOURCE_IDENTITY');
  const originals = await readChildSources({
    directory: child.directory,
    refs: owned.map((x) => x.resultRef),
    allowedDocuments: selected.documents,
    readOnly: true
  });
  const sources = originals.map((s, i) => ({ ...s, resultRef: owned[i].resultRef }));
  return {
    sources,
    child: {
      schemaVersion: 'specialist-handoff@1',
      parentRunId: parent.runId,
      rootId: child.rootId,
      runId: child.runId,
      taskId: selectedProfile.task,
      callId: original.id,
      method: binding,
      ...(selected.method ? { methodDescriptor: selected.method } : {}),
      status: out.status,
      code: out.code,
      derived: true,
      summary: out.answer,
      limitations:
        out.status === 'completed'
          ? ['derived and semantically unreviewed']
          : ['child failed; only independently validated original sources may be used'],
      partialEffects: structuredClone(out.partialEffects),
      mode: child.definition.bindings.gateway.mode,
      semanticStatus: 'unreviewed'
    }
  };
}
export function createSpecialistChildBinding({
  store,
  parentClaim,
  parentRunId,
  outputRoot,
  gatewayFactory,
  question,
  documents,
  documentCatalog,
  method,
  checkpointAccess
}: FactoryInput) {
  const selected = scope({ question, documents, documentCatalog, method }),
    selectedProfile = profile(selected);
  const native = checkpointAccess === 'postgres-async@1';
  if (
    (checkpointAccess !== undefined && !native) ||
    (native &&
      (typeof store.readChildParentContextAsync !== 'function' ||
        typeof store.readChildParentClaimAsync !== 'function'))
  )
    fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  if (typeof parentClaim !== 'function' || typeof gatewayFactory !== 'function')
    fail('INVALID_SPECIALIST_ADAPTER');
  const using = <T extends ParentRead, R>(
    value: MaybePromise<T>,
    operation: (input: T) => R
  ): MaybePromise<R> => (value instanceof Promise ? value.then(operation) : operation(value));
  function parent() {
    const token = parentClaim();
    const id = token?.runId ?? parentRunId;
    if (!id) fail('SPECIALIST_PARENT_REQUIRED');
    const readable = ({ parent: saved, children }: ParentRows): ParentRead => {
      authority(saved, selected);
      return { token, saved, children };
    };
    return native
      ? readNativeParent(store, id, checkpointAccess).then(readable)
      : readable({ parent: store.inspect(id) });
  }
  function currentCall(value: unknown, callId?: string) {
    return using(parent(), ({ token, saved, children }) => {
      const p = saved.snapshot.proposal;
      if (
        !p ||
        p.kind !== 'calls' ||
        p.calls.length !== 1 ||
        saved.snapshot.cursor !== 0 ||
        p.calls[0].name !== 'source_check' ||
        (callId !== undefined && p.calls[0].id !== callId) ||
        canonical(p.calls[0].arguments) !== canonical(value)
      )
        fail('SPECIALIST_SINGLE_CALL_REQUIRED');
      return { token, saved, children, call: p.calls[0] };
    });
  }
  const binding = {
    name: 'source_check',
    description:
      (selected.method
        ? `One serial ${selected.method.id} Child (${selected.method.version}). Derived advice with original sources; no publication authority.`
        : 'One serial source-checking Child. Derived advice with original sources; no publication authority.') +
      ' Call source_check as the only tool call in this assistant response. Do not batch it with read_page or any other tool; make other calls in separate responses before or after the Child finishes.',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          minLength: 1,
          maxLength: selected.method?.input.maxQuestionBytes ?? 2000
        }
      },
      required: ['question'],
      additionalProperties: false
    },
    sourceResults: true,
    recoveryVersion: 'specialist-handoff@1',
    validate(value: unknown) {
      args(value, selected.method);
      return using(currentCall(value), ({ saved, children }) => {
        if (knownChild(store, saved, selectedProfile.task, children))
          fail('SPECIALIST_ALREADY_DELEGATED');
      });
    },
    async execute(value: unknown, { callId, signal }: DispatchContext) {
      args(value, selected.method);
      const { token, saved, children } = await currentCall(value, callId);
      signal?.throwIfAborted();
      if (!token || token.owner !== saved.owner || token.fence !== saved.fence)
        fail('STALE_SPECIALIST_PARENT');
      if (native) {
        if (typeof store.readChildParentClaimAsync !== 'function')
          fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
        const acknowledged = await store.readChildParentClaimAsync(token);
        if (canonical(acknowledged.snapshot.proposal) !== canonical(saved.snapshot.proposal))
          fail('STALE_SPECIALIST_PARENT');
      }
      if (knownChild(store, saved, selectedProfile.task, children))
        fail('SPECIALIST_ALREADY_DELEGATED');
      const gateway = gatewayFactory();
      if (
        gateway?.mode !== saved.definition.bindings.gateway.mode ||
        typeof gateway?.next !== 'function'
      )
        fail('SPECIALIST_GATEWAY_BINDING');
      const dispatch = {
        ...selected,
        taskId: selectedProfile.task,
        localQuestion: value.question,
        callId,
        gateway,
        outputRoot,
        signal,
        durable: {
          store,
          ...(native ? { checkpointAccess } : {}),
          parentRunId: saved.runId,
          parentClaim: token,
          rootId: saved.rootId,
          grantId: saved.definition.grantId,
          bindings: childBindings(saved.definition.bindings),
          rootLimits: saved.definition.rootLimits,
          deadlineAt: Math.min(
            saved.definition.deadlineAt,
            Date.now() + selectedProfile.limits.timeoutMs
          )
        }
      };
      if (selected.method)
        await runMethodChild({
          ...dispatch,
          method: selected.method,
          documentCatalog: selected.documentCatalog,
          projection: undefined,
          hostProjection: undefined,
          contextBytes: undefined
        });
      else
        await runSourceCheckingChild({
          ...dispatch,
          documentCatalog: selected.documentCatalog
        });
      return readSpecialistHandoff({
        store,
        parentRunId: saved.runId,
        ...selected,
        callId,
        checkpointAccess
      });
    },
    async reconcile(value: unknown, { callId }: DispatchContext) {
      args(value, selected.method);
      const { saved, children } = await currentCall(value, callId);
      const child = knownChild(store, saved, selectedProfile.task, children);
      if (!child || child.status === 'active') return null;
      return readSpecialistHandoff({
        store,
        parentRunId: saved.runId,
        ...selected,
        callId,
        checkpointAccess
      });
    },
    async verifyResult(value: unknown) {
      const { saved } = await parent();
      const candidate = object(value) ? value : {};
      const callId = object(candidate.child) ? candidate.child.callId : undefined;
      const expected = await readSpecialistHandoff({
        store,
        parentRunId: saved.runId,
        ...selected,
        callId,
        checkpointAccess
      });
      if (
        canonical(candidate.child) !== canonical(expected.child) ||
        canonical(candidate.sources) !== canonical(expected.sources)
      )
        fail('SPECIALIST_HANDOFF_CHANGED');
    }
  } satisfies ToolExtension;
  if (native) nativeOwners.add(binding);
  groupHistoryOwners.set(binding, (callId) =>
    using(parent(), ({ saved }) => {
      const groups = saved.snapshot.messages.filter(
        (m) => m.role === 'assistant' && m.calls?.some((c) => c.id === callId)
      );
      return groups.length === 1 ? (groups[0].calls ?? null) : null;
    })
  );
  groupOwners.set(binding, (calls, historical) => {
    if (
      !Array.isArray(calls) ||
      calls.length < 2 ||
      calls.filter((c) => c.name === binding.name).length !== 1
    )
      return null;
    const child = calls.find((c: RuntimeToolCall) => c.name === binding.name);
    if (!child) return null;
    return using(parent(), ({ token, saved, children }) => {
      if (!historical) {
        if (
          !token ||
          token.owner !== saved.owner ||
          token.fence !== saved.fence ||
          saved.snapshot.phase !== 'proposal-sealed' ||
          saved.snapshot.cursor !== 0 ||
          canonical(saved.snapshot.proposal?.calls) !== canonical(calls)
        )
          fail('STALE_SPECIALIST_PARENT');
        if (knownChild(store, saved, selectedProfile.task, children))
          fail('SPECIALIST_ALREADY_DELEGATED');
      }
      return {
        schemaVersion: 'specialist-group-refusal@1',
        runId: saved.runId,
        ownerBinding: sourceCheckBinding(selected),
        groupHash: sha256(canonical(calls)),
        callIds: calls.map((c) => c.id),
        ownerCallId: child.id
      };
    });
  });
  return binding;
}
