import { randomUUID, createHash } from 'node:crypto';
import { diversifyConversationRecall } from './recall-ranking.mts';

export type OwnerMemorySource = {
  kind: 'manual' | 'conversation' | 'import';
  ref: string;
  label: string;
};
type MemorySource = OwnerMemorySource | { kind: 'legacy'; available: false; label: string };
export type OwnerMemoryRecord = {
  id: string;
  body: string;
  version: number;
  enabled: boolean;
  source: MemorySource;
  sha256: string;
  created_at?: Date | string | null;
  updated_at?: Date | string | null;
  operation?: 'created' | 'updated' | 'configured' | 'deleted' | 'migrated';
  recorded_at?: Date | string | null;
};
type MemoryEdit = { body?: unknown; enabled?: unknown };
export type MemorySelection = Pick<OwnerMemoryRecord, 'id' | 'version' | 'sha256'>;
type DbRow = Record<string, unknown>;
export type ConversationRecallOrder = 'nearest@1' | 'diverse@1';
type QueryPort = { query(sql: string, values?: unknown[]): Promise<{ rows: DbRow[] }> };
type OwnerConversationCapture = {
  ref: string;
  category: 'preference' | 'project-decision' | 'working-convention';
  confirmedSuggestion?: boolean;
  authorizeWrite?: () => Promise<boolean>;
};
type OwnerConversationReceipt =
  | { status: 'saved' | 'already-saved'; id: string; version: number; sha256: string }
  | { status: 'disabled' | 'deleted' | 'changed' | 'not-authorized' };

export interface OwnerMemoryStore {
  readonly embeddingSpace: string;
  readonly conversationCaptureAvailable?: boolean;
  lookupConversationCapture?(
    workspace: string,
    body: unknown
  ): Promise<OwnerConversationReceipt | null>;
  captureConversation?(
    workspace: string,
    body: unknown,
    capture: OwnerConversationCapture
  ): Promise<OwnerConversationReceipt>;
  list(workspace: string): Promise<OwnerMemoryRecord[]>;
  get(workspace: string, id: string): Promise<OwnerMemoryRecord | null>;
  source(
    workspace: string,
    id: string
  ): Promise<{ id: string; version: number; source: MemorySource } | null>;
  history(workspace: string, id: string): Promise<OwnerMemoryRecord[]>;
  create(
    workspace: string,
    body: unknown,
    options?: { source?: unknown; enabled?: unknown }
  ): Promise<OwnerMemoryRecord>;
  edit(
    workspace: string,
    id: string,
    version: unknown,
    patch: MemoryEdit
  ): Promise<OwnerMemoryRecord | null>;
  update(
    workspace: string,
    id: string,
    version: unknown,
    body: unknown
  ): Promise<OwnerMemoryRecord | null>;
  configure(
    workspace: string,
    id: string,
    version: unknown,
    enabled: unknown
  ): Promise<OwnerMemoryRecord | null>;
  remove(workspace: string, id: string, version: unknown): Promise<boolean>;
  recall(
    workspace: string,
    query: unknown,
    options?: { conversation: true; order?: ConversationRecallOrder }
  ): Promise<OwnerMemoryRecord[]>;
  revalidate(workspace: string, entries: MemorySelection[]): Promise<OwnerMemoryRecord[]>;
}

