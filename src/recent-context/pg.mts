import type { Scope, Store, Entry } from './daily.mts';
export interface PgQueries {
  query(
    sql: string,
    values?: unknown[]
  ): Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;
}
// Separate trial table, no import of old rolling recaps. Explicit installation only.
export const migrateRecap = `CREATE TABLE IF NOT EXISTS owner_daily_capsules (
  workspace_id text NOT NULL, owner_id text NOT NULL, local_date text NOT NULL,
  token uuid NOT NULL, privacy_epoch text NOT NULL, bound jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending', items jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (workspace_id,owner_id,local_date),
  CHECK (state IN ('pending','produced','context-window-exceeded','invalidated','expired')),
  CHECK (jsonb_typeof(items)='array'), CHECK (jsonb_typeof(bound)='object')
)`;
export function pgRecapStore(db: PgQueries): Store {
  const keys = (s: Scope) => [s.workspaceId, s.ownerId];
  return {
    async claim(s, c) {
      // One claim per date even if zone changes: serving requires matching all boundaries,
      // but a renamed/reconfigured day must not silently create another model call.
      const r = await db.query(
        `INSERT INTO owner_daily_capsules(workspace_id,owner_id,local_date,token,privacy_epoch,bound)
        VALUES ($1,$2,$3,$4::uuid,$5,$6::jsonb)
        ON CONFLICT (workspace_id,owner_id,local_date) DO NOTHING RETURNING 1`,
        [...keys(s), c.bound.date, c.token, c.privacyEpoch, JSON.stringify(c.bound)]
      );
      return r.rowCount === 1;
    },
    async finish(s, c, state, items) {
      const r = await db.query(
        `UPDATE owner_daily_capsules SET state=$7, items=$8::jsonb
        WHERE workspace_id=$1 AND owner_id=$2 AND local_date=$3 AND token=$4::uuid
        AND privacy_epoch=$5 AND bound=$6::jsonb AND state='pending' RETURNING 1`,
        [
          ...keys(s),
          c.bound.date,
          c.token,
          c.privacyEpoch,
          JSON.stringify(c.bound),
          state,
          JSON.stringify(items)
        ]
      );
      return r.rowCount === 1;
    },
    async read(s, dates) {
      const r = await db.query(
        `SELECT bound, privacy_epoch AS "privacyEpoch", state, items
          FROM owner_daily_capsules WHERE workspace_id=$1 AND owner_id=$2 AND local_date=ANY($3::text[])`,
        [...keys(s), dates]
      );
      return r.rows as Entry[];
    },
    async prune(s, keepFrom) {
      // Keep source-free tombstones to prevent replay after a clock shift.
      await db.query(
        `UPDATE owner_daily_capsules SET items='[]'::jsonb, state='expired'
        WHERE workspace_id=$1 AND owner_id=$2 AND local_date<$3 AND state<>'expired'`,
        [...keys(s), keepFrom]
      );
    },
    async invalidate(s, revokedEpoch) {
      // Called by the owner-data lifecycle, against the exact previous epoch.
      await db.query(
        `UPDATE owner_daily_capsules SET items='[]'::jsonb, state='invalidated'
        WHERE workspace_id=$1 AND owner_id=$2 AND privacy_epoch=$3
        AND state NOT IN ('invalidated','expired')`,
        [...keys(s), revokedEpoch]
      );
    }
  };
}
