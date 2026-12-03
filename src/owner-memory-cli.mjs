import {open,constants} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createOwnerMemoryStore,ownerMemorySchema} from './owner-memory-pg.mjs';
import {createProjectLocalEmbedding} from './local-knowledge-runtime.mjs';
import {bindOwnerMemoryLocalEmbedding} from './owner-memory-local-embedding.mjs';
import {createOwnerMemoryContext,projectOwnerMemory} from './owner-memory-runtime.mjs';

export const OWNER_MEMORY_HELP=`Owner memory CLI (trusted local operator, JSON output)
  node src/owner-memory-cli.mjs schema
  node src/owner-memory-cli.mjs list --config host.json
  node src/owner-memory-cli.mjs create --config host.json --body-file preference.txt
  node src/owner-memory-cli.mjs get|source|history --config host.json --id UUID
  node src/owner-memory-cli.mjs update --config host.json --id UUID --version 1 --body-file preference.txt
  node src/owner-memory-cli.mjs delete --config host.json --id UUID --version 2
  node src/owner-memory-cli.mjs recall|preview --config host.json --query-file question.txt

host.json: {"schemaVersion":"owner-memory-host@1","workspaceId":"trusted-owner",
 "databaseEnv":"OWNER_MEMORY_DATABASE_URL","embedding":{"kind":"local","mapping":{...},"profile":{...}}}
Use the existing pinned local-embedding-runtime@1 mapping and model profile.
The connection string is read only from the named environment variable.
schema prints the additive SQL; the migration owner provisions pgvector and applies it.
No command automatically changes schema or exposes a network listener.
`;
const fail=code=>{throw Object.assign(new Error(code),{code});};
async function input(path,limit){
 const file=await open(resolve(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const stat=await file.stat();if(!stat.isFile()||stat.size>limit)fail('OWNER_MEMORY_INPUT');const bytes=await file.readFile();if(bytes.length>limit)fail('OWNER_MEMORY_INPUT');return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 finally{await file.close();}
}
export async function openOwnerMemoryHost(config,{env=process.env}={}){
 if(config?.schemaVersion!=='owner-memory-host@1'||Object.keys(config).sort().join(',')!=='databaseEnv,embedding,schemaVersion,workspaceId'||
    typeof config.workspaceId!=='string'||!config.workspaceId||config.workspaceId.length>128||
    typeof config.databaseEnv!=='string'||!/^[A-Z][A-Z0-9_]{0,99}$/.test(config.databaseEnv)||typeof env[config.databaseEnv]!=='string')fail('OWNER_MEMORY_CONFIG');
 let backend,binding,db;
 try{
  if(config.embedding?.kind==='local'){
   if(Object.keys(config.embedding).sort().join(',')!=='kind,mapping,profile')fail('OWNER_MEMORY_CONFIG');
   backend=await createProjectLocalEmbedding({mapping:config.embedding.mapping,profile:config.embedding.profile,timeoutMs:30000});
   binding=bindOwnerMemoryLocalEmbedding(backend,config.embedding.profile);
  }else if(config.embedding?.kind==='synthetic-test'&&env.OPEN_ETF_OWNER_MEMORY_SYNTHETIC==='1'&&Object.keys(config.embedding).join(',')==='kind'){
   // Test-only deterministic vectors are never represented as an embedding model.
   binding={dimensions:8,embeddingSpace:'synthetic-test-v1',embed:async text=>[...createHash('sha256').update(text).digest().subarray(0,8)].map(v=>v/255+0.01)};
  }else fail('OWNER_MEMORY_CONFIG');
  const {Client}=await import('pg');
  db=new Client({connectionString:env[config.databaseEnv],application_name:'open-etf-owner-memory',connectionTimeoutMillis:5000,statement_timeout:10000});
  await db.connect();
  return {store:createOwnerMemoryStore({db,...binding}),session:Object.freeze({role:'owner',workspaceId:config.workspaceId}),close:async()=>{await db.end();await backend?.close();}};
 }catch(error){await db?.end().catch(()=>{});await backend?.close().catch(()=>{});throw error;}
}

export async function runOwnerMemoryCli(args,{stdout=process.stdout,stderr=process.stderr,env=process.env,openHost=openOwnerMemoryHost}={}){
 let host;
 try{
  if(args.length===0||args[0]==='help'||args[0]==='--help'){stdout.write(OWNER_MEMORY_HELP);return 0;}
  const [command,...rest]=args;
  if(command==='schema'){if(rest.length)fail('OWNER_MEMORY_ARGUMENTS');stdout.write(ownerMemorySchema+'\n');return 0;}
  const required={list:[],get:['id'],source:['id'],history:['id'],create:['body-file'],update:['id','version','body-file'],delete:['id','version'],recall:['query-file'],preview:['query-file']};
  if(!Object.hasOwn(required,command))fail('OWNER_MEMORY_ARGUMENTS');
  const flags={};
  for(let i=0;i<rest.length;i+=2){const key=rest[i];if(!key.startsWith('--')||!rest[i+1]||rest[i+1].startsWith('--')||Object.hasOwn(flags,key.slice(2)))fail('OWNER_MEMORY_ARGUMENTS');flags[key.slice(2)]=rest[i+1];}
  if(Object.keys(flags).sort().join(',')!==['config',...required[command]].sort().join(','))fail('OWNER_MEMORY_ARGUMENTS');
  const config=JSON.parse(await input(flags.config,65536));
  host=await openHost(config,{env});
  if(host.session?.role!=='owner'||!host.session.workspaceId)fail('OWNER_MEMORY_NOT_AUTHORIZED');
  const {store,session}=host,w=session.workspaceId;
  let result;
  if(command==='list')result={memories:await store.list(w)};
  if(command==='get')result=await store.get(w,flags.id);
  if(command==='source')result=await store.source(w,flags.id);
  if(command==='history')result=await store.get(w,flags.id)?{revisions:await store.history(w,flags.id)}:null;
  if(command==='create')result=await store.create(w,await input(flags['body-file'],8192));
  if(command==='update'||command==='delete'){
   if(!/^[1-9][0-9]*$/.test(flags.version)||!Number.isSafeInteger(Number(flags.version)))fail('OWNER_MEMORY_ARGUMENTS');
   result=command==='update'?await store.update(w,flags.id,Number(flags.version),await input(flags['body-file'],8192)):
     await store.remove(w,flags.id,Number(flags.version))?{deleted:true,id:flags.id}:null;
   if(!result)fail('OWNER_MEMORY_STALE_OR_MISSING');
  }
  if(command==='recall'||command==='preview'){
   const query=await input(flags['query-file'],512);
   const context=await createOwnerMemoryContext({store,session,query,personalDataApproved:true});
   result=await projectOwnerMemory(context,[{role:'user',content:query}]);
   if(command==='recall')result={status:result.status,selection:context.binding};
  }
  if(result===null)fail('OWNER_MEMORY_NOT_FOUND');
  stdout.write(JSON.stringify(result)+'\n');return 0;
 }catch(error){const code=/^OWNER_MEMORY_[A-Z_]+$/.test(error?.code)?error.code:error instanceof TypeError?'OWNER_MEMORY_INPUT':'OWNER_MEMORY_UNAVAILABLE';stderr.write(JSON.stringify({error:code})+'\n');return 1;}
 finally{await host?.close().catch(()=>{});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)process.exitCode=await runOwnerMemoryCli(process.argv.slice(2));