// Additive migration for the existing owner-memory WIP. The migration owner
// provisions pgvector; the application query port never installs extensions.
export const ownerMemorySchema = `
CREATE TABLE IF NOT EXISTS owner_memory_records (
 workspace_id text NOT NULL, id uuid NOT NULL, body text,
 embedding vector, embedding_space text, version bigint NOT NULL DEFAULT 1,
 source jsonb, enabled boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 PRIMARY KEY (workspace_id, id),
 CHECK ((deleted_at IS NULL AND body IS NOT NULL AND embedding IS NOT NULL AND embedding_space IS NOT NULL)
     OR (deleted_at IS NOT NULL AND body IS NULL AND embedding IS NULL AND embedding_space IS NULL))
);
ALTER TABLE owner_memory_records ADD COLUMN IF NOT EXISTS source jsonb;
ALTER TABLE owner_memory_records ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE owner_memory_records ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE owner_memory_records ALTER COLUMN created_at SET DEFAULT now();
CREATE TABLE IF NOT EXISTS owner_memory_revisions (
 workspace_id text NOT NULL, id uuid NOT NULL, version bigint NOT NULL,
 body text, source jsonb, enabled boolean NOT NULL DEFAULT true, operation text NOT NULL CHECK(operation IN ('created','updated','configured','deleted','migrated')),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (workspace_id,id,version),
 FOREIGN KEY (workspace_id,id) REFERENCES owner_memory_records(workspace_id,id)
);
ALTER TABLE owner_memory_revisions ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE owner_memory_revisions DROP CONSTRAINT IF EXISTS owner_memory_revisions_operation_check;
ALTER TABLE owner_memory_revisions ADD CONSTRAINT owner_memory_revisions_operation_check
 CHECK(operation IN ('created','updated','configured','deleted','migrated'));
INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,enabled,operation,recorded_at)
 SELECT workspace_id,id,version,body,source,enabled AND deleted_at IS NULL,CASE WHEN deleted_at IS NULL THEN 'migrated' ELSE 'deleted' END,updated_at
 FROM owner_memory_records ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS owner_memory_active_workspace ON owner_memory_records(workspace_id,updated_at DESC,id) WHERE deleted_at IS NULL;
`;

const fields = 'id, body, version, source, enabled, created_at, updated_at';
export const ownerMemoryId = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const unavailableSource = Object.freeze({
  kind: 'legacy',
  available: false,
  label: 'Source was not recorded by the earlier contract'
} as const);
const manualSource = Object.freeze({
  kind: 'manual',
  ref: 'explicit-user-entry',
  label: 'Explicit user entry'
} as const);
// Source metadata comes from the trusted host, never a model claim. It contains
// a logical reference and label, not a raw prompt, path, URL or source body.
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function sourceKind(value: unknown): value is OwnerMemorySource['kind'] {
  return value === 'manual' || value === 'conversation' || value === 'import';
}
export function normalizeOwnerMemorySource(source: unknown = manualSource): OwnerMemorySource {
  if (
    !record(source) ||
    Object.keys(source).sort().join(',') !== 'kind,label,ref' ||
    !sourceKind(source.kind) ||
    typeof source.ref !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(source.ref) ||
    typeof source.label !== 'string' ||
    !source.label.trim() ||
    Buffer.byteLength(source.label) > 256 ||
    /[\u0000-\u001f]/.test(source.label)
  )
    throw new TypeError('Invalid memory source');
  return { kind: source.kind, ref: source.ref, label: source.label.trim() };
}
function timestamp(value: unknown): Date | string | null | undefined {
  return value instanceof Date || typeof value === 'string' || value === null ? value : undefined;
}
function operation(value: unknown): value is NonNullable<OwnerMemoryRecord['operation']> {
  return (
    value === 'created' ||
    value === 'updated' ||
    value === 'configured' ||
    value === 'deleted' ||
    value === 'migrated'
  );
}
export const OWNER_MEMORY_BODY_LIMIT = 8 * 1024;

