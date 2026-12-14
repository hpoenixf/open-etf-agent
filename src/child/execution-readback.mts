import { PUBLICATION_BINDING } from '../artifacts/publication.mts';
import { childExecutionBinding, scope, select } from './execution-profile.mts';
import type { ScopeInput, SelectedScope } from './execution-profile.mts';
import type { State, Call, ToolResult, ChildFact } from '../session/contracts.mts';
import type { Bindings } from '../session/definition.mts';
import type { HostSnapshot } from '../tools/host-contract.mts';
import { validateRuntimeCheckpoint } from '../composition/runtime.mts';
import { childMethodQuestion } from './runner.mts';
import { createToolHost } from '../tools/host.mts';
import { readChildSources } from '../artifacts/child-results.mts';
import { sha256, documentCatalogBinding } from '../artifacts/source.mts';

type TerminalOutcome = {
  runId?: string;
  rootId?: string;
  taskId?: string;
  directory?: string;
  status?: string;
  code?: string | null;
  answer?: string;
  resultRefs?: unknown;
  partialEffects?: unknown[];
};
export type ChildRun = State & { snapshot: { outcome?: TerminalOutcome } };
export type Choice = ReturnType<typeof select>;
export type ChildRowsStore = {
  inspect(runId: string): ChildRun;
  inspectAsync(runId: string): Promise<ChildRun>;
  readChildParentContextAsync(runId: string): Promise<{ parent: ChildRun; children: ChildRun[] }>;
  listChildren(runId: string): ChildRun[];
  listChildrenAsync(runId: string): Promise<ChildRun[]>;
  findChild(runId: string, taskId: string): ChildRun | null;
  childOperation(runId: string, callId: string): ChildFact | null;
  childOperationAsync(runId: string, callId: string): Promise<ChildFact | null>;
};
type ReadOptions = ScopeInput & {
  store: ChildRowsStore;
  parentRunId: string;
  checkpointAccess?: string;
};
type ScopeRequirement = Pick<Choice, 'method' | 'documents'>;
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
const taskId = (callId: string) => 'execution-' + sha256(callId).slice(0, 48);
// All authority stays in the admitted parent. Main-only adapters are not Child capabilities.
export function childBindings(bindings: Bindings) {
  return {
    ...bindings,
    adapters: bindings.adapters.filter((b) => canonical(b) !== canonical(PUBLICATION_BINDING))
  };
}
export function parentAuthority(parent: ChildRun, selected: SelectedScope) {
  validateRuntimeCheckpoint(parent.snapshot, parent.definition);
  if (
    selected.projection !== undefined &&
    !['host-results@1', 'host-results@2', 'host-results@3'].includes(
      parent.definition.config.hostProjection ?? ''
    )
  )
    fail('CHILD_EXECUTION_BINDING_MISMATCH');
  if (
    parent.parentRunId !== null ||
    parent.rootId !== parent.runId ||
    parent.definition.question !== selected.question ||
    parent.definition.bindings.plugins.length ||
    !parent.definition.bindings.adapters.some(
      (b) => canonical(b) === canonical(childExecutionBinding(selected))
    ) ||
    canonical(parent.definition.config.documentCatalog ?? null) !==
      canonical(selected.documentCatalog ? documentCatalogBinding(selected.documentCatalog) : null)
  )
    fail('CHILD_EXECUTION_BINDING_MISMATCH');
}
export function originalCall(parent: ChildRun, callId: string, selected: SelectedScope) {
  const calls = parent.snapshot.messages
    .flatMap((m) => m.calls ?? [])
    .filter((c) => c.id === callId);
  if (
    calls.length !== 1 ||
    calls[0].name !==
      (selected.execution.schemaVersion === 'child-execution@2' ? 'spawn_child' : 'delegate_child')
  )
    fail('CHILD_EXECUTION_CALL_IDENTITY');
  return { call: calls[0], chosen: select(calls[0].arguments, selected) };
}
export function requestedScope(parent: ChildRun, chosen: ScopeRequirement) {
  for (const [key, values] of [
    ['allowedTools', chosen.method.allowedTools],
    ['allowedDocuments', chosen.documents]
  ] as const) {
    const parentValues = parent.definition.config[key];
    if (parentValues && values.some((v: string) => !parentValues.includes(v)))
      fail('CHILD_EXECUTION_SCOPE_MISMATCH');
  }
}
export function validateChild(parent: ChildRun, child: ChildRun, call: Call, chosen: Choice) {
  requestedScope(parent, chosen);
  validateRuntimeCheckpoint(child.snapshot, child.definition);
  const expectedConfig = {
    requireReport: false,
    ...(chosen.projection === undefined
      ? {}
      : {
          hostProjection: parent.definition.config.hostProjection,
          contextBytes: parent.definition.config.contextBytes
        }),
    ...(chosen.documentCatalog
      ? { documentCatalog: documentCatalogBinding(chosen.documentCatalog) }
      : {}),
    allowedTools: chosen.method.allowedTools,
    allowedDocuments: chosen.documents,
    taskId: taskId(call.id)
  };
  if (
    child.parentRunId !== parent.runId ||
    child.rootId !== parent.rootId ||
    child.definition.grantId !== parent.definition.grantId ||
    child.definition.deadlineAt > parent.definition.deadlineAt ||
    canonical(child.definition.rootLimits) !== canonical(parent.definition.rootLimits) ||
    canonical(child.definition.bindings) !== canonical(childBindings(parent.definition.bindings)) ||
    canonical(child.definition.config) !== canonical(expectedConfig) ||
    canonical(child.definition.limits) !== canonical(chosen.method.limits) ||
    child.definition.question !==
      childMethodQuestion({ ...chosen, callId: call.id, projection: chosen.projection })
  )
    fail('CHILD_EXECUTION_IDENTITY_MISMATCH');
}
export function executionRows(store: ChildRowsStore, parent: ChildRun, selected: SelectedScope) {
  return projectExecutionRows(store.listChildren(parent.runId), parent, selected);
}
export function projectExecutionRows(rows: ChildRun[], parent: ChildRun, selected: SelectedScope) {
  if (rows.length > selected.execution.maxChildren) fail('CHILD_EXECUTION_LIMIT_CHANGED');
  return rows.map((child) => {
    const candidates = parent.snapshot.messages
      .flatMap((m) => m.calls ?? [])
      .filter(
        (c) =>
          c.name ===
            (selected.execution.schemaVersion === 'child-execution@2'
              ? 'spawn_child'
              : 'delegate_child') && taskId(c.id) === child.definition.config.taskId
      );
    if (candidates.length !== 1) fail('CHILD_EXECUTION_CALL_IDENTITY');
    const { call, chosen } = originalCall(parent, candidates[0].id, selected);
    validateChild(parent, child, call, chosen);
    return { child, call, chosen };
  });
}
export function unknown(child: ChildRun) {
  return (
    child.snapshot.unknownEffects.length > 0 ||
    ['MODEL_OUTCOME_UNKNOWN', 'TOOL_OUTCOME_UNKNOWN'].includes(child.snapshot.code ?? '') ||
    child.snapshot.gatewayOutcome === 'unknown' ||
    (child.snapshot.gatewayOutcome === undefined &&
      child.status !== 'completed' &&
      Boolean(child.snapshot.working))
  );
}
export async function handoff(
  parent: ChildRun,
  child: ChildRun,
  call: Call,
  chosen: Choice,
  selected: SelectedScope
) {
  if (child.status === 'active' || child.snapshot.phase !== 'terminal')
    fail('CHILD_EXECUTION_UNSETTLED');
  // Cancellation is a control observation, never a derived answer or source handoff.
  // Unknown dispatch remains explicit and budgeted; no cancelled execution is replayed.
  if (child.status === 'cancelled')
    return {
      sources: [],
      child: {
        schemaVersion: 'child-execution-handoff@1',
        parentRunId: parent.runId,
        rootId: child.rootId,
        runId: child.runId,
        taskId: taskId(call.id),
        callId: call.id,
        binding: childExecutionBinding(selected),
        methodDescriptor: chosen.method,
        documents: chosen.documents,
        status: 'cancelled',
        code: 'CANCELLED',
        derived: true,
        summary: '',
        controlOnly: true,
        gatewayOutcome: child.snapshot.gatewayOutcome ?? 'legacy-unspecified',
        unknownEffects: structuredClone(child.snapshot.unknownEffects),
        limitations: [
          'child cancelled; no answer or source is adopted',
          'remote termination is not confirmed; unknown dispatch and budget usage remain retained'
        ],
        partialEffects: structuredClone(child.snapshot.partialEffects),
        mode: child.definition.bindings.gateway.mode,
        semanticStatus: 'unreviewed'
      }
    };
  if (unknown(child)) fail('CHILD_EXECUTION_EFFECT_UNKNOWN');
  const out = child.snapshot.outcome;
  if (
    !['completed', 'failed'].includes(child.status) ||
    !out ||
    out.runId !== child.runId ||
    out.rootId !== child.rootId ||
    out.directory !== child.directory ||
    out.taskId !== taskId(call.id) ||
    out.status !== child.status ||
    out.code !== child.snapshot.code
  )
    fail('CHILD_EXECUTION_OUTCOME_UNAVAILABLE');
  if (out.status === 'completed' && out.code !== null) fail('CHILD_EXECUTION_OUTCOME_MISMATCH');
  if (typeof out.answer !== 'string') fail('CHILD_EXECUTION_OUTCOME_MISMATCH');
  const hostProjection = child.definition.config.hostProjection;
  if (
    hostProjection !== undefined &&
    hostProjection !== 'host-results@1' &&
    hostProjection !== 'host-results@2' &&
    hostProjection !== 'host-results@3'
  )
    fail('CHILD_EXECUTION_IDENTITY_MISMATCH');
  const host = await createToolHost({
    ...(hostProjection
      ? {
          hostProjection,
          projectionOwner: { runId: child.runId, rootId: child.rootId },
          confirmDerivedConsumption: async () => false
        }
      : {}),
    directory: child.directory,
    documentCatalog: chosen.documentCatalog,
    allowedTools: chosen.method.allowedTools,
    allowedDocuments: chosen.documents,
    restore: (child.snapshot.host ?? undefined) as HostSnapshot | undefined,
    readOnly: true
  });
  const owned = await host.getResultRefs();
  if (canonical(owned) !== canonical(out.resultRefs)) fail('CHILD_EXECUTION_SOURCE_IDENTITY');
  const originals = await readChildSources({
    directory: child.directory,
    refs: owned.map((r) => r.resultRef),
    allowedDocuments: chosen.documents,
    readOnly: true
  });
  return {
    sources: originals.map((s, i) => ({ ...s, resultRef: owned[i].resultRef })),
    child: {
      schemaVersion: 'child-execution-handoff@1',
      parentRunId: parent.runId,
      rootId: child.rootId,
      runId: child.runId,
      taskId: taskId(call.id),
      callId: call.id,
      binding: childExecutionBinding(selected),
      methodDescriptor: chosen.method,
      documents: chosen.documents,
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
export function selectedChild(
  store: ChildRowsStore,
  parentRunId: string,
  task: string,
  children?: ChildRun[]
) {
  if (!children) return store.findChild(parentRunId, task);
  const matching = children.filter((child) => child.definition.config.taskId === task);
  if (matching.length > 1) fail('CORRUPT_CHILD_RELATION');
  return matching[0] ?? null;
}
export async function readChildExecutionHandoff({
  store,
  parentRunId,
  callId,
  checkpointAccess,
  ...input
}: ReadOptions & { callId: string }) {
  const selected = scope(input);
  if (
    checkpointAccess !== undefined &&
    (checkpointAccess !== 'postgres-async@1' ||
      typeof store.readChildParentContextAsync !== 'function')
  )
    fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  const { parent, children } = checkpointAccess
    ? await store.readChildParentContextAsync(parentRunId)
    : { parent: store.inspect(parentRunId), children: undefined };
  parentAuthority(parent, selected);
  const { call, chosen } = originalCall(parent, callId, selected),
    child = selectedChild(store, parentRunId, taskId(call.id), children);
  if (!child) fail('CHILD_EXECUTION_NOT_FOUND');
  validateChild(parent, child, call, chosen);
  return handoff(parent, child, call, chosen, selected);
}
// Read-only projection of original facts. No status table, budget or worker is created here.
export async function inspectChildExecutions({
  store,
  parentRunId,
  checkpointAccess,
  ...input
}: ReadOptions) {
  const selected = scope(input);
  const native = checkpointAccess === 'postgres-async@1';
  if (native && !store.listChildrenAsync) fail('ASYNC_CHILD_STORAGE_UNAVAILABLE');
  const parent = native ? await store.inspectAsync(parentRunId) : store.inspect(parentRunId);
  const rows = native
    ? projectExecutionRows(await store.listChildrenAsync(parentRunId), parent, selected)
    : executionRows(store, parent, selected);
  parentAuthority(parent, selected);
  const items = [];
  function consumedChild(value: ToolResult['value']) {
    return object(value?.child) ? value.child.runId : undefined;
  }
  for (const { child, call, chosen } of rows) {
    const asyncMode = selected.execution.schemaVersion === 'child-execution@2';
    const consumed = parent.snapshot.messages.flatMap((m) =>
      m.role === 'tool' &&
      m.result?.status === 'succeeded' &&
      (asyncMode ? consumedChild(m.result.value) === child.runId : m.callId === call.id)
        ? [m.result]
        : []
    );

    const pending = parent.snapshot.result;
    const committed =
      pending?.status === 'succeeded' &&
      (asyncMode ? consumedChild(pending.value) === child.runId : pending.callId === call.id)
        ? pending
        : null;
    if (!asyncMode && consumed.length > 1) fail('CHILD_EXECUTION_CONSUMPTION_IDENTITY');
    let result: Awaited<ReturnType<typeof handoff>> | null = null;
    if (
      child.status === 'cancelled' ||
      (['completed', 'failed'].includes(child.status) && !unknown(child))
    )
      result = await handoff(parent, child, call, chosen, selected);
    if (consumed.length || committed) {
      if (!result) fail('CHILD_EXECUTION_CONSUMPTION_IDENTITY');
      for (const r of [...consumed, ...(committed ? [committed] : [])])
        if (
          asyncMode
            ? canonical(
                (native
                  ? await store.childOperationAsync(parent.runId, r.callId)
                  : store.childOperation(parent.runId, r.callId)
                )?.value
              ) !== canonical(r.value)
            : canonical(r.value?.child) !== canonical(result.child) ||
              canonical(r.value?.sources) !== canonical(result.sources)
        )
          fail('CHILD_EXECUTION_CONSUMPTION_IDENTITY');
    }
    items.push({
      runId: child.runId,
      parentRunId: parent.runId,
      rootId: child.rootId,
      callId: call.id,
      taskId: child.definition.config.taskId,
      methodId: chosen.method.id,
      documents: chosen.documents,
      status: child.status,
      phase: child.snapshot.phase,
      code: child.snapshot.code,
      deadlineAt: child.definition.deadlineAt,
      rounds: child.snapshot.rounds,
      toolsDispatched: child.snapshot.toolsDispatched,
      gatewayOutcome: child.snapshot.gatewayOutcome ?? 'legacy-unspecified',
      unknownEffects: structuredClone(child.snapshot.unknownEffects),
      consumption: consumed.length
        ? 'consumed'
        : committed
          ? 'committed-not-consumed'
          : 'not-consumed',
      ...(result ? { result } : {})
    });
  }
  const remainingChildren = Math.max(0, selected.execution.maxChildren - items.length);
  const capacityBlock =
    selected.execution.schemaVersion === 'child-execution@2'
      ? remainingChildren === 0
        ? 'execution-limit'
        : items.filter((i) => i.status === 'active').length >= selected.execution.maxConcurrent!
          ? 'concurrency-limit'
          : null
      : items.some(
            (i) =>
              i.status === 'active' ||
              (i.status !== 'cancelled' &&
                (i.gatewayOutcome === 'unknown' || i.unknownEffects.length))
          )
        ? 'child-unsettled'
        : remainingChildren === 0
          ? 'execution-limit'
          : null;
  const admissionBlocked =
    parent.status !== 'active' || parent.rootStatus !== 'active'
      ? 'parent-terminal'
      : Date.now() >= parent.definition.deadlineAt
        ? 'deadline-expired'
        : capacityBlock;
  return {
    schemaVersion: 'child-execution-history@1',
    parentRunId: parent.runId,
    rootId: parent.rootId,
    maxChildren: selected.execution.maxChildren,
    remainingChildren,
    admissionBlocked,
    rootUsage: parent.rootUsage,
    items
  };
}
