// A project-level ledger shared by Web, Worker and combined. A scheduler's
// advisory lease is NOT evidence of an occurrence or of mail delivery.
import {
  bindScheduledDailyOpenAI,
  originateScheduledDailyOpenAI,
  REVOKED_DAILY_OPENAI,
  watchProviderRevision
} from './daily-openai-schedule.mts';
import type { DailyOpenAIBinding } from './daily-openai-permit.mts';
import { watchSnapshot, type WatchGuard, type WatchDefinition } from '../schedule/daily-watch.mts';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  withPostgresRuntimeScope,
  type PostgresTransaction as Tx
} from '../postgres/async-transaction.mts';
import { postgresOwnerScope } from '../postgres/owner-scope.mts';
import { dailyTables } from '../postgres/schema.mts';
import {
  dailySlot,
  dueWatch,
  occurrence,
  watchEmail,
  reject,
  show,
  statusMap,
  watchInput,
  watchView,
  type WatchRow,
  type OccurrenceRow,
  type BaselineCandidate,
  type Binding,
  type ClaimOptions,
  type TrialWatchClaim,
  type ReadOptions
} from './daily-watch.mts';
import {
  digestRow,
  validateDigest,
  type DigestConfig,
  type DigestDay,
  type DigestRow,
  type SlotWatch
} from './daily-digest.mts';

export type Database = { connectionString: string; workspace: string };
export function dailyScope(workspace: string) {
  return postgresOwnerScope({ workspace, namespace: 'owner' }, 'daily-watch');
}

