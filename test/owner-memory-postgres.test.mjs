import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Client} from 'pg';
import {ownerMemorySchema,createOwnerMemoryStore} from '../src/owner-memory-pg.mjs';
import {createOwnerMemoryHandler} from '../src/owner-memory-http.mjs';
import {openOwnerMemoryHost} from '../src/owner-memory-cli.mjs';

const execute=promisify(execFile);
const cwd=fileURLToPath(new URL('../',import.meta.url));
const connectionString=process.env.OPEN_ETF_OWNER_MEMORY_TEST_URL;
const enabled=Boolean(connectionString)&&process.env.OPEN_ETF_OWNER_MEMORY_TEST_ISOLATED==='1';

test('PostgreSQL/pgvector lifecycle: CLI → HTTP CRUD → fresh Runtime processes → forgotten after restart', {skip:!enabled},async(t)=>{
 const url=new URL(connectionString);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname),'qualification database must be local');
 assert.match(url.pathname,/^\/owner_memory_qualification_[a-z0-9]+$/,'dedicated disposable database required');
 const db=new Client({connectionString});await db.connect();
 const root=await mkdtemp(join(tmpdir(),'owner-memory-pg-'));
 let host,server;
 try{
  assert.equal((await db.query("SELECT to_regclass('owner_memory_records') AS existing")).rows[0].existing,null,'fresh database required');
  await db.query('CREATE EXTENSION IF NOT EXISTS vector');
  // Reproduce the original WIP table, including an existing revision with no
  // provenance. An upgrade must retain it without inventing creation metadata.
  await db.query(`CREATE TABLE owner_memory_records (
   workspace_id text NOT NULL,id uuid NOT NULL,body text,embedding vector,embedding_space text,
   version bigint NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now(),deleted_at timestamptz,
   PRIMARY KEY(workspace_id,id));
   INSERT INTO owner_memory_records(workspace_id,id,body,embedding,embedding_space,version)
   VALUES('synthetic-legacy','11111111-1111-4111-8111-111111111111','SYNTHETIC_LEGACY','[1,0]','legacy-space',7)`);
  await db.query(ownerMemorySchema);
  const version=(await db.query("SELECT extversion FROM pg_extension WHERE extname='vector'")).rows[0].extversion;
  assert.ok(version);
  t.diagnostic('PostgreSQL '+(await db.query('SHOW server_version')).rows[0].server_version+'; pgvector '+version);
  const legacyStore=createOwnerMemoryStore({db,dimensions:2,embeddingSpace:'legacy-space',embed:async()=>[1,0]});
  const legacy=await legacyStore.get('synthetic-legacy','11111111-1111-4111-8111-111111111111');
  assert.equal(legacy.version,7);assert.equal(legacy.source.available,false);assert.equal(legacy.created_at,null);
  assert.equal((await legacyStore.history('synthetic-legacy',legacy.id))[0].operation,'migrated');
  assert.equal(await legacyStore.remove('synthetic-legacy',legacy.id,7),true);
  const config={schemaVersion:'owner-memory-host@1',workspaceId:'synthetic-owner-a',databaseEnv:'OPEN_ETF_OWNER_MEMORY_TEST_URL',embedding:{kind:'synthetic-test'}};
  const env={...process.env,OPEN_ETF_OWNER_MEMORY_SYNTHETIC:'1'};
  const configFile=join(root,'host.json'),bodyFile=join(root,'body.txt');
  await writeFile(configFile,JSON.stringify(config));await writeFile(bodyFile,'SYNTHETIC_OLD_PREFERENCE');
  const child=async args=>{
   let response;try{response=await execute(process.execPath,args,{cwd,env,maxBuffer:1024*1024});}catch(error){throw new Error('Synthetic child process failed with exit '+error.code);}
   return JSON.parse(response.stdout);
  };
  const cli=(command,args=[])=>child(['src/owner-memory-cli.mjs',command,'--config',configFile,...args]);
  const created=await cli('create',['--body-file',bodyFile]);assert.equal(created.version,1);assert.equal(created.source.kind,'manual');
  await db.query(ownerMemorySchema); // additive migration is idempotent and retains the write
  assert.equal((await cli('get',['--id',created.id])).body,'SYNTHETIC_OLD_PREFERENCE');
  const readFirst=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile]);
  assert.equal(readFirst.status,'completed');assert.equal(readFirst.entries[0].text,'SYNTHETIC_OLD_PREFERENCE');assert.equal(readFirst.published,true);
  host=await openOwnerMemoryHost(config,{env});
  let handler;
  server=createServer(async(req,res)=>{
   try{const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks);const request=new Request(origin+req.url,{method:req.method,headers:req.headers,...(body.length?{body,duplex:'half'}:{})});const response=await handler(request);res.writeHead(response?.status??404,response?Object.fromEntries(response.headers):{});res.end(response?Buffer.from(await response.arrayBuffer()):undefined);}
   catch{res.writeHead(500);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  handler=createOwnerMemoryHandler({trustedOrigin:origin,store:host.store,resolveSession:req=>({role:req.headers.get('x-fixture-role'),workspaceId:req.headers.get('x-fixture-owner')==='b'?'synthetic-owner-b':'synthetic-owner-a'})});
  const request=(method,path='',body,role='owner',owner='a')=>fetch(origin+'/api/owner/memories'+path,{method,headers:{origin,'content-type':'application/json','x-fixture-role':role,'x-fixture-owner':owner},...(body===undefined?{}:{body:JSON.stringify(body)})});
  assert.equal((await request('GET','/'+created.id,undefined,'guest')).status,404);
  assert.equal((await request('GET','/'+created.id,undefined,'owner','b')).status,404);
  assert.equal((await (await request('GET','/'+created.id+'/source')).json()).source.kind,'manual');
  const patch=await request('PATCH','/'+created.id,{body:'SYNTHETIC_NEW_PREFERENCE',version:1});assert.equal(patch.status,200);assert.equal((await patch.json()).version,2);
  assert.equal((await request('PATCH','/'+created.id,{body:'stale',version:1})).status,409);
  const history=await (await request('GET','/'+created.id+'/revisions')).json();assert.deepEqual(history.revisions.map(r=>r.version),[2,1]);
  const readSecond=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile]);
  assert.notEqual(readFirst.pid,readSecond.pid);assert.equal(readSecond.entries[0].text,'SYNTHETIC_NEW_PREFERENCE');assert.doesNotMatch(JSON.stringify(readSecond),/SYNTHETIC_OLD_PREFERENCE/);
  const guest=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile,'guest']);assert.equal(guest.status,'completed');assert.deepEqual(guest.entries,[]);
  const pendingDirectory=join(root,'pending-session');
  const submitted=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile,'owner',pendingDirectory,'submit']);
  assert.equal(submitted.status,'submitted');assert.equal(submitted.selection.entries[0].version,2);assert.equal(submitted.rootUsage.model,0);
  assert.equal((await request('DELETE','/'+created.id,{version:2})).status,204);
  assert.equal((await request('GET','/'+created.id+'/revisions')).status,404);
  await host.close();host=null;
  await new Promise(resolve=>server.close(resolve));server=null;
  const readRestarted=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile]);
  assert.notEqual(readRestarted.pid,readSecond.pid);assert.equal(readRestarted.status,'completed');assert.deepEqual(readRestarted.entries,[]);
  const resumed=await child(['test/fixtures/owner-memory-run-worker.mjs',configFile,'owner',pendingDirectory,'resume']);
  assert.notEqual(resumed.pid,submitted.pid);assert.deepEqual(resumed.selection,submitted.selection);assert.equal(resumed.status,'completed');assert.deepEqual(resumed.entries,[]);assert.equal(resumed.rootUsage.model,1);assert.equal(resumed.published,true);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM owner_memory_revisions WHERE id=$1 AND (body IS NOT NULL OR source IS NOT NULL)',[created.id])).rows[0].n,0);
  assert.equal((await db.query('SELECT embedding IS NULL AS scrubbed FROM owner_memory_records WHERE id=$1',[created.id])).rows[0].scrubbed,true);
  // A real concurrent delete wins while an edit's embedding is still running.
  const basic=createOwnerMemoryStore({db,dimensions:2,embeddingSpace:'race-fixture',embed:async()=>[1,0]});
  const raced=await basic.create('synthetic-owner-a','SYNTHETIC_RACE_OLD');
  let release,started;const running=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
  const slow=createOwnerMemoryStore({db,dimensions:2,embeddingSpace:'race-fixture',embed:async()=>{started();await gate;return [0,1];}});
  const edit=slow.update('synthetic-owner-a',raced.id,1,'SYNTHETIC_RACE_NEW');await running;
  assert.equal(await basic.remove('synthetic-owner-a',raced.id,1),true);release();assert.equal(await edit,null);
  assert.deepEqual(await basic.recall('synthetic-owner-a','test'),[]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM owner_memory_revisions WHERE body IS NOT NULL')).rows[0].n,0);
 }finally{
  await host?.close();if(server)await new Promise(resolve=>server.close(resolve));await db.end();await rm(root,{recursive:true,force:true});
 }
});
