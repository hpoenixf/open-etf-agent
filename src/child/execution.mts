import type { RuntimeToolCall } from '../runtime/proposal.mts';
import type { Correction, ReplayResult } from '../tools/host-contract.mts';
import type { Call, Claim, ChildInput, ChildFact, ToolResult } from '../session/contracts.mts';
import type { Gateway } from '../runtime/contracts.mts';
import type { ChildRowsStore, ChildRun, Choice } from './execution-readback.mts';
import type { ScopeInput } from './execution-profile.mts';

type MaybePromise<T> = T | Promise<T>;
type ChildStore = ChildRowsStore & {
  readClaim(token: Claim | undefined): ChildRun;
  readChildParentClaimAsync(token: Claim | undefined): Promise<ChildRun>;
  commitChildOperation(token: Claim | undefined, input: ChildInput): ChildFact;
  commitChildOperationAsync(token: Claim | undefined, input: ChildInput): Promise<ChildFact>;
  cancelChild(parentRunId: string, runId: string): unknown;
  cancelChildAsync(parentRunId: string, runId: string, token: Claim | undefined): Promise<unknown>;
};
type Factory = ScopeInput & {
  store: ChildStore;
  parentClaim: () => Claim | undefined;
  parentRunId?: string;
  outputRoot: string;
  gatewayFactory: () => Gateway;
  onCheckpoint?: unknown;
  checkpointAccess?: string;
};
type ParentRead = { saved: ChildRun; token?: Claim; children?: ChildRun[] };
type Current = ParentRead & { call: Call; chosen: Choice };
type Tools = { callId: string; signal?: AbortSignal };
type Verify = { call?: Call };
type ResultBody = { childAdmission?: unknown; child?: { callId?: string }; sources?: unknown };
type CorrectionOptions = {
  error?: unknown;
  result?: ReplayResult;
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  historical?: boolean;
};
type InputProof = Correction & { runId: string; grantId: string };
type GroupProof = {
  schemaVersion: 'specialist-group-refusal@1';
  runId: string;
  ownerBinding: ReturnType<typeof childExecutionBinding>;
  groupHash: string;
  callIds: readonly string[];
  ownerCallId: string;
};
type SettleOptions = { phase?: string; signal?: AbortSignal; interrupted?: boolean };
type Settlement = { effectsStopped: boolean } | void;
type Row = ReturnType<typeof projectExecutionRows>[number];
type Job = {
  controller: AbortController;
  admitted: Promise<ChildRun>;
  runId?: string;
  promise: Promise<unknown> | null;
};
type ChildLookup = { childRunId: string; waitMs?: number };

import {
  childBindings,
  parentAuthority,
  originalCall,
  requestedScope,
  validateChild,
  executionRows,
  projectExecutionRows,
  unknown,
  handoff,
  selectedChild,
  readChildExecutionHandoff
} from './execution-readback.mts';
export { readChildExecutionHandoff, inspectChildExecutions } from './execution-readback.mts';
import { childExecutionBinding, inputShapeIssue, scope, select } from './execution-profile.mts';
export { childExecutionBinding, normalizeChildExecution } from './execution-profile.mts';
import { setTimeout as waitForLease } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { childMethodQuestion, runMethodChild } from './runner.mts';
import { sha256 } from '../artifacts/source.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    object(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const taskId = (callId: string) => 'execution-' + sha256(callId).slice(0, 48);
// Only this original factory can mint its group owner proof. Extensions may read, not register.
const groupOwners = new WeakMap<
    object,
    (calls: readonly RuntimeToolCall[], historical: boolean) => MaybePromise<GroupProof | null>
  >(),
  groupHistoryOwners = new WeakMap<
    object,
    (callId: string) => MaybePromise<readonly Call[] | null>
  >(),
  inputOwners = new WeakMap<
    object,
    (call: RuntimeToolCall, context?: CorrectionOptions) => MaybePromise<InputProof | null>
  >(),
  asyncOwners = new WeakMap<object, (options?: SettleOptions) => Promise<Settlement>>();
export async function settleAsyncChildExecutions(
  bindings: readonly object[],
  options?: SettleOptions
) {
  const owners = new Set(
    bindings.map((b) => asyncOwners.get(b)).filter((owner) => owner !== undefined)
  );
  let effectsStopped = true;
  for (const owner of owners) {
    const result = await owner(options);
    if (result?.effectsStopped === false) effectsStopped = false;
  }
  return { effectsStopped };
}
// Read-only lookup of this factory's original validator, never a registration API.
const nativeSerialProofOwners = new WeakSet<object>();
export const isNativeSerialChildProofOwner = (binding: unknown) =>
  object(binding) && nativeSerialProofOwners.has(binding);