export async function refuseLegacyDaily(projectDir: string) {
  try {
    await lstat(join(projectDir, 'gui-daily-watch'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  reject(409, 'GUI_DAILY_MIGRATION_REQUIRED');
}

// One short, qualified transaction per operation. No transaction crosses a
// provider call. The binding cannot be recreated by opening an existing project.
export function dailyTransaction<T>(
  db: Database,
  readOnly: boolean,
  work: (tx: Tx, origin?: string) => Promise<T>
) {
  return withPostgresRuntimeScope(
    db.connectionString,
    { scope: dailyScope(db.workspace), readOnly },
    async (tx, tables) => {
      if (!dailyTables.every((name) => tables.includes(name)))
        reject(503, 'GUI_DAILY_POSTGRES_SCHEMA_REQUIRED');
      const [binding] = (await tx.query<{ origin: string }>('SELECT origin FROM daily_binding'))
        .rows;
      return work(tx, binding?.origin);
    }
  );
}
async function describe(tx: Tx, version: string | null) {
  const [current] = (await tx.query<DigestConfig>('SELECT * FROM daily_digest_config')).rows;
  const { rows } = await tx.query<{ day: string; status: string }>(
    'SELECT day,status FROM daily_digest_day ORDER BY day DESC LIMIT 14'
  );
  return {
    localTime: current?.local_time ?? null,
    enabled: current?.enabled === 1,
    requiresConfirmation: current?.enabled === 1 && current.recipient_version !== version,
    history: rows.map((x) => ({
      date: x.day,
      status: x.status === 'claimed' ? 'unknown' : x.status
    }))
  };
}
export async function openPostgresDailyWatch(
  projectDir: string,
  db: Database,
  created: boolean,
  now: () => number = Date.now
) {
  await refuseLegacyDaily(projectDir);
  await dailyTransaction(db, !created, async (tx, origin) => {
    if (!origin) {
      if (!created) reject(409, 'GUI_DAILY_BINDING_REQUIRED');
      await tx.query("INSERT INTO daily_binding(origin) VALUES ('fresh')");
    }
  });
  function perform<T>(readOnly: boolean, work: (tx: Tx) => Promise<T>) {
    return dailyTransaction(db, readOnly, async (tx, origin) => {
      if (!origin) reject(409, 'GUI_DAILY_BINDING_REQUIRED');
      return work(tx);
    });
  }
  const definitions = async (tx: Tx) =>
    watchSnapshot(
      (
        await tx.query<WatchDefinition>(
          'SELECT id,question,local_time,enabled,question_revision FROM daily_watch'
        )
      ).rows
    );
  return {
    scheduleSnapshot: () => perform(true, definitions),
    close() {
      /* Each operation closes its connection. */
    },
    list: (options: ReadOptions = {}) =>
      perform(true, async (tx) => {
        const watches = await tx.query<WatchRow>('SELECT * FROM daily_watch ORDER BY position');
        const { rows } =
          await tx.query<OccurrenceRow>(`SELECT o.* FROM daily_watch w CROSS JOIN LATERAL
       (SELECT * FROM daily_occurrence WHERE watch_id=w.id ORDER BY day DESC LIMIT 14) o
       ORDER BY w.position,o.day DESC`);
        const history = new Map<string, OccurrenceRow[]>();
        for (const row of rows) {
          const records = history.get(row.watch_id) ?? [];
          records.push(row);
          history.set(row.watch_id, records);
        }
        return watches.rows.map((row) => watchView(row, history.get(row.id) ?? [], options));
      }),
    save: (
      value: unknown,
      id?: string,
      {
        emailVersion = null,
        digestVersion = null,
        configVersion = null,
        fullWatchEmail = false
      }: ReadOptions = {},
      guard?: WatchGuard
    ) =>
      perform(false, async (tx) => {
        const data = watchInput(value),
          time = Number(now());
        const key = id ?? data.requestId ?? 'w' + randomUUID().replaceAll('-', '').slice(0, 24);
        const [old] = (await tx.query<WatchRow>('SELECT * FROM daily_watch WHERE id=$1', [key]))
          .rows;
        if (id !== undefined && data.requestId !== undefined)
          reject(400, 'GUI_DAILY_WATCH_INVALID');
        if (id !== undefined && !old) reject(404, 'NOT_FOUND');
        const preserve = id !== undefined && data.emailEnabled === undefined;
        const mail = preserve ? old.email_enabled : Number(data.emailEnabled === true);
        const recipient = preserve ? old.email_version : mail ? emailVersion : null;
        const digest =
          id !== undefined && data.digestEnabled === undefined
            ? old.digest_version
            : data.digestEnabled
              ? digestVersion
              : null;
        const enabled = Number(data.enabled);
        if (id === undefined && old) {
          if (
            old.question !== data.question ||
            old.local_time !== data.localTime ||
            old.enabled !== enabled ||
            old.email_enabled !== mail ||
            old.email_version !== recipient ||
            old.config_version !== configVersion ||
            old.digest_version !== digest
          )
            reject(409, 'GUI_DAILY_ID_CONFLICT');
          return show(old);
        }
        // The native daily writer already holds POSTGRES_SCOPE_LOCK. Check
        // after exact replay detection and before any insert, in the same transaction.
        if (
          guard &&
          (id !== undefined ||
            !data.requestId ||
            (await definitions(tx)).scheduleSetHash !== guard.expectedHash)
        )
          reject(409, 'HOME_SCHEDULE_RECOMMENDATION_STALE');
        const changed =
          !old ||
          old.question !== data.question ||
          old.local_time !== data.localTime ||
          old.enabled !== enabled ||
          old.config_version !== configVersion;
        const confirmed = preserve
          ? old.email_confirmed_at_ms
          : fullWatchEmail && recipient && mail
            ? old?.email_enabled === 1 && old.email_version === recipient
              ? (old.email_confirmed_at_ms ?? time)
              : time
            : null;
        const values = [
          key,
          data.question,
          data.localTime,
          enabled,
          changed ? time : old.after_ms,
          mail,
          recipient,
          configVersion,
          digest,
          confirmed,
          old ? old.question_revision + Number(old.question !== data.question) : 1
        ];
        const { rows } = await tx.query<WatchRow>(
          old
            ? `UPDATE daily_watch SET question=$2,local_time=$3,enabled=$4,after_ms=$5,email_enabled=$6,
          email_version=$7,config_version=$8,digest_version=$9,email_confirmed_at_ms=$10,question_revision=$11 WHERE id=$1 RETURNING *`
            : `INSERT INTO daily_watch(id,question,local_time,enabled,after_ms,email_enabled,email_version,config_version,digest_version,email_confirmed_at_ms,question_revision,position)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,(SELECT COALESCE(max(position),0)+1 FROM daily_watch)) RETURNING *`,
          values
        );
        if (
          old?.provider_revision !== undefined &&
          (changed || old.email_enabled !== mail || old.digest_version !== digest)
        )
          await tx.query(
            `UPDATE daily_watch SET provider_revision=provider_revision+1,
            provider_approval=CASE WHEN provider_approval IS NULL THEN NULL ELSE $2 END WHERE id=$1`,
            [old.id, REVOKED_DAILY_OPENAI]
          );
        return show(rows[0]);
      }),
    // Trusted operator surface; no browser parameter can grant provider or cost authority.
    async requireProviderGrantSchema() {
      try {
        await perform(true, async (tx) => {
          await tx.query('SELECT provider_revision,provider_approval FROM daily_watch LIMIT 0');
          await tx.query('SELECT provider_binding FROM daily_occurrence LIMIT 0');
          const protection = await tx.query(`SELECT 1 FROM pg_catalog.pg_trigger
            WHERE tgrelid='daily_occurrence'::regclass AND tgname='require_daily_provider_binding'
            AND tgenabled IN ('O','A') AND NOT tgisinternal`);
          if (protection.rowCount !== 1) reject(503, 'DAILY_OPENAI_SCHEDULE_SCHEMA_REQUIRED');
        });
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'POSTGRES_SQL_42703'
        )
          reject(503, 'DAILY_OPENAI_SCHEDULE_SCHEMA_REQUIRED');
        throw error;
      }
    },
    providerWatchRevision: (watchId: string) =>
      perform(true, async (tx) => {
        const [watch] = (
          await tx.query<WatchRow>('SELECT * FROM daily_watch WHERE id=$1', [watchId])
        ).rows;
        if (!watch) reject(404, 'DAILY_OPENAI_WATCH_NOT_FOUND');
        return watchProviderRevision(watch);
      }),
    approveOpenAI: (
      watchId: string,
      expectedRevision: string,
      authority: { projectId: string; configSha256: string },
      grant: unknown,
      maxOutputTokens: number
    ) =>
      perform(false, async (tx) => {
        const [watch] = (
          await tx.query<WatchRow>('SELECT * FROM daily_watch WHERE id=$1', [watchId])
        ).rows;
        if (!watch) reject(404, 'DAILY_OPENAI_WATCH_NOT_FOUND');
        if (watchProviderRevision(watch) !== expectedRevision)
          reject(409, 'DAILY_OPENAI_SCHEDULE_APPROVAL_INVALID');
        // An older confirmation cannot replace a live or expired authority.
        // Revoke first, then explicitly approve the new revision.
        if (watch.provider_approval != null && watch.provider_approval !== REVOKED_DAILY_OPENAI)
          reject(409, 'DAILY_OPENAI_SCHEDULE_APPROVAL_EXISTS');
        const versioned = {
          ...watch,
          provider_revision: BigInt(watch.provider_revision ?? 0) + 1n
        };
        const approval = originateScheduledDailyOpenAI(
          authority,
          versioned,
          watchProviderRevision(versioned),
          grant,
          Number(now()),
          maxOutputTokens
        );
        if (!approval) reject(409, 'DAILY_OPENAI_SCHEDULE_APPROVAL_INVALID');
        await tx.query(
          'UPDATE daily_watch SET provider_approval=$2,provider_revision=$3 WHERE id=$1',
          [watchId, approval, versioned.provider_revision.toString()]
        );
      }),
    removeOpenAI: (watchId: string, expectedRevision: string, defaultGo: boolean) =>
      perform(false, async (tx) => {
        const [watch] = (
          await tx.query<WatchRow>('SELECT * FROM daily_watch WHERE id=$1', [watchId])
        ).rows;
        if (!watch) reject(404, 'DAILY_OPENAI_WATCH_NOT_FOUND');
        if (watchProviderRevision(watch) !== expectedRevision)
          reject(409, 'DAILY_OPENAI_SCHEDULE_REVISION_CHANGED');
        if (watch.provider_approval == null) return;
        // Opting back into Go is distinct from revoking provider consent.
        // It sets a new forward-only activation boundary and never alters history.
        await tx.query(
          'UPDATE daily_watch SET provider_approval=$2,after_ms=$3,provider_revision=provider_revision+1 WHERE id=$1',
          [watchId, defaultGo ? null : REVOKED_DAILY_OPENAI, Number(now()) + 1]
        );
      }),
    claim: (configVersion: string | null = null, options: ClaimOptions = {}) =>
      perform(false, async (tx) => {
        const time = Number(now());
        const { rows } = await tx.query<WatchRow>(
          `SELECT w.* FROM daily_watch w WHERE w.enabled=1
           AND NOT EXISTS (SELECT 1 FROM daily_occurrence o WHERE o.watch_id=w.id AND o.day=$1)
           ORDER BY w.local_time,w.position`,
          [dailySlot(time, '00:00').date]
        );
        for (const row of rows) {
          const due = dueWatch(row, time, configVersion, options);
          if (!due) continue;
          const { date, instant, conversationId, messageId, emailAllowed } = due;
          const trial = {
            watchId: row.id,
            date,
            revision: row.question_revision,
            scheduledAtMs: instant,
            question: row.question
          };
          if (options.allowTrial && !options.allowTrial(trial)) continue;
          const provider =
            row.provider_approval != null && options.recurringOpenAIProjectId && configVersion
              ? bindScheduledDailyOpenAI(
                  { projectId: options.recurringOpenAIProjectId, configSha256: configVersion },
                  row,
                  row.provider_approval,
                  instant,
                  time
                )
              : null;
          // A revoked/missing/expired binding on an opted-in Watch never falls back to Go.
          if (row.provider_approval != null && !provider) continue;
          const base = [
            row.id,
            date,
            instant,
            row.question,
            conversationId,
            messageId,
            emailAllowed && !provider ? 'pending' : 'off',
            provider ? null : row.email_version,
            row.question_revision
          ];
          const result = await tx.query(
            provider
              ? `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,status,email_state,email_version,question_revision,provider_binding)
                 VALUES($1,$2,$3,$4,$5,$6,'claimed',$7,$8,$9,$10) ON CONFLICT(scope,watch_id,day) DO NOTHING`
              : `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,status,email_state,email_version,question_revision)
                 VALUES($1,$2,$3,$4,$5,$6,'claimed',$7,$8,$9) ON CONFLICT(scope,watch_id,day) DO NOTHING`,
            provider ? [...base, JSON.stringify(provider)] : base
          );
          if (result.rowCount === 1)
            return {
              watchId: row.id,
              date,
              question: row.question,
              revision: row.question_revision,
              emailPending: Boolean(emailAllowed && !provider),
              scheduledAt: new Date(instant).toISOString(),
              conversationId,
              messageId,
              ...(provider ? { provider } : {})
            };
        }
        return null;
      }),
    currentTrial: (claim: TrialWatchClaim, configVersion: string, runId: string) =>
      perform(true, async (tx) => {
        const current = await tx.query(
          `SELECT 1 FROM daily_watch w JOIN daily_occurrence o ON o.watch_id=w.id
           WHERE w.id=$1 AND o.day=$2 AND w.question_revision=$3 AND o.question_revision=$3
             AND w.enabled=1 AND w.after_ms<=o.instant AND o.instant=$4 AND o.status='submitted'
             AND NOT o.imported AND w.config_version=$5 AND w.question=$6 AND o.question=$6
             AND o.run_id=$7`,
          [
            claim.watchId,
            claim.date,
            claim.revision,
            claim.scheduledAtMs,
            configVersion,
            claim.question,
            runId
          ]
        );
        return current.rowCount === 1;
      }),
    currentScheduledProvider: (claim: TrialWatchClaim, frozen: DailyOpenAIBinding, runId: string) =>
      perform(true, async (tx) => {
        const { rows } = await tx.query<WatchRow>(
          `SELECT w.* FROM daily_watch w JOIN daily_occurrence o ON o.watch_id=w.id
           WHERE w.id=$1 AND o.day=$2 AND o.question_revision=$3 AND o.instant=$4
             AND o.status='submitted' AND NOT o.imported AND o.run_id=$5
             AND o.provider_binding::jsonb=$6::jsonb AND w.after_ms<=o.instant AND o.question=w.question`,
          [
            claim.watchId,
            claim.date,
            claim.revision,
            claim.scheduledAtMs,
            runId,
            JSON.stringify(frozen)
          ]
        );
        const [watch] = rows;
        if (watch?.provider_approval == null) return false;
        const current = bindScheduledDailyOpenAI(
          frozen,
          watch,
          watch.provider_approval,
          claim.scheduledAtMs,
          Number(now())
        );
        return current?.approvalSha256 === frozen.approvalSha256;
      }),
    baselineCandidates: ({ watchId, date, revision }: Binding & { revision: number }) =>
      perform(
        true,
        async (tx) =>
          (
            await tx.query<BaselineCandidate>(
              `SELECT day AS date,conversation_id AS "conversationId",message_id AS "messageId",run_id AS "runId"
       FROM daily_occurrence WHERE watch_id=$1 AND day<$2 AND question_revision=$3 AND status='completed' ORDER BY day DESC`,
              [watchId, date, revision]
            )
          ).rows
      ),
    freezeBaseline: ({ watchId, date }: Binding, baseline: unknown) =>
      perform(false, async (tx) => {
        const result = await tx.query(
          `UPDATE daily_occurrence SET baseline=$3 WHERE watch_id=$1 AND day=$2 AND (baseline IS NULL OR baseline=$3)`,
          [watchId, date, JSON.stringify(baseline)]
        );
        if (result.rowCount !== 1) reject(500, 'GUI_DAILY_BASELINE_CHANGED');
      }),
    settlement: ({ watchId, date }: Binding, status: string, runId: string | null = null) =>
      perform(false, async (tx) => {
        if (!statusMap.has(status)) reject(500, 'GUI_DAILY_SETTLEMENT_INVALID');
        await tx.query(
          `UPDATE daily_occurrence SET status=$3,run_id=COALESCE(run_id,$4)
       WHERE watch_id=$1 AND day=$2 AND status IN ('claimed','submitted') AND (run_id IS NULL OR $4::text IS NULL OR run_id=$4)`,
          [watchId, date, status, runId]
        );
      }),
    pending: () =>
      perform(true, async (tx) =>
        (
          await tx.query<OccurrenceRow>(
            "SELECT * FROM daily_occurrence WHERE status IN ('claimed','submitted') ORDER BY day,watch_id"
          )
        ).rows.map((row) => ({ ...occurrence(row), watchId: row.watch_id }))
      ),
    emailConfirmed: (
      id: string,
      date: string,
      version: string | null,
      { fullWatchEmail = false } = {}
    ) =>
      perform(true, async (tx) => {
        if (!version) return false;
        const result = await tx.query(
          `SELECT 1 FROM daily_occurrence o JOIN daily_watch w ON w.id=o.watch_id
        WHERE o.watch_id=$1 AND o.day=$2 AND o.status='completed' AND o.email_state='pending'
        AND NOT o.imported AND w.email_enabled=1 AND o.email_version=$3 AND w.email_version=$3
        AND (NOT $4::boolean OR (w.enabled=1 AND w.email_confirmed_at_ms<=o.instant))`,
          [id, date, version, fullWatchEmail]
        );
        return result.rowCount === 1;
      }),
    eligibleBriefCopy: (id: string, date: string, version: string) =>
      perform(true, async (tx) => {
        const [row] = (
          await tx.query<OccurrenceRow>(
            `SELECT o.* FROM daily_occurrence o JOIN daily_watch w ON w.id=o.watch_id
          WHERE o.watch_id=$1 AND o.day=$2 AND o.status='completed'
          AND o.email_state IN ('accepted','not-dispatched')
          AND NOT o.imported AND w.enabled=1 AND w.email_enabled=1 AND o.email_version=$3
          AND w.email_version=o.email_version AND w.after_ms<=o.instant AND w.question_revision=o.question_revision
          AND (w.email_confirmed_at_ms IS NULL OR w.email_confirmed_at_ms<=o.instant)`,
            [id, date, version]
          )
        ).rows;
        if (!row || (row.email_state !== 'accepted' && row.email_state !== 'not-dispatched'))
          return null;
        return { ...watchEmail(row), emailStatus: row.email_state } as const;
      }),
    pendingEmail: () =>
      perform(true, async (tx) =>
        (
          await tx.query<OccurrenceRow & { imported: boolean }>(
            "SELECT * FROM daily_occurrence WHERE status='completed' AND email_state='pending' ORDER BY day,watch_id LIMIT 8"
          )
        ).rows.map((row) => ({ ...watchEmail(row), holdDelivery: row.imported }))
      ),
    emailSettlement: ({ watchId, date }: Binding, state: string) =>
      perform(false, async (tx) => {
        if (!['accepted', 'not-dispatched', 'unknown', 'unavailable'].includes(state))
          reject(500, 'GUI_DAILY_EMAIL_SETTLEMENT_INVALID');
        await tx.query(
          "UPDATE daily_occurrence SET email_state=$3 WHERE watch_id=$1 AND day=$2 AND email_state='pending'",
          [watchId, date, state]
        );
      }),
    digest: {
      describe: (version: string | null) => perform(true, (tx) => describe(tx, version)),
      save: (input: unknown, version: string | null) =>
        perform(false, async (tx) => {
          validateDigest(input, version);
          await tx.query(
            `INSERT INTO daily_digest_config AS c(id,local_time,enabled,after_ms,recipient_version) VALUES(1,$1,$2,$3,$4)
         ON CONFLICT(scope) DO UPDATE SET local_time=$1,enabled=$2,after_ms=$3,recipient_version=$4
         WHERE (c.local_time,c.enabled,c.recipient_version) IS DISTINCT FROM (EXCLUDED.local_time,EXCLUDED.enabled,EXCLUDED.recipient_version)`,
            [input.localTime, Number(input.enabled), Number(now()), input.enabled ? version : null]
          );
          return describe(tx, version);
        }),
      confirmed: (date: string, version: string | null) =>
        perform(true, async (tx) => {
          if (!version) return false;
          const [day] = (
            await tx.query<DigestDay>(
              `SELECT d.* FROM daily_digest_day d CROSS JOIN daily_digest_config c
         WHERE d.day=$1 AND c.enabled=1 AND c.recipient_version=$2 AND d.recipient_version=$2
         AND d.status='claimed' AND d.instant>=c.after_ms AND NOT d.imported`,
              [date, version]
            )
          ).rows;
          if (!day) return false;
          const confirmed = new Set(
            (
              await tx.query<{ id: string }>(
                `SELECT w.id FROM daily_watch w
            LEFT JOIN daily_occurrence o ON o.watch_id=w.id AND o.day=$2
            WHERE w.digest_version=$1 AND (to_jsonb(o)->>'provider_binding') IS NULL`,
                [version, date]
              )
            ).rows.map((x) => x.id)
          );
          return (JSON.parse(day.rows_json) as DigestRow[]).every((row) =>
            confirmed.has(row.watchId)
          );
        }),
      claim: (version: string | null, profile: string | null, autorun: boolean) =>
        perform(false, async (tx) => {
          const [setting] = (await tx.query<DigestConfig>('SELECT * FROM daily_digest_config'))
            .rows;
          if (!setting?.enabled || !version || setting.recipient_version !== version) return null;
          const current = Number(now()),
            { date, instant } = dailySlot(current, setting.local_time);
          if (
            instant > current ||
            instant < setting.after_ms ||
            (await tx.query('SELECT 1 FROM daily_digest_day WHERE day=$1', [date])).rowCount
          )
            return null;
          // Consent changed later cannot deliver an earlier research-only OpenAI
          // occurrence. JSON projection treats the optional column as absent
          // on the original schema, preserving existing Go Digest behavior.
          const watches = await tx.query<SlotWatch>(
            `SELECT w.id,w.local_time,w.enabled,w.config_version,w.after_ms,o.status,o.conversation_id,o.message_id,o.run_id
         FROM daily_watch w LEFT JOIN daily_occurrence o ON o.watch_id=w.id AND o.day=$1
         WHERE w.digest_version=$2 AND (to_jsonb(o)->>'provider_binding') IS NULL
         ORDER BY w.local_time,w.position`,
            [date, version]
          );
          const rows = watches.rows.map((x) => digestRow(x, current, dailySlot, profile, autorun));
          const result = await tx.query(
            `INSERT INTO daily_digest_day(day,instant,status,recipient_version,rows_json) VALUES ($1,$2,'claimed',$3,$4) ON CONFLICT(scope,day) DO NOTHING`,
            [date, instant, version, JSON.stringify(rows)]
          );
          return result.rowCount === 1 ? { date, rows } : null;
        }),
      settle: (date: string, status: string) =>
        perform(false, async (tx) => {
          if (!['accepted', 'not-dispatched', 'unknown', 'unavailable', 'empty'].includes(status))
            reject(500, 'GUI_DIGEST_SETTLEMENT_INVALID');
          await tx.query(
            "UPDATE daily_digest_day SET status=$2 WHERE day=$1 AND status='claimed'",
            [date, status]
          );
        }),
      pending: () =>
        perform(
          true,
          async (tx) =>
            (
              await tx.query<{ date: string }>(
                "SELECT day AS date FROM daily_digest_day WHERE status='claimed' ORDER BY day DESC"
              )
            ).rows
        )
    }
  };
}
