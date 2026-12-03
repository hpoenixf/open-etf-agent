import { randomUUID, createHash } from 'node:crypto';

// Additive migration for the existing owner-memory WIP. The migration owner
// provisions pgvector; the application query port never installs extensions.
export const ownerMemorySchema = `
CREATE TABLE IF NOT EXISTS owner_memory_records (
 workspace_id text NOT NULL, id uuid NOT NULL, body text,
 embedding vector, embedding_space text, version bigint NOT NULL DEFAULT 1,
 source jsonb, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 PRIMARY KEY (workspace_id, id),
 CHECK ((deleted_at IS NULL AND body IS NOT NULL AND embedding IS NOT NULL AND embedding_space IS NOT NULL)
     OR (deleted_at IS NOT NULL AND body IS NULL AND embedding IS NULL AND embedding_space IS NULL))
);
ALTER TABLE owner_memory_records ADD COLUMN IF NOT EXISTS source jsonb;
ALTER TABLE owner_memory_records ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE owner_memory_records ALTER COLUMN created_at SET DEFAULT now();
CREATE TABLE IF NOT EXISTS owner_memory_revisions (
 workspace_id text NOT NULL, id uuid NOT NULL, version bigint NOT NULL,
 body text, source jsonb, operation text NOT NULL CHECK(operation IN ('created','updated','deleted','migrated')),
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (workspace_id,id,version),
 FOREIGN KEY (workspace_id,id) REFERENCES owner_memory_records(workspace_id,id)
);
INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,operation,recorded_at)
 SELECT workspace_id,id,version,body,source,CASE WHEN deleted_at IS NULL THEN 'migrated' ELSE 'deleted' END,updated_at
 FROM owner_memory_records ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS owner_memory_active_workspace ON owner_memory_records(workspace_id,updated_at DESC,id) WHERE deleted_at IS NULL;
`;

const fields = 'id, body, version, source, created_at, updated_at';
export const ownerMemoryId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
const hash = text => createHash('sha256').update(text).digest('hex');
const unavailableSource = Object.freeze({kind:'legacy',available:false,label:'Source was not recorded by the earlier contract'});
const manualSource = Object.freeze({kind:'manual',ref:'explicit-user-entry',label:'Explicit user entry'});
// Source metadata comes from the trusted host, never a model claim. It contains
// a logical reference and label, not a raw prompt, path, URL or source body.
export function normalizeOwnerMemorySource(source = manualSource) {
 if (!source || typeof source !== 'object' || Array.isArray(source) ||
     Object.keys(source).sort().join(',') !== 'kind,label,ref' ||
     !['manual','conversation','import'].includes(source.kind) ||
     typeof source.ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(source.ref) ||
     typeof source.label !== 'string' || !source.label.trim() || Buffer.byteLength(source.label)>256 || /[\u0000-\u001f]/.test(source.label))
   throw new TypeError('Invalid memory source');
 return {kind:source.kind,ref:source.ref,label:source.label.trim()};
}

