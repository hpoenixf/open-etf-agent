import { randomUUID } from 'node:crypto';

export const ownerMemorySchema = `
CREATE TABLE IF NOT EXISTS owner_memory_records (
 workspace_id text NOT NULL, id uuid NOT NULL, body text,
 embedding vector, embedding_space text, version bigint NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 PRIMARY KEY (workspace_id, id),
 CHECK ((deleted_at IS NULL AND body IS NOT NULL AND embedding IS NOT NULL AND embedding_space IS NOT NULL)
     OR (deleted_at IS NOT NULL AND body IS NULL AND embedding IS NULL AND embedding_space IS NULL))
);`;

const fields = 'id, body, version, updated_at';
export function createOwnerMemoryStore({db, embed, dimensions, embeddingSpace}) {
 if (typeof db?.query !== 'function' || typeof embed !== 'function' ||
     typeof embeddingSpace !== 'string' || !/^[a-z0-9][a-z0-9:._@/-]{0,127}$/i.test(embeddingSpace) ||
     !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096) throw new TypeError('Invalid memory store');
 const idValid = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
 const content = body => {
  if (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 8192) throw new TypeError('Invalid memory body');
  return body.trim();
 };
 const vector = async (body,kind='document') => {
  const v = await embed(body,kind);
  if (!Array.isArray(v) || v.length !== dimensions || !v.every(Number.isFinite) ||
      !v.some(n=>n!==0)) throw new Error('Invalid embedding');
  return JSON.stringify(v);
 };
 const scope = w => {
  if (typeof w !== 'string' || !w || w.length > 128) throw new TypeError('Invalid workspace');
  return w;
 };
 const edit = (id,version) => {
  if (!idValid(id) || !Number.isSafeInteger(version) || version < 1) throw new TypeError('Invalid memory identity');
 };
 const decode = row => row ? {...row, version:Number(row.version)} : null;
 return {
  async list(workspace) {
   return (await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC,id LIMIT 200`,[scope(workspace)])).rows.map(decode);
  },
  async get(workspace,id) {
   if (!idValid(id)) throw new TypeError('Invalid memory identity');
   return decode((await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL`,[scope(workspace),id])).rows[0]);
  },
  async create(workspace,body) {
   const w=scope(workspace), b=content(body), v=await vector(b);
   return decode((await db.query(`INSERT INTO owner_memory_records (workspace_id,id,body,embedding,embedding_space) VALUES ($1,$2,$3,$4::vector,$5) RETURNING ${fields}`,[w,randomUUID(),b,v,embeddingSpace])).rows[0]);
  },
  async update(workspace,id,version,body) {
   edit(id,version);
   const w=scope(workspace), b=content(body);
   const current=await this.get(w,id);
   if (!current || current.version!==version) return null;
   const v=await vector(b);
   return decode((await db.query(`UPDATE owner_memory_records SET body=$4,embedding=$5::vector,embedding_space=$6,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING ${fields}`,[w,id,version,b,v,embeddingSpace])).rows[0]);
  },
  async remove(workspace,id,version) {
   edit(id,version);
   return !!(await db.query('UPDATE owner_memory_records SET body=NULL,embedding=NULL,embedding_space=NULL,version=version+1,deleted_at=now(),updated_at=now() WHERE workspace_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL RETURNING id',[scope(workspace),id,version])).rows[0];
  },
  async recall(workspace,query) {
   const w=scope(workspace), v=await vector(content(query),'query');
   return (await db.query(`SELECT ${fields} FROM owner_memory_records WHERE workspace_id=$1 AND deleted_at IS NULL AND embedding_space=$4 AND vector_dims(embedding)=$3 ORDER BY CASE WHEN vector_dims(embedding)=$3 THEN embedding <=> $2::vector END NULLS LAST,id LIMIT 5`,[w,v,dimensions,embeddingSpace])).rows
    .map(decode);
  }
 };
}
