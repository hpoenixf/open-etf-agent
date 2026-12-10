import type { Scope, Store, Digest } from './daily.mts';
export interface PgQueries {
  query(
    sql: string,
    values?: unknown[]
  ): Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;
}
// Explicit migration only, never implicit in a chat request. Store one replaceable row per scope.
export const migrateRecap = `CREATE TABLE IF NOT EXISTS owner_daily_recaps (
  workspace_id text NOT NULL, owner_id text NOT NULL, last_slot text NOT NULL,
  token uuid NOT NULL, digest jsonb,
  PRIMARY KEY (workspace_id,owner_id), CHECK (digest IS NULL OR jsonb_typeof(digest)='object')
)`;
export function pgRecapStore(db: PgQueries): Store {
  const keys = (s: Scope) => [s.workspaceId, s.ownerId];
  return {
    async claim(s, c) {
      const r = await db.query(
        `INSERT INTO owner_daily_recaps(workspace_id,owner_id,last_slot,token)
        VALUES ($1,$2,$3,$4::uuid) ON CONFLICT(workspace_id,owner_id) DO UPDATE
        SET last_slot=EXCLUDED.last_slot,token=EXCLUDED.token
        WHERE owner_daily_recaps.last_slot<EXCLUDED.last_slot RETURNING 1`,
        [...keys(s), c.slot, c.token]
      );
      return r.rowCount === 1;
    },
    async publish(s, c, d) {
      const r = await db.query(
        `UPDATE owner_daily_recaps SET digest=$5::jsonb
        WHERE workspace_id=$1 AND owner_id=$2 AND last_slot=$3 AND token=$4::uuid
        AND (digest IS NULL OR (digest->>'generatedAt')::bigint < $6::bigint) RETURNING 1`,
        [...keys(s), c.slot, c.token, JSON.stringify(d), d.generatedAt]
      );
      return r.rowCount === 1;
    },
    async read(s) {
      const r = await db.query(
        'SELECT digest FROM owner_daily_recaps WHERE workspace_id=$1 AND owner_id=$2',
        keys(s)
      );
      return r.rows[0]?.digest as Digest | undefined;
    }
  };
}
