import { randomUUID } from 'node:crypto';
import {
  after,
  canonical,
  clockValue,
  fail as reject,
  hash,
  id,
  occurrenceIdentity,
  publicTask as projectTask,
  publicOccurrence as projectOccurrence,
  verifiedReport as verifyReport
} from './model.mjs';

import type { PoolClient } from 'pg';
import type {
  StoreOptions,
  Task,
  ActionResult,
  Draft,
  Report,
  Destination,
  Delivery,
  DeliveryState,
  Occurrence,
  Generation,
  Preparation,
  Cancellation,
  MailOutcome,
  ReceiptEvent,
  MailAttempt,
  TaskRow,
  RevisionRow,
  ActionRow,
  OccurrenceRow,
  DeliveryRow,
  AuditRow
} from './store-contracts.mts';

const fail: (code: string) => never = reject;
const publicTask = (row: TaskRow): Task => projectTask(row);
const projectOptional = (row: TaskRow | undefined): Task | undefined => row && publicTask(row);
const publicOccurrence = (row: OccurrenceRow): Occurrence =>
  projectOccurrence(row) ?? fail('SCHEDULE_DELIVERY_NOT_FOUND');
const verifiedReport = (
  report: Report,
  runId: string,
  record: Occurrence & { workspaceId: string }
): Report => verifyReport(report, runId, record);

