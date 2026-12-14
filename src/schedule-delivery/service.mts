import { createActionConfirmations } from '../actions/confirmation.mts';
import { clockValue, fail, id, normalizeDefinition, occurrenceSchedule, owner } from './model.mts';
import type { Definition, EmailBinding, Report } from './model.mts';
import type { NativeItem } from './native.mts';
import type { createDeliveryStore } from './postgres.mjs';

type MaybePromise<T> = T | Promise<T>;
type Store = ReturnType<typeof createDeliveryStore>;
type Selection = { workspaceId: string; taskId: string } & (
  { stage: 'preview' } | { stage: 'dispatch'; occurrenceId: string }
);
type Destination = EmailBinding & { address: string };
type MailPayload = {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
  attemptToken: string;
  reportSha256: string;
  occurrenceId: string;
  signal?: AbortSignal;
};
type MailOutcome =
  { status: 'not-dispatched' | 'unknown' } | { status: 'accepted'; receiptId: string };
type Unresolved = { status: 'unknown' } | { status: 'failed'; definite: boolean; code?: string };
type Preparation =
  { status: 'prepared'; receipt: { runId: string; scheduledAt: string } } | Unresolved;
type Generation = { status: 'generated'; report: Report } | Unresolved;
type Cancellation = { status: 'cancelled' | 'terminal' | 'unknown' };
export type DeliveryGenerator = {
  verifyWorkspace?(workspaceId: string): MaybePromise<void>;
  prepare?(item: NativeItem): MaybePromise<Preparation>;
  inspectPreparation?(item: NativeItem): MaybePromise<Preparation | null>;
  generate?(
    item: NativeItem & { schedule: ReturnType<typeof occurrenceSchedule>; signal: AbortSignal }
  ): MaybePromise<Generation>;
  inspect?(item: NativeItem): MaybePromise<Generation | null>;
  cancel?(item: NativeItem): MaybePromise<Cancellation>;
};
export type ServiceOptions = {
  store: Store;
  directory: string;
  session: unknown;
  conversationId: string;
  timeZone?: string;
  clock?: () => number;
  generator?: DeliveryGenerator;
  resolveDestination?: (selector: Selection) => MaybePromise<Destination | null | undefined>;
  mailTransport?: (payload: MailPayload) => MaybePromise<unknown>;
};
type PrepareOptions = { taskId?: string; limit?: number };
type TickOptions = { limit?: number; leaseMs?: number; signal?: AbortSignal };
type ScheduleOperation = 'create' | 'pause' | 'resume' | 'reschedule' | 'cancel';
type ScheduleCard = { taskId: string } & (
  | { operation: 'create'; definition: Definition }
  | { operation: 'reschedule'; expectedRevision: number; definition: Definition }
  | { operation: 'pause' | 'resume' | 'cancel'; expectedRevision: number }
);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const operation = (kind: unknown): kind is ScheduleOperation =>
  kind === 'create' ||
  kind === 'pause' ||
  kind === 'resume' ||
  kind === 'reschedule' ||
  kind === 'cancel';
const codeOf = (error: unknown) =>
  object(error) && typeof error.code === 'string' ? error.code : undefined;