export function createOwnerMemoryStore({
  db,
  embed,
  captureEmbedLocal,
  dimensions,
  embeddingSpace
}: {
  db: QueryPort;
  embed: (body: string, kind: 'document' | 'query') => Promise<unknown>;
  /** Trusted local embedding only. No provider fallback is allowed for capture. */
  captureEmbedLocal?: (body: string, kind: 'document' | 'query') => Promise<unknown>;
  dimensions: number;
  embeddingSpace: string;
}): OwnerMemoryStore {
  if (
    typeof db?.query !== 'function' ||
    typeof embed !== 'function' ||
    (captureEmbedLocal !== undefined && typeof captureEmbedLocal !== 'function') ||
    typeof embeddingSpace !== 'string' ||
    !/^[a-z0-9][a-z0-9:._@/-]{0,127}$/i.test(embeddingSpace) ||
    !Number.isInteger(dimensions) ||
    dimensions < 1 ||
    dimensions > 4096
  )
    throw new TypeError('Invalid memory store');
  const content = (body: unknown) => {
    if (
      typeof body !== 'string' ||
      !body.trim() ||
      Buffer.byteLength(body) > OWNER_MEMORY_BODY_LIMIT
    )
      throw new TypeError('Invalid memory body');
    return body.trim();
  };
  const vector = async (body: string, kind: 'document' | 'query' = 'document', encoder = embed) => {
    const v = await encoder(body, kind);
    if (
      !Array.isArray(v) ||
      v.length !== dimensions ||
      !v.every(Number.isFinite) ||
      !v.some((n) => n !== 0)
    )
      throw new Error('Invalid embedding');
    return JSON.stringify(v);
  };
  const scope = (w: unknown) => {
    if (typeof w !== 'string' || !w || w.length > 128 || /[\u0000-\u001f]/.test(w))
      throw new TypeError('Invalid workspace');
    return w;
  };
  const identity = (id: unknown) => {
    if (!ownerMemoryId(id)) throw new TypeError('Invalid memory identity');
    return id;
  };
  function edit(id: unknown, version: unknown): asserts version is number {
    identity(id);
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
      throw new TypeError('Invalid memory identity');
  }
  const decode = (row: DbRow): OwnerMemoryRecord => {
    const version = Number(row.version);
    if (
      !ownerMemoryId(row.id) ||
      typeof row.body !== 'string' ||
      typeof row.enabled !== 'boolean' ||
      !Number.isSafeInteger(version) ||
      version < 1
    )
      throw new Error('Invalid stored memory');
    return {
      id: row.id,
      body: row.body,
      enabled: row.enabled,
      version,
      sha256: hash(row.body),
      source:
        row.source == null ? { ...unavailableSource } : normalizeOwnerMemorySource(row.source),
      ...(operation(row.operation)
        ? { operation: row.operation, recorded_at: timestamp(row.recorded_at) }
        : { created_at: timestamp(row.created_at), updated_at: timestamp(row.updated_at) })
    };
  };
  const one = (row: DbRow | undefined): OwnerMemoryRecord | null => (row ? decode(row) : null);
  const captureId = (workspace: string, body: string) => {
    const key = hash(JSON.stringify(['owner-conversation-fact@1', workspace, body]));
    return [
      key.slice(0, 8),
      key.slice(8, 12),
      '8' + key.slice(13, 16),
      '8' + key.slice(17, 20),
      key.slice(20, 32)
    ].join('-');
  };
  async function lookupCapture(
    workspace: string,
    body: string
  ): Promise<OwnerConversationReceipt | null> {
    const row = (
      await db.query(
        `SELECT ${fields},deleted_at FROM owner_memory_records WHERE workspace_id=$1 AND id=$2`,
        [workspace, captureId(workspace, body)]
      )
    ).rows[0];
    if (!row) return null;
    if (row.deleted_at != null) return { status: 'deleted' };
    const saved = decode(row);
    if (saved.body !== body) return { status: 'changed' };
    if (!saved.enabled) return { status: 'disabled' };
    return { status: 'already-saved', id: saved.id, version: saved.version, sha256: saved.sha256 };
  }
  const store: OwnerMemoryStore = {
    embeddingSpace,
    conversationCaptureAvailable: captureEmbedLocal !== undefined,
    async list(workspace) {
      return (
        await db.query(
          `SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 200`,
          [scope(workspace)]
        )
      ).rows.map(decode);
    },
    async get(workspace, id) {
      return one(
        (
          await db.query(
            `SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL`,
            [scope(workspace), identity(id)]
          )
        ).rows[0]
      );
    },
    async source(workspace, id) {
      const row = await store.get(workspace, id);
      return row ? { id: row.id, version: row.version, source: row.source } : null;
    },
    async history(workspace, id) {
      const rows = (
        await db.query(
          `SELECT r.id,r.version,r.body,r.source,r.enabled,r.operation,r.recorded_at
    FROM owner_memory_revisions r JOIN owner_memory_records m USING(workspace_id,id)
    WHERE r.workspace_id=$1 AND r.id=$2 AND m.deleted_at IS NULL ORDER BY r.version DESC LIMIT 200`,
          [scope(workspace), identity(id)]
        )
      ).rows;
      return rows.map(decode);
    },
    async create(workspace, body, { source, enabled = true } = {}) {
      if (typeof enabled !== 'boolean') throw new TypeError('Invalid memory configuration');
      const w = scope(workspace),
        b = content(body),
        origin = normalizeOwnerMemorySource(source),
        v = await vector(b);
      const saved = one(
        (
          await db.query(
            `WITH changed AS (
    INSERT INTO owner_memory_records (workspace_id,id,body,embedding,embedding_space,source,enabled) VALUES ($1,$2,$3,$4::vector,$5,$6::jsonb,$7) RETURNING *
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,enabled,operation)
    SELECT workspace_id,id,version,body,source,enabled,'created' FROM changed
   ) SELECT ${fields} FROM changed`,
            [w, randomUUID(), b, v, embeddingSpace, JSON.stringify(origin), enabled]
          )
        ).rows[0]
      );
      if (!saved) throw new Error('Memory create did not return a row');
      return saved;
    },
    async lookupConversationCapture(workspace, body) {
      return lookupCapture(scope(workspace), content(body).normalize('NFC'));
    },
    async captureConversation(workspace, body, capture) {
      if (!captureEmbedLocal) throw new Error('Conversation capture not enabled');
      const w = scope(workspace),
        b = content(body).normalize('NFC');
      if (
        b.length > 240 ||
        Buffer.byteLength(b) > 768 ||
        !capture ||
        typeof capture.ref !== 'string' ||
        !/^turn:[0-9a-f]{64}$/.test(capture.ref) ||
        (capture.authorizeWrite !== undefined && typeof capture.authorizeWrite !== 'function') ||
        !['preference', 'project-decision', 'working-convention'].includes(capture.category)
      )
        throw new TypeError('Invalid conversation capture');
      const id = captureId(w, b);
      const prior = () => lookupCapture(w, b);
      const known = await prior();
      if (known) return known;
      const v = await vector(b, 'document', captureEmbedLocal);
      if (capture.authorizeWrite && (await capture.authorizeWrite()) !== true)
        return { status: 'not-authorized' };
      const source = normalizeOwnerMemorySource({
        kind: 'conversation',
        ref: capture.ref,
        label:
          (capture.confirmedSuggestion === true
            ? 'Confirmed owner suggestion · '
            : 'Explicit owner request · ') + capture.category
      });
      // The primary key arbitrates concurrent contenders. Insert and revision
      // commit together; no duplicate or conflict path can touch an older row.
      const saved = one(
        (
          await db.query(
            `WITH changed AS (
      INSERT INTO owner_memory_records (workspace_id,id,body,embedding,embedding_space,source,enabled)
      VALUES ($1,$2,$3,$4::vector,$5,$6::jsonb,true)
      ON CONFLICT (workspace_id,id) DO NOTHING RETURNING *
     ), revision AS (
      INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,enabled,operation)
      SELECT workspace_id,id,version,body,source,enabled,'created' FROM changed
     ) SELECT ${fields} FROM changed`,
            [w, id, b, v, embeddingSpace, JSON.stringify(source)]
          )
        ).rows[0]
      );
      if (saved)
        return { status: 'saved', id: saved.id, version: saved.version, sha256: saved.sha256 };
      // A new statement sees the concurrent winner under READ COMMITTED,
      // including an intervening disable/delete. It is not a second write.
      const found = await prior();
      if (!found) throw new Error('Conversation capture result unknown');
      return found;
    },
    async update(workspace, id, version, body) {
      return store.edit(workspace, id, version, { body });
    },
    async configure(workspace, id, version, enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError('Invalid memory configuration');
      return store.edit(workspace, id, version, { enabled });
    },
    async edit(workspace, id, version, patch) {
      edit(id, version);
      const w = scope(workspace);
      if (
        !patch ||
        typeof patch !== 'object' ||
        Array.isArray(patch) ||
        !Object.keys(patch).length ||
        Object.keys(patch).some((k) => !['body', 'enabled'].includes(k)) ||
        (Object.hasOwn(patch, 'enabled') && typeof patch.enabled !== 'boolean')
      )
        throw new TypeError('Invalid memory configuration');
      const body = Object.hasOwn(patch, 'body') ? content(patch.body) : null;
      const current = await store.get(w, id);
      if (!current || current.version !== version) return null;
      const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
      const contentChanged = body !== null && body !== current.body;
      if (!contentChanged && enabled === current.enabled) return current;
      // Settings-only or identical-content edits never call the embedding provider.
      const v = contentChanged ? await vector(body) : null;
      // Preserves page-independent ownership and fences any deletion/reconfiguration
      // that wins while the model is embedding. Revision and change commit together.
      return one(
        (
          await db.query(
            `WITH changed AS (
    UPDATE owner_memory_records SET body=COALESCE($4::text,body),
     embedding=COALESCE($5::vector,embedding),embedding_space=COALESCE($6::text,embedding_space),
     enabled=$7,version=version+1,updated_at=now()
    WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING *
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,enabled,operation)
    SELECT workspace_id,id,version,body,source,enabled,$8 FROM changed
   ) SELECT ${fields} FROM changed`,
            [
              w,
              id,
              version,
              contentChanged ? body : null,
              v,
              contentChanged ? embeddingSpace : null,
              enabled,
              contentChanged ? 'updated' : 'configured'
            ]
          )
        ).rows[0]
      );
    },
    async remove(workspace, id, version) {
      edit(id, version);
      return !!(
        await db.query(
          `WITH changed AS (
    UPDATE owner_memory_records SET body=NULL,embedding=NULL,embedding_space=NULL,source=NULL,enabled=false,version=version+1,deleted_at=now(),updated_at=now()
    WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING *
   ), scrubbed AS (
    UPDATE owner_memory_revisions r SET body=NULL,source=NULL FROM changed c WHERE r.workspace_id=c.workspace_id AND r.id=c.id
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,enabled,operation)
    SELECT workspace_id,id,version,NULL,NULL,false,'deleted' FROM changed
   ) SELECT id FROM changed`,
          [scope(workspace), id, version]
        )
      ).rows[0];
    },
    async recall(workspace, query, options) {
      // A conversation must not send owner text to the general embedding backend.
      const encoder = options?.conversation ? captureEmbedLocal : embed;
      if (!encoder) throw new Error('OWNER_MEMORY_LOCAL_QUERY_UNAVAILABLE');
      const w = scope(workspace),
        v = await vector(content(query), 'query', encoder);
      // A nearest neighbour can still be unrelated. Only the conversational
      // projection requires cosine similarity >= 0.75, within the same space.
      const distance = 'CASE WHEN vector_dims(embedding)=$3 THEN embedding <=> $2::vector END';
      const relevance = options?.conversation ? `AND (${distance}) <= 0.25` : '';
      const scopeFilter = `workspace_id=$1 AND deleted_at IS NULL AND enabled IS TRUE AND embedding_space=$4 AND vector_dims(embedding)=$3 ${relevance}`;
      const values = [w, v, dimensions, embeddingSpace];
      if (options?.conversation && (options.order === undefined || options.order === 'diverse@1')) {
        // Rank a bounded pool only. The private embeddings remain in PostgreSQL;
        // Node receives candidate-to-candidate distances, not embedding contents.
        const { rows } = await db.query(
          `WITH candidates AS MATERIALIZED (
  SELECT ${fields}, embedding, ${distance} AS query_distance
  FROM owner_memory_records WHERE ${scopeFilter} AND octet_length(body) <= 1024
  ORDER BY query_distance,id LIMIT 16
)
SELECT ${fields}, query_distance,
  ARRAY(SELECT a.embedding <=> b.embedding FROM candidates b ORDER BY b.query_distance,b.id) AS candidate_distances
FROM candidates a ORDER BY query_distance,id`,
          values
        );
        return diversifyConversationRecall(rows)
          .filter((row) => row.enabled === true)
          .map(decode);
      }
      return (
        await db.query(
          `SELECT ${fields} FROM owner_memory_records WHERE ${scopeFilter} ORDER BY ${distance} NULLS LAST,id LIMIT 5`,
          values
        )
      ).rows
        .filter((row) => row.enabled === true)
        .map(decode);
    },
    async revalidate(workspace, entries) {
      const w = scope(workspace);
      if (!Array.isArray(entries) || entries.length > 5)
        throw new TypeError('Invalid memory selection');
      for (const entry of entries) {
        edit(entry?.id, entry?.version);
        if (!/^[a-f0-9]{64}$/.test(entry.sha256)) throw new TypeError('Invalid memory selection');
      }
      if (!entries.length) return [];
      const rows = (
        await db.query(
          `SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL AND enabled IS TRUE AND embedding_space=$3`,
          [w, entries.map((e) => e.id), embeddingSpace]
        )
      ).rows.map(decode);
      const current = new Map(rows.map((row) => [row.id, row]));
      return entries.flatMap((entry) => {
        const row = current.get(entry.id);
        return row?.enabled === true && row.version === entry.version && row.sha256 === entry.sha256
          ? [row]
          : [];
      });
    }
  };
  return Object.freeze(store);
}
