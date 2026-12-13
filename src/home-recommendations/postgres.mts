import type { Batch, Scope, Store } from './engine.mts';

export interface PgQueries {
  query(
    sql: string,
    values?: unknown[]
  ): Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;
}
// An explicit operator migration; never execute DDL while serving a homepage GET.
export const homeRecommendationMigration = `CREATE TABLE IF NOT EXISTS home_recommendation_feeds (
  workspace_id text NOT NULL, owner_id text NOT NULL, last_slot text NOT NULL,
  claim_token uuid NOT NULL, batches jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY(workspace_id, owner_id), CHECK (jsonb_typeof(batches) = 'array' AND jsonb_array_length(batches) <= 2)
)`;
export function createPgRecommendationStore(db: PgQueries): Store {
  const keys = (s: Scope) => [s.workspaceId, s.ownerId];
  return {
    async claim(s, slot, claim) {
      const q = await db.query(
        `INSERT INTO home_recommendation_feeds(workspace_id,owner_id,last_slot,claim_token)
       VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,owner_id) DO UPDATE SET last_slot=EXCLUDED.last_slot, claim_token=EXCLUDED.claim_token
       WHERE home_recommendation_feeds.last_slot < EXCLUDED.last_slot RETURNING 1`,
        [...keys(s), slot, claim]
      );
      return q.rowCount === 1;
    },
    async publish(s, slot, claim, batch) {
      const q = await db.query(
        `UPDATE home_recommendation_feeds SET batches=jsonb_build_array($5::jsonb) ||
       CASE WHEN jsonb_array_length(batches)>0 THEN jsonb_build_array(batches->0) ELSE '[]'::jsonb END
       WHERE workspace_id=$1 AND owner_id=$2 AND last_slot=$3 AND claim_token=$4::uuid AND NOT (batches @> jsonb_build_array(jsonb_build_object('batchId',($4::uuid)::text))) RETURNING 1`,
        [...keys(s), slot, claim, JSON.stringify(batch)]
      );
      return q.rowCount === 1;
    },
    async read(s) {
      const q = await db.query(
        'SELECT batches FROM home_recommendation_feeds WHERE workspace_id=$1 AND owner_id=$2',
        keys(s)
      );
      return (q.rows[0]?.batches ?? []) as Batch[];
    },
    // Both the match and the edit are evaluated against the current row under
    // UPDATE's row lock. Repeating a consume is harmless, and cannot resurrect peers.
    async consume(s, batchId, id) {
      const q = await db.query(
        `UPDATE home_recommendation_feeds f SET batches=(
      SELECT jsonb_agg(CASE WHEN b->>'batchId'=$3 AND NOT ((b->'consumed') ? $4) THEN jsonb_set(b,'{consumed}',(b->'consumed') || jsonb_build_array($4::text)) ELSE b END ORDER BY n)
      FROM jsonb_array_elements(f.batches) WITH ORDINALITY AS entries(b,n))
      WHERE workspace_id=$1 AND owner_id=$2 AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.batches) b
      WHERE b->>'batchId'=$3 AND EXISTS (SELECT 1 FROM jsonb_array_elements(b->'items') card WHERE card->>'id'=$4)) RETURNING 1`,
        [...keys(s), batchId, id]
      );
      return q.rowCount === 1;
    }
  };
}