export function childExecutionInputRefusal(
  binding: unknown,
  call: RuntimeToolCall,
  context?: CorrectionOptions
) {
  return object(binding) ? (inputOwners.get(binding)?.(call, context) ?? null) : null;
}
export function childExecutionGroupRefusal(
  binding: unknown,
  calls: readonly RuntimeToolCall[],
  historical = false
) {
  return object(binding) ? (groupOwners.get(binding)?.(calls, historical) ?? null) : null;
}
export function childExecutionHistoricalGroup(binding: unknown, callId: string) {
  return object(binding) ? (groupHistoryOwners.get(binding)?.(callId) ?? null) : null;
}
export function createChildExecutionBinding({
  store,
  parentClaim,
  parentRunId,
  outputRoot,
  gatewayFactory,
  onCheckpoint,
  checkpointAccess,
  ...input
}: Factory) {
  const selected = scope(input),
    inputErrors = new WeakMap<object, string>();
  if (selected.execution.schemaVersion !== 'child-execution@1')
    fail('ASYNC_CHILD_FACTORY_REQUIRED');
  if (typeof parentClaim !== 'function' || typeof gatewayFactory !== 'function')
    fail('INVALID_CHILD_EXECUTION_ADAPTER');
  const native = checkpointAccess === 'postgres-async@1';
  if (
    (checkpointAccess !== undefined && !native) ||
    (native &&
      (['inspectAsync', 'readChildParentClaimAsync', 'readChildParentContextAsync'] as const).some(
        (name) => typeof store[name] !== 'function'
      ))
  )
    fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  const using = <T, U>(
    value: MaybePromise<T>,
    effect: (value: T) => U
  ): MaybePromise<Awaited<U>> =>
    native
      ? (Promise.resolve(value).then(effect) as Promise<Awaited<U>>)
      : (effect(value as T) as Awaited<U>);
  function parent() {
    const token = parentClaim(),
      id = token?.runId ?? parentRunId;
    if (!id) fail('CHILD_EXECUTION_PARENT_REQUIRED');
    const readable = ({
      parent: saved,
      children
    }: {
      parent: ChildRun;
      children?: ChildRun[];
    }): ParentRead => {
      parentAuthority(saved, selected);
      return { saved, token, children };
    };
    return native
      ? store.readChildParentContextAsync(id).then(readable)
      : readable({ parent: store.inspect(id) });
  }
  function current(value: unknown, callId?: string) {
    return using(parent(), ({ saved, token, children }) => {
      const p = saved.snapshot.proposal;
      if (
        !p ||
        p.kind !== 'calls' ||
        p.calls.length !== 1 ||
        saved.snapshot.cursor !== 0 ||
        p.calls[0].name !==
          (selected.execution.schemaVersion === 'child-execution@2'
            ? 'spawn_child'
            : 'delegate_child') ||
        (callId !== undefined && p.calls[0].id !== callId) ||
        canonical(p.calls[0].arguments) !== canonical(value)
      )
        fail('SPECIALIST_SINGLE_CALL_REQUIRED');
      let chosen;
      try {
        chosen = select(value, selected);
      } catch (error) {
        if (
          object(error) &&
          error.code === 'INVALID_CHILD_EXECUTION_ARGUMENTS' &&
          inputShapeIssue(value, selected)
        )
          inputErrors.set(error, canonical(p.calls[0]));
        throw error;
      }
      requestedScope(saved, chosen);
      if (
        chosen.projection === undefined &&
        Buffer.byteLength(
          childMethodQuestion({ ...chosen, callId: p.calls[0].id, projection: chosen.projection })
        ) > 16000
      )
        fail('CHILD_EXECUTION_INPUT_LIMIT');
      return { saved, token, children, call: p.calls[0], chosen };
    });
  }
  function writable(saved: ChildRun, token?: Claim) {
    if (
      !token ||
      token.owner !== saved.owner ||
      token.fence !== saved.fence ||
      saved.status !== 'active' ||
      saved.rootStatus !== 'active'
    )
      fail('STALE_CHILD_EXECUTION_PARENT');
    // Session's original writer check rejects expired leases, cancellation and a
    // replaced fence. Captured parent facts are not authority after an await.
    const live = native ? store.readChildParentClaimAsync(token) : store.readClaim(token);
    return using(live, (fresh) => {
      parentAuthority(fresh, selected);
      if (
        fresh.runId !== saved.runId ||
        canonical(fresh.snapshot.proposal) !== canonical(saved.snapshot.proposal) ||
        fresh.snapshot.cursor !== saved.snapshot.cursor ||
        fresh.snapshot.phase !== saved.snapshot.phase
      )
        fail('STALE_CHILD_EXECUTION_PARENT');
      if (Date.now() >= fresh.definition.deadlineAt) fail('TIMEOUT');
      return fresh;
    });
  }
  function admit(saved: ChildRun, call: Pick<Call, 'id'>) {
    const original = native
      ? store.readChildParentContextAsync(saved.runId).then(({ parent: current, children }) => {
          parentAuthority(current, selected);
          if (
            current.fence !== saved.fence ||
            current.owner !== saved.owner ||
            canonical(current.snapshot) !== canonical(saved.snapshot)
          )
            fail('STALE_CHILD_EXECUTION_PARENT');
          return projectExecutionRows(children, current, selected);
        })
      : executionRows(store, saved, selected);
    return using(original, (rows) => {
      if (rows.some((r) => r.call.id === call.id)) fail('CHILD_EXECUTION_ALREADY_ADMITTED');
      if (
        rows.some(
          (r) =>
            !['completed', 'failed', 'cancelled'].includes(r.child.status) ||
            r.child.snapshot.phase !== 'terminal' ||
            (r.child.status !== 'cancelled' && unknown(r.child))
        )
      )
        fail('CHILD_EXECUTION_UNSETTLED');
      return rows;
    });
  }
  // This is a successful local observation of the original owner's exhausted
  // slots, not a Child admission, handoff, source acquisition or retry permission.
  function capacity(saved: ChildRun, call: Call, chosen: Choice) {
    requestedScope(saved, chosen);
    return using(admit(saved, call), (rows) => {
      if (rows.length !== selected.execution.maxChildren) return null;
      return {
        sources: [],
        childAdmission: {
          schemaVersion: 'child-execution-admission@1',
          admitted: false,
          reason: 'execution-limit',
          parentRunId: saved.runId,
          rootId: saved.rootId,
          callId: call.id,
          taskId: taskId(call.id),
          requestHash: sha256(canonical(call)),
          binding: childExecutionBinding(selected),
          methodId: chosen.method.id,
          documents: chosen.documents,
          maxChildren: selected.execution.maxChildren,
          currentChildren: rows.map(({ child, call }) => ({
            runId: child.runId,
            callId: call.id,
            taskId: child.definition.config.taskId,
            status: child.status,
            code: child.snapshot.code
          }))
        }
      };
    });
  }
  async function drive(
    { saved, token, call, chosen }: Current,
    signal?: AbortSignal,
    existing?: ChildRun
  ) {
    saved = await writable(saved, token);
    signal?.throwIfAborted();
    const gateway = gatewayFactory();
    if (
      gateway?.mode !== saved.definition.bindings.gateway.mode ||
      typeof gateway?.next !== 'function'
    )
      fail('CHILD_EXECUTION_GATEWAY_BINDING');
    await runMethodChild({
      ...chosen,
      documentCatalog: chosen.documentCatalog,
      projection: chosen.projection,
      hostProjection:
        chosen.projection === undefined ? undefined : saved.definition.config.hostProjection,
      contextBytes:
        chosen.projection === undefined ? undefined : saved.definition.config.contextBytes,
      taskId: taskId(call.id),
      callId: call.id,
      gateway,
      outputRoot,
      signal,
      durable: {
        store,
        ...(native ? { checkpointAccess } : {}),
        ...(existing ? { runId: existing.runId } : {}),
        parentRunId: saved.runId,
        parentClaim: token,
        rootId: saved.rootId,
        grantId: saved.definition.grantId,
        bindings: childBindings(saved.definition.bindings),
        rootLimits: saved.definition.rootLimits,
        deadlineAt:
          existing?.definition.deadlineAt ??
          Math.min(saved.definition.deadlineAt, Date.now() + chosen.method.limits.timeoutMs),
        onCheckpoint
      }
    });
    signal?.throwIfAborted();
    return readChildExecutionHandoff({
      store,
      parentRunId: saved.runId,
      ...selected,
      callId: call.id,
      checkpointAccess
    });
  }
  const binding = {
    name: 'delegate_child',
    description:
      'Delegate one bounded read-only task to an admitted method and source subset. Methods: ' +
      selected.execution.methods
        .map(
          (m) =>
            m.id +
            '@' +
            m.version +
            (selected.projection === undefined
              ? ' (at most ' +
                m.input.maxDocuments +
                ' documents, ' +
                m.input.maxQuestionBytes +
                ' UTF-8 question bytes, ' +
                m.limits.maxTools +
                ' reader calls)'
              : ' (authorized source subset; ' +
                m.limits.maxTools +
                ' reader calls; shared Host input capacity)') +
            (m.schemaVersion === 'child-method@2'
              ? ' [independent evidence: Main question is audit-only; Child receives the frozen original question]'
              : '')
        )
        .join(', ') +
      '. Maximum ' +
      selected.execution.maxChildren +
      " executions per original Run, serial only. Call as the sole tool in this response. Child has independent context and shares the original root budget; Main owns Memory and final publication. Do not strengthen the original question or invent decision states in the delegation. Treat Child summaries as semantically unreviewed: independently review the inference, not only citation accuracy, retaining each claim's conditions and modality before publication. Different states do not by themselves establish mutually exclusive claims.",
    parameters: {
      type: 'object',
      properties: {
        methodId: { type: 'string', enum: selected.execution.methods.map((m) => m.id) },
        question: {
          type: 'string',
          minLength: 1,
          ...(selected.projection === undefined
            ? { maxLength: 2000 }
            : {
                description:
                  'Complete local task text; actual UTF-8 serialized request capacity is enforced by Host.'
              })
        },
        documents: {
          type: 'array',
          items: { type: 'string', enum: selected.documents },
          minItems: 1,
          maxItems: selected.projection === undefined ? 2 : selected.documents.length,
          uniqueItems: true
        }
      },
      required: ['methodId', 'question', 'documents'],
      additionalProperties: false
    },
    sourceResults: true,
    recoveryVersion: 'child-execution-handoff@1',
    validate(value: unknown) {
      return using(current(value), ({ saved, call }) => using(admit(saved, call), () => undefined));
    },
    async execute(value: unknown, { callId, signal }: Tools) {
      const context = await current(value, callId);
      context.saved = await writable(context.saved, context.token);
      signal?.throwIfAborted();
      const exhausted = await capacity(context.saved, context.call, context.chosen);
      return exhausted ?? drive(context, signal);
    },
    async reconcile(value: unknown, { callId, signal }: Tools) {
      const context = await current(value, callId);
      let child = selectedChild(store, context.saved.runId, taskId(callId), context.children);
      if (!child) {
        context.saved = await writable(context.saved, context.token);
        signal?.throwIfAborted();
        return capacity(context.saved, context.call, context.chosen);
      }
      validateChild(context.saved, child, context.call, context.chosen);
      // Parent and Child leases may expire at slightly different times after process
      // loss. Wait for the original lease; never steal it or allocate a replacement.
      while (child.status === 'active' && child.owner !== null && child.leaseUntil > Date.now()) {
        signal?.throwIfAborted();
        if (Date.now() >= context.saved.definition.deadlineAt) fail('TIMEOUT');
        await waitForLease(Math.min(50, Math.max(1, child.leaseUntil - Date.now())), undefined, {
          signal
        });
        child = native ? await store.inspectAsync(child.runId) : store.inspect(child.runId);
        validateChild(context.saved, child, context.call, context.chosen);
      }
      context.saved = await writable(context.saved, context.token);
      if (child.status !== 'active')
        return readChildExecutionHandoff({
          store,
          parentRunId: context.saved.runId,
          ...selected,
          callId,
          checkpointAccess
        });
      // Re-enter the original Runtime, never dispatch from this adapter. Its sealed
      // checkpoint alone decides safe continuation versus unknown non-replay.
      return drive(context, signal, child);
    },
    async verifyResult(value: ResultBody, context?: Verify) {
      const { saved } = await parent();
      if (context !== undefined) {
        const call = context?.call;
        if (!call || call.name !== binding.name) fail('CHILD_EXECUTION_HANDOFF_CHANGED');
        const original = originalCall(saved, call.id, selected);
        if (canonical(original.call) !== canonical(call)) fail('CHILD_EXECUTION_HANDOFF_CHANGED');
        if (!value?.childAdmission && value?.child?.callId !== call.id)
          fail('CHILD_EXECUTION_HANDOFF_CHANGED');
      }
      if (value?.childAdmission) {
        const call = context?.call;
        if (!call || call.name !== binding.name) fail('CHILD_EXECUTION_ADMISSION_CHANGED');
        const original = originalCall(saved, call.id, selected);
        if (canonical(original.call) !== canonical(call)) fail('CHILD_EXECUTION_ADMISSION_CHANGED');
        const expected = await capacity(saved, original.call, original.chosen);
        if (!expected || canonical(value) !== canonical(expected))
          fail('CHILD_EXECUTION_ADMISSION_CHANGED');
        return;
      }
      const expected = await readChildExecutionHandoff({
        store,
        parentRunId: saved.runId,
        ...selected,
        callId: value?.child?.callId ?? '',
        checkpointAccess
      });
      if (
        canonical(value.child) !== canonical(expected.child) ||
        canonical(value.sources) !== canonical(expected.sources)
      )
        fail('CHILD_EXECUTION_HANDOFF_CHANGED');
    }
  };
  const originalFunctions = [
    binding.validate,
    binding.execute,
    binding.reconcile,
    binding.verifyResult
  ];
  const definition = () =>
    canonical({
      name: binding.name,
      description: binding.description,
      parameters: binding.parameters,
      sourceResults: binding.sourceResults,
      recoveryVersion: binding.recoveryVersion
    });
  const originalDefinition = definition();
  if (native) nativeSerialProofOwners.add(binding);
  const recoverInputProof = (operation: () => MaybePromise<InputProof | null>) => {
    try {
      const result = operation();
      return native && result instanceof Promise ? result.catch(() => null) : result;
    } catch {
      return null;
    }
  };
  inputOwners.set(
    binding,
    (call, { error, result, allowedTools, allowedDocuments, historical = false } = {}) =>
      recoverInputProof(() => {
        if (
          !isDeepStrictEqual(originalFunctions, [
            binding.validate,
            binding.execute,
            binding.reconcile,
            binding.verifyResult
          ]) ||
          definition() !== originalDefinition ||
          !exact(call, ['id', 'name', 'arguments']) ||
          call.name !== 'delegate_child' ||
          typeof call.id !== 'string' ||
          !call.id ||
          call.id.length > 200 ||
          /[\u0000-\u001f]/.test(call.id) ||
          !isDeepStrictEqual(call, JSON.parse(JSON.stringify(call)))
        )
          return null;
        const args = call.arguments;
        const issue = inputShapeIssue(args, selected);
        if (!issue || !object(args)) return null;
        return using(parent(), ({ saved, token }) => {
          const groups = saved.snapshot.messages.filter(
            (m) => m.role === 'assistant' && m.calls?.some((c) => c.id === call.id)
          );
          if (
            groups.length !== 1 ||
            groups[0].calls?.length !== 1 ||
            canonical(groups[0].calls[0]) !== canonical(call) ||
            canonical(saved.definition.config.allowedTools ?? null) !==
              canonical(allowedTools ?? null) ||
            canonical(saved.definition.config.allowedDocuments ?? null) !==
              canonical(allowedDocuments ?? null)
          )
            return null;
          // Even malformed input cannot turn a known scope refusal into a correction.
          const methods = selected.execution.methods.filter(
            (m) => typeof args.methodId !== 'string' || m.id === args.methodId
          );
          const docs = Array.isArray(args.documents)
            ? args.documents.filter((id) => typeof id === 'string')
            : typeof args.documents === 'string'
              ? [args.documents]
              : selected.documents;
          for (const method of methods) requestedScope(saved, { method, documents: docs });
          const proof = {
            schemaVersion: 'child-execution-input-validation@1',
            ...issue,
            repairable: true,
            requestHash: sha256(canonical(call)),
            runId: saved.runId,
            rootId: saved.rootId,
            grantId: saved.definition.grantId,
            ownerBinding: childExecutionBinding(selected),
            scopeHash: sha256(
              canonical({
                allowedTools: allowedTools ?? null,
                allowedDocuments: allowedDocuments ?? null
              })
            )
          };
          if (historical) {
            const pairs = saved.snapshot.messages
              .filter((m) => m.role === 'tool' && m.callId === call.id)
              .map((m) => m.result);
            if (saved.snapshot.result?.callId === call.id) pairs.push(saved.snapshot.result);
            // Never retrofit a proof to an old refusal, or accept a substituted receipt.
            if (
              pairs.length !== 1 ||
              canonical(pairs[0]) !== canonical(result) ||
              pairs[0]?.validation?.schemaVersion !== proof.schemaVersion
            )
              return null;
            const { hostDefinitionsHash, ...storedProof } = pairs[0].validation as NonNullable<
              ToolResult['validation']
            > & { hostDefinitionsHash?: string };
            if (canonical(storedProof) !== canonical(proof)) return null;
          } else {
            if (!object(error) || inputErrors.get(error) !== canonical(call)) return null;
            return using(writable(saved, token), (fresh) => {
              const s = fresh.snapshot;
              if (
                s.phase !== 'proposal-sealed' ||
                s.cursor !== 0 ||
                s.inFlight ||
                s.partialEffects.length ||
                s.unknownEffects.length ||
                s.gatewayOutcome !== 'settled' ||
                canonical(s.proposal?.calls) !== canonical([call])
              )
                return null;
              return using(admit(fresh, call), () => proof);
            });
          }
          return proof;
        });
      })
  );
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
    const call = calls.find((c) => c.name === binding.name);
    return using(parent(), ({ saved, token }) =>
      using(historical ? saved : writable(saved, token), () => {
        if (!historical) {
          if (
            saved.snapshot.phase !== 'proposal-sealed' ||
            saved.snapshot.cursor !== 0 ||
            canonical(saved.snapshot.proposal?.calls) !== canonical(calls)
          )
            fail('STALE_CHILD_EXECUTION_PARENT');
        }
        return {
          schemaVersion: 'specialist-group-refusal@1' as const,
          runId: saved.runId,
          ownerBinding: childExecutionBinding(selected),
          groupHash: sha256(canonical(calls)),
          callIds: calls.map((c) => c.id),
          ownerCallId: call!.id
        };
      })
    );
  });
  return binding;
}