// The queue owns schedules and receipts. Native Session/Admission still own
// research execution. Never perform model, filesystem or mail I/O inside a tx.
export function createDeliveryStore(options: StoreOptions): ReturnType<typeof openStore>;
export function createDeliveryStore(options?: StoreOptions) {
  if (typeof options?.pool?.connect !== 'function') fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
  return openStore(options);
}
function openStore({
  pool,
  namespace = 'schedule_delivery',
  clock = Date.now,
  existingSchemaTablePrefix
}: StoreOptions) {
  const inExistingSchema = existingSchemaTablePrefix !== undefined;
  if (
    typeof namespace !== 'string' ||
    !/^[a-z][a-z0-9_]{0,47}$/.test(namespace) ||
    (inExistingSchema &&
      (typeof existingSchemaTablePrefix !== 'string' ||
        !/^sd_[a-f0-9]{24}_$/.test(existingSchemaTablePrefix)))
  )
    fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
  const prefix = existingSchemaTablePrefix ?? '';
  const keyspace = inExistingSchema ? [namespace, prefix] : namespace;
  const table = (name: string) => '"' + namespace + '"."' + prefix + name + '"';
  const now = (): number => clockValue(clock);
  async function tx<T>(
    workspace: string,
    fn: (db: PoolClient, time: number) => Promise<T>
  ): Promise<T> {
    id(workspace);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = Buffer.from(hash([keyspace, workspace]).slice(0, 16), 'hex')
        .readBigInt64BE()
        .toString();
      await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lock]);
      const result = await fn(client, now());
      await client.query('COMMIT');
      return result;
    } catch (error) {
      // COMMIT acknowledgement loss is not proof of rollback. The action or
      // occurrence receipt must be read after reopening; never replay SQL here.
      try {
        await client.query('ROLLBACK');
      } catch {
        /* retain original failure */
      }
      throw error;
    } finally {
      client.release();
    }
  }
  async function audit(
    db: PoolClient,
    workspace: string,
    kind: string,
    item: string,
    time: number,
    detail: Record<string, unknown>
  ) {
    await db.query(
      `INSERT INTO ${table('audit')}(workspace_id, kind, item_id, at_ms, detail) VALUES($1,$2,$3,$4,$5)`,
      [workspace, kind, item, time, detail]
    );
  }
  const taskQuery = `SELECT * FROM ${table('tasks')} WHERE workspace_id=$1 AND task_id=$2`;
  const occurrenceQuery = `SELECT o.*, d.body AS delivery FROM ${table('occurrences')} o LEFT JOIN ${table('deliveries')} d USING(workspace_id, occurrence_id) WHERE o.workspace_id=$1 AND o.occurrence_id=$2`;
  async function readOccurrence(
    db: PoolClient,
    workspace: string,
    occurrenceId: string
  ): Promise<Occurrence | null> {
    const row = (await db.query<OccurrenceRow>(occurrenceQuery, [workspace, occurrenceId])).rows[0];
    return row ? publicOccurrence(row) : null;
  }
  async function setDelivery(
    db: PoolClient,
    workspace: string,
    occurrenceId: string,
    body: Delivery
  ) {
    await db.query(
      `UPDATE ${table('deliveries')} SET body=$3 WHERE workspace_id=$1 AND occurrence_id=$2`,
      [workspace, occurrenceId, body]
    );
  }
  async function revision(
    db: PoolClient,
    workspace: string,
    task: Task,
    actionId: string,
    time: number
  ) {
    await db.query(
      `INSERT INTO ${table('revisions')}(workspace_id,task_id,revision,definition,state,next_due,action_id,at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        workspace,
        task.taskId,
        task.revision,
        task.definition,
        task.state,
        task.nextDue,
        actionId,
        time
      ]
    );
  }
  const store = {
    async initialize() {
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock($1::bigint)', [
          Buffer.from(hash(keyspace).slice(0, 16), 'hex').readBigInt64BE().toString()
        ]);
        if (!inExistingSchema) await db.query(`CREATE SCHEMA IF NOT EXISTS "${namespace}"`);
        await db.query(`CREATE TABLE IF NOT EXISTS ${table('schema_version')}(version integer PRIMARY KEY CHECK(version=1));
          INSERT INTO ${table('schema_version')}(version) VALUES(1) ON CONFLICT DO NOTHING;
          CREATE TABLE IF NOT EXISTS ${table('tasks')}(
            workspace_id text NOT NULL, task_id text NOT NULL, revision integer NOT NULL CHECK(revision>0),
            state text NOT NULL CHECK(state IN ('active','paused','cancelled')), definition jsonb NOT NULL,
            next_due bigint, created_at bigint NOT NULL, updated_at bigint NOT NULL, PRIMARY KEY(workspace_id,task_id));
          CREATE TABLE IF NOT EXISTS ${table('revisions')}(
            workspace_id text NOT NULL,task_id text NOT NULL,revision integer NOT NULL,definition jsonb NOT NULL,
            state text NOT NULL,next_due bigint,action_id text NOT NULL,at_ms bigint NOT NULL,PRIMARY KEY(workspace_id,task_id,revision));
          CREATE TABLE IF NOT EXISTS ${table('actions')}(
            workspace_id text NOT NULL,conversation_id text NOT NULL,action_id text NOT NULL,revision_hash text NOT NULL,
            request_hash text NOT NULL,result jsonb NOT NULL,at_ms bigint NOT NULL,PRIMARY KEY(workspace_id,conversation_id,action_id));
          CREATE TABLE IF NOT EXISTS ${table('occurrences')}(
            workspace_id text NOT NULL,occurrence_id text NOT NULL,task_id text NOT NULL,revision integer NOT NULL,
            due bigint NOT NULL,run_id text NOT NULL,definition jsonb NOT NULL,status text NOT NULL,
            claim_token text,claimed_at bigint,generation_code text,report jsonb,preparation jsonb NOT NULL DEFAULT '{"status":"not-required"}',cancel_requested boolean NOT NULL DEFAULT false,
            PRIMARY KEY(workspace_id,occurrence_id),UNIQUE(workspace_id,task_id,revision,due));
          ALTER TABLE ${table('occurrences')} ADD COLUMN IF NOT EXISTS preparation jsonb NOT NULL DEFAULT '{"status":"not-required"}';
          CREATE INDEX IF NOT EXISTS "${prefix}sd_occurrence_state" ON ${table('occurrences')}(workspace_id,status,due);
          CREATE TABLE IF NOT EXISTS ${table('deliveries')}(
            workspace_id text NOT NULL,occurrence_id text NOT NULL,body jsonb NOT NULL,PRIMARY KEY(workspace_id,occurrence_id),
            FOREIGN KEY(workspace_id,occurrence_id) REFERENCES ${table('occurrences')}(workspace_id,occurrence_id));
          CREATE TABLE IF NOT EXISTS ${table('events')}(
            workspace_id text NOT NULL,event_id text NOT NULL,occurrence_id text NOT NULL,event_hash text NOT NULL,
            event jsonb NOT NULL,at_ms bigint NOT NULL,PRIMARY KEY(workspace_id,event_id));
          CREATE TABLE IF NOT EXISTS ${table('audit')}(
            sequence bigserial PRIMARY KEY,workspace_id text NOT NULL,kind text NOT NULL,item_id text NOT NULL,at_ms bigint NOT NULL,detail jsonb NOT NULL);`);
        await db.query('COMMIT');
      } catch (error) {
        try {
          await db.query('ROLLBACK');
        } catch {}
        throw error;
      } finally {
        db.release();
      }
    },
    async task(workspace: string, taskId: string) {
      id(taskId);
      return tx(workspace, async (db) =>
        projectOptional((await db.query<TaskRow>(taskQuery, [workspace, taskId])).rows[0])
      );
    },
    async list(workspace: string) {
      return tx(workspace, async (db) =>
        (
          await db.query<TaskRow>(
            `SELECT * FROM ${table('tasks')} WHERE workspace_id=$1 ORDER BY created_at,task_id`,
            [workspace]
          )
        ).rows.map(publicTask)
      );
    },
    async history(workspace: string, taskId: string) {
      id(taskId);
      return tx(workspace, async (db) => ({
        revisions: (
          await db.query<RevisionRow>(
            `SELECT revision,definition,state,next_due,at_ms,action_id FROM ${table('revisions')} WHERE workspace_id=$1 AND task_id=$2 ORDER BY revision`,
            [workspace, taskId]
          )
        ).rows,
        occurrences: (
          await db.query<OccurrenceRow>(
            `SELECT o.*,d.body AS delivery FROM ${table('occurrences')} o LEFT JOIN ${table('deliveries')} d USING(workspace_id,occurrence_id) WHERE o.workspace_id=$1 AND o.task_id=$2 ORDER BY due,revision`,
            [workspace, taskId]
          )
        ).rows.map(publicOccurrence)
      }));
    },
    async occurrence(workspace: string, occurrenceId: string) {
      id(occurrenceId);
      return tx(workspace, (db) => readOccurrence(db, workspace, occurrenceId));
    },
    async actionReceipt(draft: Draft) {
      return tx(draft.workspaceId, async (db) => {
        const row = (
          await db.query<ActionRow>(
            `SELECT * FROM ${table('actions')} WHERE workspace_id=$1 AND conversation_id=$2 AND action_id=$3`,
            [draft.workspaceId, draft.conversationId, draft.id]
          )
        ).rows[0];
        if (!row) return null;
        if (row.revision_hash !== draft.revision || row.request_hash !== hash(draft.card))
          fail('SCHEDULE_DELIVERY_ACTION_CONFLICT');
        return { revision: draft.revision, result: row.result };
      });
    },
    async applyAction(draft: Draft): Promise<ActionResult> {
      const workspace = draft.workspaceId,
        card = draft.card;
      return tx(workspace, async (db, time) => {
        const prior = (
          await db.query<ActionRow>(
            `SELECT * FROM ${table('actions')} WHERE workspace_id=$1 AND conversation_id=$2 AND action_id=$3`,
            [workspace, draft.conversationId, draft.id]
          )
        ).rows[0];
        if (prior) {
          if (prior.revision_hash !== draft.revision || prior.request_hash !== hash(card))
            fail('SCHEDULE_DELIVERY_ACTION_CONFLICT');
          return prior.result;
        }
        id(card.taskId);
        let task = projectOptional(
          (await db.query<TaskRow>(taskQuery, [workspace, card.taskId])).rows[0]
        );
        if (card.operation === 'create') {
          if (task) fail('SCHEDULE_DELIVERY_TASK_EXISTS');
          if (card.definition.timing.firstAt <= time) fail('SCHEDULE_DELIVERY_FUTURE_REQUIRED');
          task = {
            workspaceId: workspace,
            taskId: card.taskId,
            revision: 1,
            state: 'active',
            definition: card.definition,
            nextDue: card.definition.timing.firstAt,
            createdAt: time,
            updatedAt: time
          };
          await db.query(
            `INSERT INTO ${table('tasks')}(workspace_id,task_id,revision,state,definition,next_due,created_at,updated_at) VALUES($1,$2,1,'active',$3,$4,$5,$5)`,
            [workspace, task.taskId, task.definition, task.nextDue, time]
          );
        } else {
          if (!task) fail('SCHEDULE_DELIVERY_NOT_FOUND');
          if (task.revision !== card.expectedRevision) fail('SCHEDULE_DELIVERY_STALE_REVISION');
          if (task.state === 'cancelled') fail('SCHEDULE_DELIVERY_TASK_CANCELLED');
          if (card.operation === 'pause') {
            if (task.state !== 'active') fail('SCHEDULE_DELIVERY_STATE');
            task.state = 'paused';
          } else if (card.operation === 'resume') {
            if (task.state !== 'paused') fail('SCHEDULE_DELIVERY_STATE');
            task.state = 'active';
            const oldDue = task.nextDue;
            task.nextDue = after(task.definition.timing, time);
            await audit(db, workspace, 'paused-window', task.taskId, time, {
              from: oldDue,
              through: time,
              nextDue: task.nextDue
            });
          } else if (card.operation === 'reschedule') {
            if (card.definition.timing.firstAt <= time) fail('SCHEDULE_DELIVERY_FUTURE_REQUIRED');
            task.definition = card.definition;
            task.nextDue = task.definition.timing.firstAt;
          } else if (card.operation === 'cancel') {
            task.state = 'cancelled';
            task.nextDue = null;
          } else fail('SCHEDULE_DELIVERY_OPERATION');
          task.revision++;
          task.updatedAt = time;
          await db.query(
            `UPDATE ${table('tasks')} SET revision=$3,state=$4,definition=$5,next_due=$6,updated_at=$7 WHERE workspace_id=$1 AND task_id=$2`,
            [workspace, task.taskId, task.revision, task.state, task.definition, task.nextDue, time]
          );
          // A new revision never rewrites an old run or report. Pending work is
          // suppressed; an external attempt remains visible with cancellation.
          await db.query(
            `UPDATE ${table('occurrences')} SET cancel_requested=true,status=CASE WHEN status IN ('queued','scheduled') THEN 'cancelled' ELSE status END WHERE workspace_id=$1 AND task_id=$2 AND status NOT IN ('missed','cancelled','generation_failed')`,
            [workspace, task.taskId]
          );
          const pending = (
            await db.query<DeliveryRow>(
              `SELECT d.occurrence_id,d.body FROM ${table('deliveries')} d JOIN ${table('occurrences')} o USING(workspace_id,occurrence_id) WHERE d.workspace_id=$1 AND o.task_id=$2 AND d.body->>'status'='pending'`,
              [workspace, task.taskId]
            )
          ).rows;
          for (const row of pending)
            await setDelivery(db, workspace, row.occurrence_id, {
              ...row.body,
              status: 'cancelled',
              updatedAt: time
            });
        }
        await revision(db, workspace, task, draft.id, time);
        const result = {
          taskId: task.taskId,
          revision: task.revision,
          state: task.state,
          nextDue: task.nextDue
        };
        await db.query(
          `INSERT INTO ${table('actions')}(workspace_id,conversation_id,action_id,revision_hash,request_hash,result,at_ms) VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [workspace, draft.conversationId, draft.id, draft.revision, hash(card), result, time]
        );
        await audit(db, workspace, 'task-' + card.operation, task.taskId, time, {
          revision: task.revision,
          actionId: draft.id
        });
        return result;
      });
    },
    async pendingNativeCancellations(workspace: string) {
      return tx(workspace, async (db) =>
        (
          await db.query<OccurrenceRow>(
            `SELECT o.*,d.body AS delivery FROM ${table('occurrences')} o LEFT JOIN ${table('deliveries')} d USING(workspace_id,occurrence_id) WHERE o.workspace_id=$1 AND o.cancel_requested=true AND o.status IN ('cancelled','generating','generation_unknown') AND o.preparation->>'status' IN ('preparing','prepared','unknown') AND COALESCE(o.preparation->>'cancelStatus','unknown') NOT IN ('cancelled','terminal') ORDER BY o.due LIMIT 64`,
            [workspace]
          )
        ).rows.map(publicOccurrence)
      );
    },
    async settleNativeCancellation(workspace: string, occurrenceId: string, outcome: Cancellation) {
      return tx(workspace, async (db, time) => {
        const record = await readOccurrence(db, workspace, occurrenceId);
        if (!record?.cancelRequested) return record;
        const status = ['cancelled', 'terminal'].includes(outcome?.status)
          ? outcome.status
          : 'unknown';
        if (
          ['cancelled', 'terminal'].includes(record.preparation.cancelStatus ?? '') ||
          record.preparation.cancelStatus === status
        )
          return record;
        await db.query(
          `UPDATE ${table('occurrences')} SET preparation=$3 WHERE workspace_id=$1 AND occurrence_id=$2`,
          [
            workspace,
            occurrenceId,
            { ...record.preparation, cancelStatus: status, cancelCheckedAt: time }
          ]
        );
        await audit(db, workspace, 'native-cancellation-' + status, occurrenceId, time, {});
        return readOccurrence(db, workspace, occurrenceId);
      });
    },
    async planNative(
      workspace: string,
      { taskId, limit = 64 }: { taskId?: string; limit?: number } = {}
    ) {
      return tx(workspace, async (db, time) => {
        const tasks = (
          await db.query<TaskRow>(
            `SELECT t.* FROM ${table('tasks')} t WHERE t.workspace_id=$1 AND t.state='active' AND t.next_due>$2 AND ($3::text IS NULL OR t.task_id=$3) AND NOT EXISTS (SELECT 1 FROM ${table('occurrences')} o WHERE o.workspace_id=t.workspace_id AND o.task_id=t.task_id AND o.revision=t.revision AND o.due=t.next_due) ORDER BY t.next_due,t.task_id LIMIT $4`,
            [workspace, time, taskId ?? null, limit]
          )
        ).rows.map(publicTask);
        const planned = [];
        for (const task of tasks) {
          // The strictly-later SQL predicate excludes NULL due dates.
          if (task.nextDue === null) fail('SCHEDULE_DELIVERY_STATE');
          const { occurrenceId, runId } = occurrenceIdentity(task, task.nextDue);
          const inserted = await db.query(
            `INSERT INTO ${table('occurrences')}(workspace_id,occurrence_id,task_id,revision,due,run_id,definition,status,preparation) VALUES($1,$2,$3,$4,$5,$6,$7,'scheduled',$8) ON CONFLICT DO NOTHING RETURNING occurrence_id`,
            [
              workspace,
              occurrenceId,
              task.taskId,
              task.revision,
              task.nextDue,
              runId,
              task.definition,
              { status: 'pending' }
            ]
          );
          if (inserted.rowCount) {
            await db.query(
              `INSERT INTO ${table('deliveries')}(workspace_id,occurrence_id,body) VALUES($1,$2,$3)`,
              [
                workspace,
                occurrenceId,
                {
                  status: task.definition.email.enabled ? 'pending' : 'off',
                  attempt: 0,
                  dispatched: false,
                  createdAt: time,
                  updatedAt: time
                }
              ]
            );
            await audit(db, workspace, 'native-schedule-planned', occurrenceId, time, {
              due: task.nextDue,
              taskId: task.taskId,
              revision: task.revision
            });
          }
          planned.push(occurrenceId);
        }
        return planned;
      });
    },
    async claimPreparation(workspace: string, { taskId }: { taskId?: string } = {}) {
      return tx(workspace, async (db, time) => {
        const row = (
          await db.query<OccurrenceRow>(
            `SELECT o.* FROM ${table('occurrences')} o JOIN ${table('tasks')} t USING(workspace_id,task_id) WHERE o.workspace_id=$1 AND o.status='scheduled' AND o.cancel_requested=false AND o.preparation->>'status'='pending' AND o.due>$2 AND t.state='active' AND t.revision=o.revision AND ($3::text IS NULL OR o.task_id=$3) ORDER BY o.due,o.occurrence_id LIMIT 1`,
            [workspace, time, taskId ?? null]
          )
        ).rows[0];
        if (!row) return null;
        const preparation = { status: 'preparing', token: randomUUID(), startedAt: time };
        await db.query(
          `UPDATE ${table('occurrences')} SET preparation=$3 WHERE workspace_id=$1 AND occurrence_id=$2`,
          [workspace, row.occurrence_id, preparation]
        );
        return readOccurrence(db, workspace, row.occurrence_id);
      });
    },
    async unsettledPreparations(workspace: string) {
      return tx(workspace, async (db) =>
        (
          await db.query<OccurrenceRow>(
            `SELECT o.*,d.body AS delivery FROM ${table('occurrences')} o LEFT JOIN ${table('deliveries')} d USING(workspace_id,occurrence_id) WHERE o.workspace_id=$1 AND o.preparation->>'status' IN ('preparing','unknown') ORDER BY o.due LIMIT 64`,
            [workspace]
          )
        ).rows.map(publicOccurrence)
      );
    },
    async settlePreparation(
      workspace: string,
      occurrenceId: string,
      token: string,
      outcome: Preparation
    ) {
      return tx(workspace, async (db, time) => {
        const record = await readOccurrence(db, workspace, occurrenceId),
          before = record?.preparation;
        if (!record || !before || before.token !== token)
          fail('SCHEDULE_DELIVERY_PREPARATION_CONFLICT');
        if (before.status === 'prepared') return record;
        let status = 'unknown',
          receipt = null,
          code = null;
        if (outcome?.status === 'prepared') {
          if (
            outcome.receipt?.runId !== record.runId ||
            outcome.receipt?.scheduledAt !== new Date(record.due).toISOString()
          )
            fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
          status = 'prepared';
          receipt = outcome.receipt;
        } else if (outcome?.status === 'failed' && outcome.definite === true) {
          status = 'failed';
          code = outcome.code ?? 'NATIVE_SCHEDULE_REJECTED';
        }
        await db.query(
          `UPDATE ${table('occurrences')} SET preparation=$3 WHERE workspace_id=$1 AND occurrence_id=$2`,
          [workspace, occurrenceId, { ...before, status, receipt, code, updatedAt: time }]
        );
        await audit(db, workspace, 'native-schedule-' + status, occurrenceId, time, {
          token,
          code
        });
        return readOccurrence(db, workspace, occurrenceId);
      });
    },
    async materialize(
      workspace: string,
      { limit = 64, requirePrepared = false }: { limit?: number; requirePrepared?: boolean } = {}
    ) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) fail('SCHEDULE_DELIVERY_LIMIT');
      return tx(workspace, async (db, time) => {
        const tasks = (
          await db.query<TaskRow>(
            `SELECT * FROM ${table('tasks')} WHERE workspace_id=$1 AND state='active' AND next_due<=$2 ORDER BY next_due,task_id`,
            [workspace, time]
          )
        ).rows.map(publicTask);
        const items = [];
        for (const task of tasks) {
          while (task.nextDue !== null && task.nextDue <= time && items.length < limit) {
            const due = task.nextDue,
              { occurrenceId, runId } = occurrenceIdentity(task, due);
            const existing = await readOccurrence(db, workspace, occurrenceId);
            const prepared = !requirePrepared || existing?.preparation.status === 'prepared';
            const status =
              time >= due + task.definition.maxLatenessMs
                ? 'missed'
                : prepared
                  ? 'queued'
                  : 'generation_failed';
            await db.query(
              `INSERT INTO ${table('occurrences')}(workspace_id,occurrence_id,task_id,revision,due,run_id,definition,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
              [
                workspace,
                occurrenceId,
                task.taskId,
                task.revision,
                due,
                runId,
                task.definition,
                status
              ]
            );
            if (existing?.status === 'scheduled')
              await db.query(
                `UPDATE ${table('occurrences')} SET status=$3,generation_code=$4 WHERE workspace_id=$1 AND occurrence_id=$2`,
                [
                  workspace,
                  occurrenceId,
                  status,
                  status === 'generation_failed' ? 'NATIVE_SCHEDULE_NOT_PREPARED' : null
                ]
              );
            else if (status === 'generation_failed')
              await db.query(
                `UPDATE ${table('occurrences')} SET generation_code='NATIVE_SCHEDULE_NOT_PREPARED' WHERE workspace_id=$1 AND occurrence_id=$2`,
                [workspace, occurrenceId]
              );
            const delivery: Delivery = {
              status:
                status === 'missed' || status === 'generation_failed'
                  ? 'cancelled'
                  : task.definition.email.enabled
                    ? 'pending'
                    : 'off',
              attempt: 0,
              dispatched: false,
              createdAt: time,
              updatedAt: time
            };
            await db.query(
              `INSERT INTO ${table('deliveries')}(workspace_id,occurrence_id,body) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
              [workspace, occurrenceId, delivery]
            );
            if (existing && ['missed', 'generation_failed'].includes(status))
              await setDelivery(db, workspace, occurrenceId, {
                ...(existing.delivery ?? delivery),
                status: 'cancelled',
                updatedAt: time
              });
            await audit(db, workspace, 'occurrence-' + status, occurrenceId, time, {
              due,
              taskId: task.taskId,
              revision: task.revision
            });
            items.push({ occurrenceId, status, due });
            task.nextDue = after(task.definition.timing, due);
          }
          await db.query(
            `UPDATE ${table('tasks')} SET next_due=$3 WHERE workspace_id=$1 AND task_id=$2`,
            [workspace, task.taskId, task.nextDue]
          );
          if (items.length === limit) break;
        }
        const moreDue = Boolean(
          (
            await db.query(
              `SELECT 1 FROM ${table('tasks')} WHERE workspace_id=$1 AND state='active' AND next_due<=$2 LIMIT 1`,
              [workspace, time]
            )
          ).rows.length
        );
        return { items, moreDue };
      });
    },
    async claimGeneration(workspace: string) {
      return tx(workspace, async (db, time) => {
        const rows = (
          await db.query<OccurrenceRow>(
            `SELECT * FROM ${table('occurrences')} WHERE workspace_id=$1 AND status='queued' ORDER BY due,occurrence_id`,
            [workspace]
          )
        ).rows;
        for (const row of rows) {
          const task = projectOptional(
            (await db.query<TaskRow>(taskQuery, [workspace, row.task_id])).rows[0]
          );
          if (row.cancel_requested || task?.state !== 'active' || task.revision !== row.revision) {
            await db.query(
              `UPDATE ${table('occurrences')} SET status='cancelled',cancel_requested=true WHERE workspace_id=$1 AND occurrence_id=$2`,
              [workspace, row.occurrence_id]
            );
            continue;
          }
          if (time >= Number(row.due) + row.definition.maxLatenessMs) {
            await db.query(
              `UPDATE ${table('occurrences')} SET status='missed' WHERE workspace_id=$1 AND occurrence_id=$2`,
              [workspace, row.occurrence_id]
            );
            await setDelivery(db, workspace, row.occurrence_id, {
              status: 'cancelled',
              attempt: 0,
              dispatched: false,
              updatedAt: time
            });
            continue;
          }
          const token = randomUUID();
          await db.query(
            `UPDATE ${table('occurrences')} SET status='generating',claim_token=$3,claimed_at=$4 WHERE workspace_id=$1 AND occurrence_id=$2`,
            [workspace, row.occurrence_id, token, time]
          );
          await audit(db, workspace, 'generation-intent', row.occurrence_id, time, {
            claimToken: token,
            runId: row.run_id
          });
          return readOccurrence(db, workspace, row.occurrence_id);
        }
        return null;
      });
    },
    async settleGeneration(
      workspace: string,
      occurrenceId: string,
      token: string,
      outcome: Generation
    ) {
      return tx(workspace, async (db, time) => {
        const record = await readOccurrence(db, workspace, occurrenceId);
        if (!record || record.claimToken !== token) fail('SCHEDULE_DELIVERY_CLAIM_CONFLICT');
        if (record.status === 'generated') {
          if (
            outcome.status === 'generated' &&
            canonical(record.report) ===
              canonical(
                verifiedReport(outcome.report, record.runId, { ...record, workspaceId: workspace })
              )
          )
            return record;
          fail('SCHEDULE_DELIVERY_GENERATION_CONFLICT');
        }
        if (!['generating', 'generation_unknown'].includes(record.status)) return record;
        let status,
          report = null,
          code = null;
        if (outcome.status === 'generated') {
          status = 'generated';
          report = verifiedReport(outcome.report, record.runId, {
            ...record,
            workspaceId: workspace
          });
        } else if (outcome.status === 'failed' && outcome.definite === true) {
          status = 'generation_failed';
          code = outcome.code ?? 'GENERATION_REJECTED';
        } else {
          status = 'generation_unknown';
          code = 'GENERATION_OUTCOME_UNKNOWN';
        }
        await db.query(
          `UPDATE ${table('occurrences')} SET status=$3,report=$4,generation_code=$5 WHERE workspace_id=$1 AND occurrence_id=$2`,
          [workspace, occurrenceId, status, report, code]
        );
        if (status !== 'generated' || record.cancelRequested) {
          if (record.delivery?.status === 'pending')
            await setDelivery(db, workspace, occurrenceId, {
              ...record.delivery,
              status: record.cancelRequested ? 'cancelled' : 'blocked',
              updatedAt: time
            });
        } else if (record.delivery?.status === 'blocked')
          await setDelivery(db, workspace, occurrenceId, {
            ...record.delivery,
            status: 'pending',
            updatedAt: time
          });
        await audit(db, workspace, status, occurrenceId, time, {
          claimToken: token,
          reportSha256: report?.sha256 ?? null,
          code
        });
        return readOccurrence(db, workspace, occurrenceId);
      });
    },
    async recover(workspace: string, { leaseMs = 300_000 } = {}) {
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) fail('SCHEDULE_DELIVERY_LEASE');
      return tx(workspace, async (db, time) => {
        const stale = (
          await db.query<{ occurrence_id: string }>(
            `SELECT occurrence_id FROM ${table('occurrences')} WHERE workspace_id=$1 AND status='generating' AND claimed_at<=$2`,
            [workspace, time - leaseMs]
          )
        ).rows;
        for (const row of stale) {
          await db.query(
            `UPDATE ${table('occurrences')} SET status='generation_unknown',generation_code='GENERATION_OUTCOME_UNKNOWN' WHERE workspace_id=$1 AND occurrence_id=$2`,
            [workspace, row.occurrence_id]
          );
          const staleRecord = await readOccurrence(db, workspace, row.occurrence_id);
          if (!staleRecord) fail('SCHEDULE_DELIVERY_NOT_FOUND');
          if (staleRecord.delivery?.status === 'pending')
            await setDelivery(db, workspace, row.occurrence_id, {
              ...staleRecord.delivery,
              status: staleRecord.cancelRequested ? 'cancelled' : 'blocked',
              updatedAt: time
            });
          await audit(db, workspace, 'generation-lease-expired', row.occurrence_id, time, {});
        }
        const deliveries = (
          await db.query<DeliveryRow<MailAttempt>>(
            `SELECT occurrence_id,body FROM ${table('deliveries')} WHERE workspace_id=$1 AND body->>'status'='dispatching'`,
            [workspace]
          )
        ).rows;
        for (const row of deliveries)
          if (row.body.attemptedAt <= time - leaseMs) {
            await setDelivery(db, workspace, row.occurrence_id, {
              ...row.body,
              status: 'delivery_unknown',
              updatedAt: time
            });
            await audit(db, workspace, 'delivery-lease-expired', row.occurrence_id, time, {
              attemptToken: row.body.attemptToken
            });
          }
        return (
          await db.query<OccurrenceRow>(
            `SELECT o.*,d.body AS delivery FROM ${table('occurrences')} o LEFT JOIN ${table('deliveries')} d USING(workspace_id,occurrence_id) WHERE o.workspace_id=$1 AND o.status='generation_unknown' ORDER BY o.due`,
            [workspace]
          )
        ).rows.map(publicOccurrence);
      });
    },
    async pendingMail(workspace: string, limit = 16) {
      return tx(workspace, async (db) =>
        (
          await db.query<OccurrenceRow>(
            `SELECT o.*,d.body AS delivery FROM ${table('occurrences')} o JOIN ${table('deliveries')} d USING(workspace_id,occurrence_id) WHERE o.workspace_id=$1 AND o.status='generated' AND o.cancel_requested=false AND d.body->>'status'='pending' ORDER BY o.due LIMIT $2`,
            [workspace, limit]
          )
        ).rows.map(publicOccurrence)
      );
    },
    async claimMail(
      workspace: string,
      occurrenceId: string,
      binding: Destination | null | undefined
    ) {
      return tx(workspace, async (db, time) => {
        const record = await readOccurrence(db, workspace, occurrenceId);
        if (
          !record ||
          record.status !== 'generated' ||
          record.cancelRequested ||
          record.delivery?.status !== 'pending'
        )
          return null;
        const task = projectOptional(
          (await db.query<TaskRow>(taskQuery, [workspace, record.taskId])).rows[0]
        );
        if (task?.state !== 'active' || task.revision !== record.revision) {
          await setDelivery(db, workspace, occurrenceId, {
            ...record.delivery,
            status: 'cancelled',
            updatedAt: time
          });
          return null;
        }
        const email = record.definition.email;
        if (
          binding?.enabled !== true ||
          binding.verified !== true ||
          binding.recipientRef !== email.recipientRef ||
          binding.revision !== email.revision
        ) {
          await setDelivery(db, workspace, occurrenceId, {
            ...record.delivery,
            status: 'failed',
            code: 'DESTINATION_NOT_CONFIRMED',
            dispatched: false,
            updatedAt: time
          });
          await audit(db, workspace, 'delivery-blocked', occurrenceId, time, {
            code: 'DESTINATION_NOT_CONFIRMED'
          });
          return null;
        }
        if (!record.report) fail('SCHEDULE_DELIVERY_REPORT_INVALID');
        const attemptToken = randomUUID(),
          idempotencyKey = hash([workspace, occurrenceId, record.report.sha256, email]);
        const body: MailAttempt = {
          ...record.delivery,
          status: 'dispatching',
          attempt: record.delivery.attempt + 1,
          attemptToken,
          idempotencyKey,
          reportSha256: record.report.sha256,
          recipientRef: email.recipientRef,
          recipientRevision: email.revision,
          attemptedAt: time,
          updatedAt: time,
          dispatched: null
        };
        await setDelivery(db, workspace, occurrenceId, body);
        await audit(db, workspace, 'delivery-intent', occurrenceId, time, {
          attemptToken,
          idempotencyKey,
          reportSha256: record.report.sha256
        });
        return { ...record, delivery: body };
      });
    },
    async settleMail(
      workspace: string,
      occurrenceId: string,
      attemptToken: string,
      outcome: MailOutcome
    ) {
      return tx(workspace, async (db, time) => {
        const record = await readOccurrence(db, workspace, occurrenceId),
          before = record?.delivery;
        if (!before || before.attemptToken !== attemptToken)
          fail('SCHEDULE_DELIVERY_ATTEMPT_CONFLICT');
        let update: Pick<Delivery, 'status' | 'dispatched' | 'code' | 'receiptId'>;
        if (
          outcome?.status === 'accepted' &&
          typeof outcome.receiptId === 'string' &&
          /^[A-Za-z0-9_.:@-]{1,200}$/.test(outcome.receiptId)
        )
          update = { status: 'relay_accepted', receiptId: outcome.receiptId, dispatched: true };
        else if (outcome?.status === 'not-dispatched')
          update = { status: 'failed', code: 'TRANSPORT_NOT_DISPATCHED', dispatched: false };
        else update = { status: 'delivery_unknown', dispatched: null };
        // A verified asynchronous callback may arrive before the transport's
        // return. Never downgrade that stronger proof with a late return.
        if (!['dispatching', 'delivery_unknown'].includes(before.status)) return record;
        await setDelivery(db, workspace, occurrenceId, { ...before, ...update, updatedAt: time });
        await audit(db, workspace, 'delivery-' + update.status, occurrenceId, time, {
          attemptToken,
          ...update
        });
        return readOccurrence(db, workspace, occurrenceId);
      });
    },
    async receipt(workspace: string, event: ReceiptEvent) {
      const allowed = [
        'eventId',
        'occurrenceId',
        'attemptToken',
        'idempotencyKey',
        'reportSha256',
        'status',
        'receiptId',
        'code'
      ];
      if (
        !event ||
        typeof event !== 'object' ||
        Object.keys(event).some((key) => !allowed.includes(key))
      )
        fail('SCHEDULE_DELIVERY_RECEIPT');
      id(event.eventId);
      id(event.occurrenceId);
      id(event.attemptToken);
      if (!['accepted', 'delivered', 'failed', 'unknown'].includes(event.status))
        fail('SCHEDULE_DELIVERY_RECEIPT');
      if (typeof event.receiptId !== 'string' || !/^[A-Za-z0-9_.:@-]{1,200}$/.test(event.receiptId))
        fail('SCHEDULE_DELIVERY_RECEIPT');
      return tx(workspace, async (db, time) => {
        const previous = (
          await db.query<{ event_hash: string }>(
            `SELECT event_hash FROM ${table('events')} WHERE workspace_id=$1 AND event_id=$2`,
            [workspace, event.eventId]
          )
        ).rows[0];
        if (previous) {
          if (previous.event_hash !== hash(event)) fail('SCHEDULE_DELIVERY_RECEIPT_CONFLICT');
          return readOccurrence(db, workspace, event.occurrenceId);
        }
        const record = await readOccurrence(db, workspace, event.occurrenceId),
          before = record?.delivery;
        if (
          !before ||
          before.attemptToken !== event.attemptToken ||
          before.idempotencyKey !== event.idempotencyKey ||
          before.reportSha256 !== event.reportSha256 ||
          (before.receiptId && before.receiptId !== event.receiptId) ||
          !['dispatching', 'delivery_unknown', 'relay_accepted', 'delivered', 'failed'].includes(
            before.status
          )
        )
          fail('SCHEDULE_DELIVERY_RECEIPT_BINDING');
        const status: DeliveryState = (
          {
            accepted: 'relay_accepted',
            delivered: 'delivered',
            failed: 'failed',
            unknown: 'delivery_unknown'
          } as const
        )[event.status];
        if (
          (before.status === 'delivered' && status === 'failed') ||
          (before.status === 'failed' && ['delivered', 'relay_accepted'].includes(status))
        )
          fail('SCHEDULE_DELIVERY_RECEIPT_CONFLICT');
        await db.query(
          `INSERT INTO ${table('events')}(workspace_id,event_id,occurrence_id,event_hash,event,at_ms) VALUES($1,$2,$3,$4,$5,$6)`,
          [workspace, event.eventId, event.occurrenceId, hash(event), event, time]
        );
        const weaker =
          (status === 'delivery_unknown' &&
            ['relay_accepted', 'delivered', 'failed'].includes(before.status)) ||
          (status === 'relay_accepted' && before.status === 'delivered');
        if (!weaker)
          await setDelivery(db, workspace, event.occurrenceId, {
            ...before,
            status,
            receiptId: event.receiptId,
            dispatched: status === 'delivery_unknown' ? before.dispatched : true,
            ...(status === 'failed' ? { code: event.code ?? 'DELIVERY_FAILED' } : {}),
            updatedAt: time
          });
        await audit(db, workspace, 'delivery-receipt', event.occurrenceId, time, {
          eventId: event.eventId,
          status,
          ignoredAsWeaker: weaker
        });
        return readOccurrence(db, workspace, event.occurrenceId);
      });
    },
    async audit(workspace: string, { afterSequence = 0, limit = 200 } = {}) {
      if (
        !Number.isSafeInteger(afterSequence) ||
        afterSequence < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 1000
      )
        fail('SCHEDULE_DELIVERY_LIMIT');
      return tx(
        workspace,
        async (db) =>
          (
            await db.query<AuditRow>(
              `SELECT sequence,kind,item_id,at_ms,detail FROM ${table('audit')} WHERE workspace_id=$1 AND sequence>$2 ORDER BY sequence LIMIT $3`,
              [workspace, afterSequence, limit]
            )
          ).rows
      );
    }
  };
  return store;
}