export function createOwnerMemoryStore({db, embed, dimensions, embeddingSpace}) {
 if (typeof db?.query !== 'function' || typeof embed !== 'function' ||
     typeof embeddingSpace !== 'string' || !/^[a-z0-9][a-z0-9:._@/-]{0,127}$/i.test(embeddingSpace) ||
     !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096) throw new TypeError('Invalid memory store');
 const content = body => {
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 8192) throw new TypeError('Invalid memory body');
  return body.trim();
 };
 const vector = async (body,kind='document') => {
  const v = await embed(body,kind);
  if (!Array.isArray(v) || v.length !== dimensions || !v.every(Number.isFinite) || !v.some(n=>n!==0)) throw new Error('Invalid embedding');
  return JSON.stringify(v);
 };
 const scope = w => {
  if (typeof w !== 'string' || !w || w.length > 128 || /[\u0000-\u001f]/.test(w)) throw new TypeError('Invalid workspace');
  return w;
 };
 const identity = id => { if (!ownerMemoryId(id)) throw new TypeError('Invalid memory identity'); return id; };
 const edit = (id,version) => {
  identity(id); if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Invalid memory identity');
 };
 const decode = row => {
  if (!row) return null;
  const version=Number(row.version); if (!Number.isSafeInteger(version)||version<1) throw new Error('Invalid memory revision');
  return {...row,version,source:row.source??{...unavailableSource},...(typeof row.body==='string'?{sha256:hash(row.body)}:{})};
 };
 const store = {
  embeddingSpace,
  async list(workspace) {
   return (await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 200`,[scope(workspace)])).rows.map(decode);
  },
  async get(workspace,id) {
   return decode((await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL`,[scope(workspace),identity(id)])).rows[0]);
  },
  async source(workspace,id) {
   const row=await store.get(workspace,id); return row?{id:row.id,version:row.version,source:row.source}:null;
  },
  async history(workspace,id) {
   const rows=(await db.query(`SELECT r.id,r.version,r.body,r.source,r.operation,r.recorded_at
    FROM owner_memory_revisions r JOIN owner_memory_records m USING(workspace_id,id)
    WHERE r.workspace_id=$1 AND r.id=$2 AND m.deleted_at IS NULL ORDER BY r.version DESC LIMIT 200`,[scope(workspace),identity(id)])).rows;
   return rows.map(decode);
  },
  async create(workspace,body,{source}={}) {
   const w=scope(workspace), b=content(body), origin=normalizeOwnerMemorySource(source), v=await vector(b);
   return decode((await db.query(`WITH changed AS (
    INSERT INTO owner_memory_records (workspace_id,id,body,embedding,embedding_space,source) VALUES ($1,$2,$3,$4::vector,$5,$6::jsonb) RETURNING *
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,operation)
    SELECT workspace_id,id,version,body,source,'created' FROM changed
   ) SELECT ${fields} FROM changed`,[w,randomUUID(),b,v,embeddingSpace,JSON.stringify(origin)])).rows[0]);
  },
  async update(workspace,id,version,body) {
   edit(id,version); const w=scope(workspace), b=content(body);
   const current=await store.get(w,id); if (!current || current.version!==version) return null;
   const v=await vector(b);
   // Recheck after embedding: a concurrent delete cannot be resurrected by a
   // model that finishes late. The revision and current row commit together.
   return decode((await db.query(`WITH changed AS (
    UPDATE owner_memory_records SET body=$4,embedding=$5::vector,embedding_space=$6,version=version+1,updated_at=now()
    WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING *
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,operation)
    SELECT workspace_id,id,version,body,source,'updated' FROM changed
   ) SELECT ${fields} FROM changed`,[w,id,version,b,v,embeddingSpace])).rows[0]);
  },
  async remove(workspace,id,version) {
   edit(id,version);
   return !!(await db.query(`WITH changed AS (
    UPDATE owner_memory_records SET body=NULL,embedding=NULL,embedding_space=NULL,source=NULL,version=version+1,deleted_at=now(),updated_at=now()
    WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING *
   ), scrubbed AS (
    UPDATE owner_memory_revisions r SET body=NULL,source=NULL FROM changed c WHERE r.workspace_id=c.workspace_id AND r.id=c.id
   ), revision AS (
    INSERT INTO owner_memory_revisions(workspace_id,id,version,body,source,operation)
    SELECT workspace_id,id,version,NULL,NULL,'deleted' FROM changed
   ) SELECT id FROM changed`,[scope(workspace),id,version])).rows[0];
  },
  async recall(workspace,query) {
   const w=scope(workspace), v=await vector(content(query),'query');
   return (await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND deleted_at IS NULL AND embedding_space=$4 AND vector_dims(embedding)=$3 ORDER BY CASE WHEN vector_dims(embedding)=$3 THEN embedding <=> $2::vector END NULLS LAST,id LIMIT 5`,[w,v,dimensions,embeddingSpace])).rows.map(decode);
  },
  async revalidate(workspace,entries) {
   const w=scope(workspace);
   if(!Array.isArray(entries)||entries.length>5)throw new TypeError('Invalid memory selection');
   for(const entry of entries){edit(entry?.id,entry?.version);if(!/^[a-f0-9]{64}$/.test(entry.sha256))throw new TypeError('Invalid memory selection');}
   if(!entries.length)return [];
   const rows=(await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL AND embedding_space=$3`,[w,entries.map(e=>e.id),embeddingSpace])).rows.map(decode);
   const current=new Map(rows.map(row=>[row.id,row]));
   return entries.flatMap(entry=>{const row=current.get(entry.id);return row&&row.version===entry.version&&row.sha256===entry.sha256?[row]:[];});
  }
 };
 return Object.freeze(store);
}