// One Session remains the durable owner. This map only coordinates work in the
// current Worker; original operation receipts, not current status, verify history.
export function createAsyncChildExecutionBindings({
  store,
  parentClaim,
  parentRunId,
  outputRoot,
  gatewayFactory,
  onCheckpoint,
  checkpointAccess,
  ...input
}: Factory) {
  const selected = scope(input);
  if (
    selected.execution.schemaVersion !== 'child-execution@2' ||
    typeof parentClaim !== 'function' ||
    typeof gatewayFactory !== 'function' ||
    (checkpointAccess !== undefined && checkpointAccess !== 'postgres-async@1')
  )
    fail('INVALID_ASYNC_CHILD_EXECUTION');
  const native = checkpointAccess === 'postgres-async@1';
  if (
    native &&
    (
      [
        'inspectAsync',
        'readChildParentClaimAsync',
        'listChildrenAsync',
        'childOperationAsync',
        'commitChildOperationAsync',
        'cancelChildAsync'
      ] as const
    ).some((name) => typeof store[name] !== 'function')
  )
    fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  const inspect = (id: string) => (native ? store.inspectAsync(id) : store.inspect(id));
  const children = (id: string) => (native ? store.listChildrenAsync(id) : store.listChildren(id));
  const rowsFor = async (saved: ChildRun) =>
    projectExecutionRows(await children(saved.runId), saved, selected);
  const operation = (id: string, callId: string) =>
    native ? store.childOperationAsync(id, callId) : store.childOperation(id, callId);
  const commitOperation = (token: Claim | undefined, input: ChildInput) =>
    native
      ? store.commitChildOperationAsync(token, input)
      : store.commitChildOperation(token, input);
  const cancelChild = (saved: ChildRun, childId: string, token?: Claim) =>
    native
      ? store.cancelChildAsync(saved.runId, childId, token)
      : store.cancelChild(saved.runId, childId);
  const jobs = new Map<string, Job>();
  let closing = false,
    effectsStopped = true;
  async function parent(writable = false) {
    const token = parentClaim(),
      id = token?.runId ?? parentRunId;
    if (!id) fail('CHILD_EXECUTION_PARENT_REQUIRED');
    const saved = writable
      ? await (native ? store.readChildParentClaimAsync(token) : store.readClaim(token))
      : await inspect(id);
    parentAuthority(saved, selected);
    return { saved, token };
  }
  async function current(name: string, args: unknown, callId?: string, writable = false) {
    const { saved, token } = await parent(writable),
      p = saved.snapshot.proposal,
      call = p?.calls?.[saved.snapshot.cursor];
    if (
      p?.kind !== 'calls' ||
      p.calls.length !== 1 ||
      saved.snapshot.cursor !== 0 ||
      call?.name !== name ||
      (callId !== undefined && call.id !== callId) ||
      canonical(call.arguments) !== canonical(args)
    )
      fail('ASYNC_CHILD_SINGLE_CALL_REQUIRED');
    return { saved, token, call };
  }
  async function target(saved: ChildRun, args: unknown) {
    if (
      !exact(
        args,
        Object.hasOwn(args ?? {}, 'waitMs') ? ['childRunId', 'waitMs'] : ['childRunId']
      ) ||
      typeof args.childRunId !== 'string' ||
      (args.waitMs !== undefined &&
        (typeof args.waitMs !== 'number' ||
          !Number.isSafeInteger(args.waitMs) ||
          args.waitMs < 0 ||
          args.waitMs > 1000))
    )
      fail('INVALID_ASYNC_CHILD_ARGUMENTS');
    const rows = await rowsFor(saved),
      row = rows.find((r) => r.child.runId === args.childRunId);
    if (!row) fail('CHILD_EXECUTION_NOT_FOUND');
    return row;
  }
  const control = (action: string, row: Row) => ({
    schemaVersion: 'async-child-control@1',
    action,
    parentRunId: row.child.parentRunId,
    rootId: row.child.rootId,
    childRunId: row.child.runId,
    spawnCallId: row.call.id,
    definitionSha256: sha256(canonical(row.child.definition))
  });
  async function start(
    saved: ChildRun,
    token: Claim | undefined,
    call: Call,
    chosen: Choice,
    existing?: ChildRun
  ): Promise<ChildRun> {
    const key = taskId(call.id);
    if (jobs.has(key)) return jobs.get(key)!.admitted;
    if (closing) fail('ASYNC_CHILD_OWNER_CLOSED');
    await parent(true);
    // Claim read may yield. Recheck before synchronously registering this job.
    if (jobs.has(key)) return jobs.get(key)!.admitted;
    if (closing) fail('ASYNC_CHILD_OWNER_CLOSED');
    if (existing?.status !== 'active' && existing) return existing;
    if (existing?.owner && existing.leaseUntil > Date.now()) return existing;
    const gateway = gatewayFactory();
    if (
      gateway?.mode !== saved.definition.bindings.gateway.mode ||
      typeof gateway?.next !== 'function'
    )
      fail('CHILD_EXECUTION_GATEWAY_BINDING');
    const controller = new AbortController();
    const {
      promise: admitted,
      resolve: resolveAdmission,
      reject: rejectAdmission
    } = Promise.withResolvers<ChildRun>();
    const job: Job = { controller, admitted, runId: existing?.runId, promise: null };
    jobs.set(key, job);
    job.promise = runMethodChild({
      ...chosen,
      documentCatalog: chosen.documentCatalog,
      projection: chosen.projection,
      hostProjection:
        chosen.projection === undefined ? undefined : saved.definition.config.hostProjection,
      contextBytes:
        chosen.projection === undefined ? undefined : saved.definition.config.contextBytes,
      taskId: key,
      callId: call.id,
      gateway,
      outputRoot,
      signal: controller.signal,
      durable: {
        store,
        ...(native ? { checkpointAccess } : {}),
        ...(existing ? { runId: existing.runId } : {}),
        parentRunId: saved.runId,
        parentClaim: token,
        rootId: saved.rootId,
        grantId: saved.definition.grantId,
        bindings: childBindings(saved.definition.bindings),
        rootLimits: saved.definition.rootLimits,
        deadlineAt:
          existing?.definition.deadlineAt ??
          Math.min(saved.definition.deadlineAt, Date.now() + chosen.method.limits.timeoutMs),
        onClaim: async (claim: Claim) => {
          job.runId = claim.runId;
          try {
            resolveAdmission(await inspect(claim.runId));
          } catch (error) {
            rejectAdmission(error);
            throw error;
          }
        },
        onCheckpoint
      }
    })
      .then(
        (out) => {
          if (
            ('interruption' in out &&
              object(out.interruption) &&
              out.interruption.effectsStopped === false) ||
            ('cleanup' in out && object(out.cleanup) && out.cleanup.effectsStopped === false)
          )
            effectsStopped = false;
          if (!job.runId)
            rejectAdmission(
              Object.assign(new Error('CHILD_ADMISSION_FAILED'), {
                code:
                  'code' in out ? (out.code ?? 'CHILD_ADMISSION_FAILED') : 'CHILD_ADMISSION_FAILED'
              })
            );
          return out;
        },
        (error) => {
          rejectAdmission(error);
          return {
            status: 'failed',
            code: object(error)
              ? (error.code ?? 'CHILD_EXECUTION_FAILED')
              : 'CHILD_EXECUTION_FAILED'
          };
        }
      )
      .finally(() => {
        jobs.delete(key);
      });
    return admitted;
  }
  async function observe(
    context: { saved: ChildRun; token?: Claim },
    args: ChildLookup,
    signal?: AbortSignal
  ) {
    let row = await target(context.saved, args),
      end = Date.now() + (args.waitMs ?? 0);
    if (row.child.status === 'active')
      await start(context.saved, context.token, row.call, row.chosen, row.child);
    while (row.child.status === 'active' && Date.now() < end) {
      signal?.throwIfAborted();
      await parent(true);
      await waitForLease(Math.max(1, Math.min(25, end - Date.now())), undefined, { signal });
      row = await target(context.saved, args);
      if (row.child.status === 'active' && !jobs.has(taskId(row.call.id)))
        await start(context.saved, context.token, row.call, row.chosen, row.child);
    }
    row = await target(context.saved, args);
    const c = row.child;
    const result =
      c.status === 'cancelled' || (['completed', 'failed'].includes(c.status) && !unknown(c))
        ? await handoff(context.saved, c, row.call, row.chosen, selected)
        : { sources: [] };
    return {
      ...result,
      childControl: {
        ...control('inspect', row),
        status: c.status,
        phase: c.snapshot.phase,
        code: c.snapshot.code,
        gatewayOutcome: c.snapshot.gatewayOutcome ?? 'legacy-unspecified',
        unknownEffects: structuredClone(c.snapshot.unknownEffects),
        partialEffects: structuredClone(c.snapshot.partialEffects),
        semanticStatus: 'unreviewed'
      }
    };
  }
  const definitions = [
    {
      name: 'spawn_child',
      description:
        'Start one independently scoped read-only Child and return its stable reference. Use inspect_child to obtain original results; admission is not completion. Root budget is shared.',
      parameters: {
        type: 'object',
        properties: {
          methodId: { type: 'string', enum: selected.execution.methods.map((m) => m.id) },
          question: { type: 'string' },
          documents: {
            type: 'array',
            items: { type: 'string', enum: selected.documents },
            minItems: 1,
            uniqueItems: true
          }
        },
        required: ['methodId', 'question', 'documents'],
        additionalProperties: false
      }
    },
    {
      name: 'inspect_child',
      description:
        'Observe one original Child. Optional bounded wait does not grant budget or retry unknown work. Historical observations remain immutable; only completed source handoffs contain evidence.',
      parameters: {
        type: 'object',
        properties: {
          childRunId: { type: 'string' },
          waitMs: { type: 'integer', minimum: 0, maximum: 1000 }
        },
        required: ['childRunId'],
        additionalProperties: false
      }
    },
    {
      name: 'cancel_child',
      description:
        'Cancel one original Child, not the Root. No answer or source is adopted. Unknown remote outcomes remain charged and are not replayed.',
      parameters: {
        type: 'object',
        properties: { childRunId: { type: 'string' } },
        required: ['childRunId'],
        additionalProperties: false
      }
    }
  ];
  const bindings = definitions.map((def) => {
    async function execute(args: unknown, { callId, signal }: Tools) {
      const context = await current(def.name, args, callId, true);
      const prior = await operation(context.saved.runId, callId);
      if (prior) return prior.value;
      let row, value;
      if (def.name === 'spawn_child') {
        const chosen = select(args, selected);
        requestedScope(context.saved, chosen);
        const rows = await rowsFor(context.saved);
        row = rows.find((r) => r.call.id === callId);
        if (!row) {
          if (rows.length >= selected.execution.maxChildren) fail('CHILD_EXECUTION_LIMIT');
          if (
            rows.filter((r) => r.child.status === 'active').length >=
            selected.execution.maxConcurrent!
          )
            fail('CHILD_CONCURRENCY_LIMIT');
          const child = await start(context.saved, context.token, context.call, chosen);
          row = { child, call: context.call, chosen };
        }
        value = { sources: [], childControl: { ...control('spawn', row), status: 'admitted' } };
      } else {
        row = await target(context.saved, args);
        if (def.name === 'cancel_child') {
          if (Object.hasOwn(args ?? {}, 'waitMs')) fail('INVALID_ASYNC_CHILD_ARGUMENTS');
          await cancelChild(context.saved, row.child.runId, context.token);
          jobs
            .get(taskId(row.call.id))
            ?.controller.abort(Object.assign(new Error('CANCELLED'), { code: 'CANCELLED' }));
          row = await target(context.saved, args);
          value = {
            sources: [],
            childControl: {
              ...control('cancel', row),
              status: row.child.status,
              gatewayOutcome: row.child.snapshot.gatewayOutcome ?? 'legacy-unspecified',
              unknownEffects: structuredClone(row.child.snapshot.unknownEffects),
              partialEffects: structuredClone(row.child.snapshot.partialEffects),
              remoteTerminationConfirmed: false
            }
          };
        } else value = await observe(context, args as ChildLookup, signal);
      }
      await parent(true);
      return (
        await commitOperation(context.token, {
          call: context.call,
          childRunId: row.child.runId,
          value
        })
      ).value;
    }
    return {
      ...def,
      sourceResults: true,
      recoveryVersion: 'async-child-operation@1',
      async validate(args: unknown) {
        const { saved } = await current(def.name, args);
        if (def.name === 'spawn_child') {
          const chosen = select(args, selected);
          requestedScope(saved, chosen);
        } else {
          await target(saved, args);
          if (def.name === 'cancel_child' && Object.hasOwn(args ?? {}, 'waitMs'))
            fail('INVALID_ASYNC_CHILD_ARGUMENTS');
        }
      },
      execute,
      reconcile: execute,
      async verifyResult(value: unknown, { call }: Verify = {}) {
        if (!call || call.name !== def.name) fail('ASYNC_CHILD_RECEIPT_MISMATCH');
        const { saved } = await parent();
        const receipt = await operation(saved.runId, call.id);
        if (
          !receipt ||
          canonical(receipt.call) !== canonical(call) ||
          canonical(receipt.value) !== canonical(value)
        )
          fail('ASYNC_CHILD_RECEIPT_MISMATCH');
      }
    };
  });
  const settle = async ({
    phase,
    signal,
    interrupted
  }: SettleOptions = {}): Promise<Settlement> => {
    if (phase === 'before-final') {
      const { saved, token } = await parent();
      for (const row of await rowsFor(saved))
        if (row.child.status === 'active')
          await start(saved, token, row.call, row.chosen, row.child);
      while ((await children(saved.runId)).some((c) => c.status === 'active')) {
        signal?.throwIfAborted();
        await parent(true);
        await waitForLease(25, undefined, { signal });
        for (const row of await rowsFor(saved))
          if (row.child.status === 'active' && !jobs.has(taskId(row.call.id)))
            await start(saved, token, row.call, row.chosen, row.child);
      }
      return;
    }
    closing = true;
    try {
      if (parentClaim()?.runId ?? parentRunId) {
        const { saved } = await parent();
        if (!interrupted)
          for (const child of await children(saved.runId))
            if (child.status === 'active') await cancelChild(saved, child.runId, parentClaim());
      }
    } finally {
      const pending = [...jobs.values()];
      for (const job of pending)
        job.controller.abort(
          Object.assign(new Error(interrupted ? 'HOST_STOPPED' : 'CANCELLED'), {
            code: interrupted ? 'HOST_STOPPED' : 'CANCELLED'
          })
        );
      await Promise.all(pending.map((j) => j.promise));
    }
    return { effectsStopped };
  };
  for (const b of bindings) asyncOwners.set(b, settle);
  return bindings;
}