function readback<T>(row: T | null | undefined, code: string): T {
  if (row === undefined || row === null) fail(code);
  return row;
}
function existingToken(value: string | null | undefined, code: string): string {
  if (typeof value !== 'string') fail(code);
  return value;
}
function mailOutcome(outcome: unknown): MailOutcome {
  if (object(outcome)) {
    if (outcome.status === 'accepted' && typeof outcome.receiptId === 'string')
      return { status: outcome.status, receiptId: outcome.receiptId };
    if (outcome.status === 'not-dispatched') return { status: outcome.status };
  }
  return { status: 'unknown' };
}
const rejections = new Set([
  'SCHEDULE_DELIVERY_NOT_FOUND',
  'SCHEDULE_DELIVERY_TASK_EXISTS',
  'SCHEDULE_DELIVERY_STALE_REVISION',
  'SCHEDULE_DELIVERY_TASK_CANCELLED',
  'SCHEDULE_DELIVERY_FUTURE_REQUIRED',
  'SCHEDULE_DELIVERY_STATE',
  'SCHEDULE_DELIVERY_ACTION_CONFLICT'
]);
export function createScheduledDelivery({
  store,
  directory,
  session,
  conversationId,
  timeZone = 'Asia/Shanghai',
  clock = Date.now,
  generator,
  resolveDestination,
  mailTransport
}: ServiceOptions) {
  const workspaceId = owner(session);
  id(conversationId);
  const active = new Map<string, AbortController>();
  const actions = createActionConfirmations<
    unknown,
    ScheduleCard,
    Awaited<ReturnType<Store['applyAction']>>
  >({
    directory,
    workspaceId,
    conversationId,
    clock,
    adapter: {
      id: 'scheduled-delivery@1',
      async preview(intent: unknown, { createdAt }: { createdAt: number }): Promise<ScheduleCard> {
        if (
          !object(intent) ||
          Object.keys(intent).some(
            (key) => !['operation', 'taskId', 'expectedRevision', 'definition'].includes(key)
          )
        )
          fail('SCHEDULE_DELIVERY_INPUT');
        const taskId = id(intent.taskId);
        const kind = intent.operation;
        if (!operation(kind)) fail('SCHEDULE_DELIVERY_OPERATION');
        const expectedRevision = intent.expectedRevision;
        async function bindDefinition(definition: unknown) {
          const emailBinding =
            object(definition) && definition.emailEnabled === true && resolveDestination
              ? await resolveDestination({ workspaceId, taskId, stage: 'preview' })
              : undefined;
          return normalizeDefinition(definition, { now: createdAt, timeZone, emailBinding });
        }
        if (kind === 'create') {
          if (expectedRevision !== undefined) fail('SCHEDULE_DELIVERY_INPUT');
          return { operation: kind, taskId, definition: await bindDefinition(intent.definition) };
        }
        if (
          typeof expectedRevision !== 'number' ||
          !Number.isSafeInteger(expectedRevision) ||
          expectedRevision < 1
        )
          fail('SCHEDULE_DELIVERY_STALE_REVISION');
        const task = await store.task(workspaceId, taskId);
        if (!task) fail('SCHEDULE_DELIVERY_NOT_FOUND');
        if (task.revision !== expectedRevision) fail('SCHEDULE_DELIVERY_STALE_REVISION');
        if (task.state === 'cancelled') fail('SCHEDULE_DELIVERY_TASK_CANCELLED');
        if (kind === 'reschedule')
          return {
            operation: kind,
            taskId,
            expectedRevision,
            definition: await bindDefinition(intent.definition)
          };
        if (intent.definition !== undefined) fail('SCHEDULE_DELIVERY_INPUT');
        return { operation: kind, taskId, expectedRevision };
      },
      execute: (draft: Parameters<Store['applyAction']>[0]) => store.applyAction(draft),
      lookup: (draft: Parameters<Store['actionReceipt']>[0]) => store.actionReceipt(draft),
      rejectionCode: (error: unknown) => {
        const code = codeOf(error);
        return code && rejections.has(code) ? code : null;
      }
    }
  });
  const service = {
    workspaceId,
    async reconcileNativeCancellations() {
      if (typeof generator?.cancel !== 'function') return [];
      const results = [];
      for (const occurrence of await store.pendingNativeCancellations(workspaceId)) {
        active.get(occurrence.occurrenceId)?.abort();
        let outcome: Cancellation;
        try {
          outcome = await generator.cancel({ ...occurrence, workspaceId });
        } catch {
          outcome = { status: 'unknown' };
        }
        const saved = readback(
          await store.settleNativeCancellation(workspaceId, occurrence.occurrenceId, outcome),
          'SCHEDULE_DELIVERY_NOT_FOUND'
        );
        results.push({
          occurrenceId: saved.occurrenceId,
          status: saved.preparation.cancelStatus ?? 'unknown'
        });
      }
      return results;
    },
    async prepare({ taskId, limit = 16 }: PrepareOptions = {}) {
      if (typeof generator?.prepare !== 'function') return [];
      await generator.verifyWorkspace?.(workspaceId);
      const results = [];
      if (typeof generator.inspectPreparation === 'function')
        for (const pending of (await store.unsettledPreparations(workspaceId)).slice(0, limit)) {
          let proof;
          try {
            proof = await generator.inspectPreparation({ ...pending, workspaceId });
          } catch {
            continue;
          }
          if (
            proof?.status === 'prepared' ||
            (proof?.status === 'failed' && proof.definite === true)
          ) {
            const code = 'SCHEDULE_DELIVERY_PREPARATION_CONFLICT';
            const token = existingToken(pending.preparation.token, code);
            const saved = readback(
              await store.settlePreparation(workspaceId, pending.occurrenceId, token, proof),
              code
            );
            if (saved.cancelRequested) await service.reconcileNativeCancellations();
            results.push({ occurrenceId: saved.occurrenceId, status: saved.preparation.status });
          }
        }
      const plan = { taskId, limit };
      await store.planNative(workspaceId, plan);
      for (let n = 0; n < limit; n++) {
        const pending = await store.claimPreparation(workspaceId, { taskId });
        if (!pending) break;
        const code = 'SCHEDULE_DELIVERY_PREPARATION_CONFLICT';
        const token = existingToken(pending.preparation.token, code);
        let result: Preparation;
        try {
          result = await generator.prepare({ ...pending, workspaceId });
        } catch {
          result = { status: 'unknown' };
        }
        const saved = readback(
          await store.settlePreparation(workspaceId, pending.occurrenceId, token, result),
          code
        );
        if (saved.cancelRequested) await service.reconcileNativeCancellations();
        results.push({ occurrenceId: saved.occurrenceId, status: saved.preparation.status });
      }
      return results;
    },
    propose: (request: { id: string; intent: unknown; ttlMs?: number }) => {
      id(request?.id);
      return actions.propose(request);
    },
    inspectDraft: (actionId: string) => actions.inspect(actionId),
    async decide(request: Parameters<typeof actions.decide>[0]) {
      const result = await actions.decide(request);
      if (
        result.state === 'executed' &&
        ['pause', 'reschedule', 'cancel'].includes(result.card.operation)
      ) {
        const history = await store.history(workspaceId, result.card.taskId);
        const occurrences: readonly { occurrenceId: string; cancelRequested: boolean }[] =
          history.occurrences;
        for (const occurrence of occurrences)
          if (occurrence.cancelRequested) active.get(occurrence.occurrenceId)?.abort();
        await service.reconcileNativeCancellations();
      }
      if (
        result.state === 'executed' &&
        ['create', 'resume', 'reschedule'].includes(result.card.operation) &&
        typeof generator?.prepare === 'function'
      ) {
        try {
          return {
            ...result,
            nativePreparation: await service.prepare({ taskId: result.card.taskId })
          };
        } catch {
          return { ...result, nativePreparation: [{ status: 'unavailable' }] };
        }
      }
      return result;
    },
    list: () => store.list(workspaceId),
    async inspect(taskId: string) {
      const task = await store.task(workspaceId, taskId);
      if (!task) fail('SCHEDULE_DELIVERY_NOT_FOUND');
      return task;
    },
    async history(taskId: string) {
      await service.inspect(taskId);
      return store.history(workspaceId, taskId);
    },
    async occurrence(occurrenceId: string) {
      const result = await store.occurrence(workspaceId, occurrenceId);
      if (!result) fail('SCHEDULE_DELIVERY_NOT_FOUND');
      return result;
    },
    audit: (options?: Parameters<Store['audit']>[1]) => store.audit(workspaceId, options),
    // The host authenticates mail webhooks before invoking this method. Client
    // research text cannot assert a delivery receipt through the HTTP handler.
    receipt: (event: Parameters<Store['receipt']>[1]) => store.receipt(workspaceId, event),
    async tick({ limit = 16, leaseMs = 300_000, signal }: TickOptions = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) fail('SCHEDULE_DELIVERY_LIMIT');
      if (typeof generator?.generate !== 'function') fail('SCHEDULE_DELIVERY_GENERATOR_REQUIRED');
      if (!signal?.aborted) await generator.verifyWorkspace?.(workspaceId);
      const preparations = signal?.aborted ? [] : await service.prepare({ limit });
      const cancellations = await service.reconcileNativeCancellations();
      const unknown = await store.recover(workspaceId, { leaseMs }),
        reconciled = [];
      for (const occurrence of unknown.slice(0, limit)) {
        if (signal?.aborted) break;
        if (typeof generator.inspect !== 'function') continue;
        let proof;
        try {
          proof = await generator.inspect({ ...occurrence, workspaceId });
        } catch {
          continue;
        }
        if (
          proof?.status === 'generated' ||
          (proof?.status === 'failed' && proof.definite === true)
        ) {
          const code = 'SCHEDULE_DELIVERY_CLAIM_CONFLICT';
          const token = existingToken(occurrence.claimToken, code);
          const saved = readback(
            await store.settleGeneration(workspaceId, occurrence.occurrenceId, token, proof),
            code
          );
          reconciled.push({ occurrenceId: saved.occurrenceId, status: saved.status });
        }
      }
      const materialized = signal?.aborted
        ? { items: [], moreDue: false }
        : await store.materialize(workspaceId, {
            limit: Math.min(256, limit * 4),
            requirePrepared: typeof generator.prepare === 'function'
          });
      const generated = [];
      for (let n = 0; n < limit && !signal?.aborted; n++) {
        const occurrence = await store.claimGeneration(workspaceId);
        if (!occurrence) break;
        const code = 'SCHEDULE_DELIVERY_CLAIM_CONFLICT';
        const token = existingToken(occurrence.claimToken, code);
        const control = new AbortController();
        const abort = () => control.abort();
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) control.abort();
        active.set(occurrence.occurrenceId, control);
        let outcome: Generation;
        try {
          // A cancellation can win while external host controls are resolving.
          // The generator also receives the cancellation signal for native work.
          const current = await store.occurrence(workspaceId, occurrence.occurrenceId);
          if (!current) fail('SCHEDULE_DELIVERY_NOT_FOUND');
          if (current.cancelRequested || control.signal.aborted)
            outcome = { status: 'failed', definite: true, code: 'CANCELLED_BEFORE_GENERATION' };
          else
            outcome = await generator.generate({
              ...occurrence,
              workspaceId,
              schedule: occurrenceSchedule(
                {
                  workspaceId,
                  taskId: occurrence.taskId,
                  revision: occurrence.revision,
                  definition: occurrence.definition
                },
                occurrence.due
              ),
              signal: control.signal
            });
        } catch (error) {
          outcome =
            object(error) && error.definite === true
              ? { status: 'failed', definite: true, code: codeOf(error) ?? 'GENERATION_REJECTED' }
              : { status: 'unknown' };
        } finally {
          active.delete(occurrence.occurrenceId);
          signal?.removeEventListener('abort', abort);
        }
        const saved = readback(
          await store.settleGeneration(
            workspaceId,
            occurrence.occurrenceId,
            token,
            outcome ?? { status: 'unknown' }
          ),
          code
        );
        generated.push({ occurrenceId: saved.occurrenceId, status: saved.status });
      }
      const deliveries = [];
      if (typeof mailTransport === 'function')
        for (const occurrence of await store.pendingMail(workspaceId, limit)) {
          if (signal?.aborted) break;
          let destination;
          try {
            destination = await resolveDestination?.({
              workspaceId,
              taskId: occurrence.taskId,
              occurrenceId: occurrence.occurrenceId,
              stage: 'dispatch'
            });
          } catch {
            destination = null;
          }
          if (
            destination &&
            (!/^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/.test(destination.address ?? '') ||
              destination.address.length > 254)
          )
            destination = null;
          if (signal?.aborted) break;
          const claimed = await store.claimMail(workspaceId, occurrence.occurrenceId, destination);
          if (!claimed) continue;
          let outcome: MailOutcome;
          try {
            if (!destination || !claimed.report || !claimed.delivery)
              fail('SCHEDULE_DELIVERY_ATTEMPT_CONFLICT');
            outcome = mailOutcome(
              await mailTransport({
                to: destination.address,
                subject: claimed.definition.title,
                text: claimed.report.text,
                idempotencyKey: claimed.delivery.idempotencyKey,
                attemptToken: claimed.delivery.attemptToken,
                reportSha256: claimed.report.sha256,
                occurrenceId: claimed.occurrenceId,
                signal
              })
            );
          } catch {
            outcome = { status: 'unknown' };
          }
          const settled = await store.settleMail(
            workspaceId,
            claimed.occurrenceId,
            claimed.delivery.attemptToken,
            outcome
          );
          if (!settled?.delivery) fail('SCHEDULE_DELIVERY_ATTEMPT_CONFLICT');
          deliveries.push({
            occurrenceId: settled.occurrenceId,
            status: settled.delivery.status,
            delivered: settled.delivery.delivered
          });
        }
      if (!signal?.aborted) preparations.push(...(await service.prepare({ limit })));
      return {
        at: clockValue(clock),
        preparations,
        cancellations,
        materialized,
        reconciled,
        generated,
        deliveries,
        interrupted: signal?.aborted === true
      };
    }
  };
  return service;
}
