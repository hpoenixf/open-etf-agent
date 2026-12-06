import { createActionConfirmations } from '../action-confirmation.mjs';
import {
  canonical,
  clockValue,
  fail,
  id,
  normalizeDefinition,
  occurrenceSchedule,
  owner
} from './model.mjs';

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
}) {
  const workspaceId = owner(session);
  id(conversationId);
  const active = new Map();
  const actions = createActionConfirmations({
    directory,
    workspaceId,
    conversationId,
    clock,
    adapter: {
      id: 'scheduled-delivery@1',
      async preview(intent, { createdAt }) {
        if (
          !intent ||
          typeof intent !== 'object' ||
          Array.isArray(intent) ||
          Object.keys(intent).some(
            (key) => !['operation', 'taskId', 'expectedRevision', 'definition'].includes(key)
          )
        )
          fail('SCHEDULE_DELIVERY_INPUT');
        id(intent.taskId);
        if (!['create', 'pause', 'resume', 'reschedule', 'cancel'].includes(intent.operation))
          fail('SCHEDULE_DELIVERY_OPERATION');
        if (intent.operation !== 'create') {
          if (!Number.isSafeInteger(intent.expectedRevision) || intent.expectedRevision < 1)
            fail('SCHEDULE_DELIVERY_STALE_REVISION');
          const task = await store.task(workspaceId, intent.taskId);
          if (!task) fail('SCHEDULE_DELIVERY_NOT_FOUND');
          if (task.revision !== intent.expectedRevision) fail('SCHEDULE_DELIVERY_STALE_REVISION');
          if (task.state === 'cancelled') fail('SCHEDULE_DELIVERY_TASK_CANCELLED');
        } else if (intent.expectedRevision !== undefined) fail('SCHEDULE_DELIVERY_INPUT');
        const card = {
          operation: intent.operation,
          taskId: intent.taskId,
          ...(intent.operation === 'create' ? {} : { expectedRevision: intent.expectedRevision })
        };
        if (['create', 'reschedule'].includes(intent.operation)) {
          const emailBinding =
            intent.definition?.emailEnabled === true && resolveDestination
              ? await resolveDestination({ workspaceId, taskId: intent.taskId, stage: 'preview' })
              : undefined;
          card.definition = normalizeDefinition(intent.definition, {
            now: createdAt,
            timeZone,
            emailBinding
          });
        } else if (intent.definition !== undefined) fail('SCHEDULE_DELIVERY_INPUT');
        return card;
      },
      execute: (draft) => store.applyAction(draft),
      lookup: (draft) => store.actionReceipt(draft),
      rejectionCode: (error) => (rejections.has(error?.code) ? error.code : null)
    }
  });
  const service = {
    workspaceId,
    async reconcileNativeCancellations() {
      if (typeof generator?.cancel !== 'function') return [];
      const results = [];
      for (const occurrence of await store.pendingNativeCancellations(workspaceId)) {
        active.get(occurrence.occurrenceId)?.abort();
        let outcome;
        try {
          outcome = await generator.cancel({ ...occurrence, workspaceId });
        } catch {
          outcome = { status: 'unknown' };
        }
        const saved = await store.settleNativeCancellation(
          workspaceId,
          occurrence.occurrenceId,
          outcome
        );
        results.push({
          occurrenceId: saved.occurrenceId,
          status: saved.preparation.cancelStatus ?? 'unknown'
        });
      }
      return results;
    },
    async prepare({ taskId, limit = 16 } = {}) {
      if (typeof generator?.prepare !== 'function') return [];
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
            const saved = await store.settlePreparation(
              workspaceId,
              pending.occurrenceId,
              pending.preparation.token,
              proof
            );
            if (saved.cancelRequested) await service.reconcileNativeCancellations();
            results.push({ occurrenceId: saved.occurrenceId, status: saved.preparation.status });
          }
        }
      await store.planNative(workspaceId, { taskId, limit });
      for (let n = 0; n < limit; n++) {
        const pending = await store.claimPreparation(workspaceId, { taskId });
        if (!pending) break;
        let result;
        try {
          result = await generator.prepare({ ...pending, workspaceId });
        } catch {
          result = { status: 'unknown' };
        }
        const saved = await store.settlePreparation(
          workspaceId,
          pending.occurrenceId,
          pending.preparation.token,
          result
        );
        if (saved.cancelRequested) await service.reconcileNativeCancellations();
        results.push({ occurrenceId: saved.occurrenceId, status: saved.preparation.status });
      }
      return results;
    },
    propose: (request) => {
      id(request?.id);
      return actions.propose(request);
    },
    inspectDraft: (actionId) => actions.inspect(actionId),
    async decide(request) {
      const result = await actions.decide(request);
      if (
        result.state === 'executed' &&
        ['pause', 'reschedule', 'cancel'].includes(result.card.operation)
      ) {
        const history = await store.history(workspaceId, result.card.taskId);
        for (const occurrence of history.occurrences.filter((x) => x.cancelRequested))
          active.get(occurrence.occurrenceId)?.abort();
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
    async inspect(taskId) {
      const task = await store.task(workspaceId, taskId);
      if (!task) fail('SCHEDULE_DELIVERY_NOT_FOUND');
      return task;
    },
    async history(taskId) {
      await service.inspect(taskId);
      return store.history(workspaceId, taskId);
    },
    async occurrence(occurrenceId) {
      const result = await store.occurrence(workspaceId, occurrenceId);
      if (!result) fail('SCHEDULE_DELIVERY_NOT_FOUND');
      return result;
    },
    audit: (options) => store.audit(workspaceId, options),
    // The host authenticates mail webhooks before invoking this method. Client
    // research text cannot assert a delivery receipt through the HTTP handler.
    receipt: (event) => store.receipt(workspaceId, event),
    async tick({ limit = 16, leaseMs = 300_000, signal } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) fail('SCHEDULE_DELIVERY_LIMIT');
      if (typeof generator?.generate !== 'function') fail('SCHEDULE_DELIVERY_GENERATOR_REQUIRED');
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
          const saved = await store.settleGeneration(
            workspaceId,
            occurrence.occurrenceId,
            occurrence.claimToken,
            proof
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
        const control = new AbortController();
        const abort = () => control.abort();
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) control.abort();
        active.set(occurrence.occurrenceId, control);
        let outcome;
        try {
          // A cancellation can win while external host controls are resolving.
          // The generator also receives the cancellation signal for native work.
          const current = await store.occurrence(workspaceId, occurrence.occurrenceId);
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
            error?.definite === true
              ? { status: 'failed', definite: true, code: error.code ?? 'GENERATION_REJECTED' }
              : { status: 'unknown' };
        } finally {
          active.delete(occurrence.occurrenceId);
          signal?.removeEventListener('abort', abort);
        }
        const saved = await store.settleGeneration(
          workspaceId,
          occurrence.occurrenceId,
          occurrence.claimToken,
          outcome ?? { status: 'unknown' }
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
          let outcome;
          try {
            outcome = await mailTransport({
              to: destination.address,
              subject: claimed.definition.title,
              text: claimed.report.text,
              idempotencyKey: claimed.delivery.idempotencyKey,
              attemptToken: claimed.delivery.attemptToken,
              reportSha256: claimed.report.sha256,
              occurrenceId: claimed.occurrenceId,
              signal
            });
          } catch {
            outcome = { status: 'unknown' };
          }
          const settled = await store.settleMail(
            workspaceId,
            claimed.occurrenceId,
            claimed.delivery.attemptToken,
            outcome
          );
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
