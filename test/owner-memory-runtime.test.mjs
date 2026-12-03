import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createOwnerMemoryContext,projectOwnerMemory} from '../src/owner-memory-runtime.mjs';
import {runOwnerMemoryCli} from '../src/owner-memory-cli.mjs';
import {createOwnerMemoryHandler} from '../src/owner-memory-http.mjs';
import {run,submitRun} from '../src/runtime.mjs';
import {openSession} from '../src/session.mjs';
import {PUBLICATION_BINDING} from '../src/publication.mjs';

const id='ba2371c5-3333-4444-8888-111111111111';
const session={role:'owner',workspaceId:'synthetic-owner-a'};
const digest=t=>createHash('sha256').update(t).digest('hex');
const row=(body,version=1)=>({id,body,version,sha256:digest(body),source:{kind:'manual',ref:'fixture',label:'Synthetic user entry'}});
function fixture(){
 let current=row('SYNTHETIC_OLD_VALUE'),reads=0,unavailable=false;
 return {get reads(){return reads;},set current(value){current=value;},set unavailable(value){unavailable=value;},store:{embeddingSpace:'fixture-v1',
  async recall(w){reads++;assert.equal(w,session.workspaceId);if(unavailable)throw Error('provider private error');return current?[current]:[];},
  async revalidate(w,entries){reads++;assert.equal(w,session.workspaceId);if(unavailable)throw Error('database secret');return current&&entries.some(e=>e.id===id&&e.version===current.version&&e.sha256===current.sha256)?[current]:[];}
 }};
}
const context=(f,extra={})=>createOwnerMemoryContext({store:f.store,session,query:'format preference',personalDataApproved:true,...extra});

test('owner recall is suppressed before IO for guest, temporary and public-only runs',async()=>{
 const f=fixture();
 for(const extra of [{session:{role:'guest',workspaceId:session.workspaceId}},{temporary:true},{personalDataApproved:false},{session:null}])assert.equal(await context(f,extra),null);
 assert.equal(f.reads,0);
});

test('new conversations use current revision; frozen selection cannot resurrect old text',async()=>{
 const f=fixture(),question=[{role:'user',content:'A user question that must stay exact'}];
 const first=await context(f),binding=first.binding;
 const original=await projectOwnerMemory(first,question);
 assert.match(JSON.stringify(original.messages),/SYNTHETIC_OLD_VALUE/);
 assert.deepEqual(original.messages[0],question[0]);
 f.current=row('SYNTHETIC_NEW_VALUE',2);
 const stale=await projectOwnerMemory(first,original.messages);
 assert.doesNotMatch(JSON.stringify(stale.messages),/SYNTHETIC_OLD_VALUE|SYNTHETIC_NEW_VALUE/);
 assert.equal(stale.status,'superseded-or-forgotten');
 const second=await context(f),revised=await projectOwnerMemory(second,question);
 assert.match(JSON.stringify(revised.messages),/SYNTHETIC_NEW_VALUE/);
 assert.doesNotMatch(JSON.stringify(revised.messages),/SYNTHETIC_OLD_VALUE/);
 f.current=null;
 const resumed=await context(f,{selection:binding});
 assert.doesNotMatch(JSON.stringify((await projectOwnerMemory(resumed,original.messages)).messages),/SYNTHETIC_OLD_VALUE/);
 assert.deepEqual(question,[{role:'user',content:'A user question that must stay exact'}]);
 assert.match(JSON.stringify(original.messages),/SYNTHETIC_OLD_VALUE/); // immutable original
});

test('content checks are local to memory, unavailable storage preserves actual runtime answer',async()=>{
 const f=fixture(),memory=await context(f),root=await mkdtemp(join(tmpdir(),'owner-memory-unit-'));
 f.unavailable=true;
 let observed;
 try{
  const result=await run({question:'Give the independently available answer',outputRoot:root,allowedTools:[],workingInput:{ownerMemory:memory},gateway:{mode:'fixture',async next({messages}){observed=messages;return {kind:'final',text:'The independent answer remains available.'};}}});
  assert.equal(result.status,'completed');assert.match(result.answer,/independent answer/);
  assert.doesNotMatch(JSON.stringify(observed),/SYNTHETIC_OLD_VALUE|database secret/);
  assert.match(JSON.stringify(observed),/unavailable/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('runtime dispatch receives a separate current envelope and rejects forged contexts',async()=>{
 const f=fixture(),root=await mkdtemp(join(tmpdir(),'owner-memory-dispatch-')),memory=await context(f);
 try{
  const requests=[];
  const result=await run({question:'Use remembered format',outputRoot:root,allowedTools:[],workingInput:{ownerMemory:memory},gateway:{mode:'fixture',async next(request){requests.push(request.messages);return {kind:'final',text:'Synthetic reply'};}}});
  assert.equal(result.status,'completed');assert.equal(requests[0][0].content,'Use remembered format');
  assert.match(JSON.stringify(requests[0]),/SYNTHETIC_OLD_VALUE/);
  await assert.rejects(run({question:'Q',outputRoot:root,workingInput:{ownerMemory:{binding:memory.binding,project:memory.project}},gateway:{next(){}}}),e=>e.code==='INVALID_OWNER_MEMORY');
  const bad={...memory.binding,scope:'wrong'};
  await assert.rejects(context(f,{selection:bad}),/binding/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('optional recall yields to the measured input envelope and retains task-time position',async()=>{
 const f=fixture(),memory=await context(f),question=[{role:'user',content:'Q'},{role:'system',content:'unchanged task-time'}];
 const result=await projectOwnerMemory(memory,question,{maxBytes:Buffer.byteLength(JSON.stringify(question))+10});
 assert.deepEqual(result.messages,question);assert.equal(result.status,'capacity-limited');
 const normal=await projectOwnerMemory(memory,question);
 assert.deepEqual(normal.messages.slice(0,2),question);
 const unsupported=await context(f,{query:'x'.repeat(513)});
 assert.equal((await projectOwnerMemory(unsupported,question)).status,'query-unsupported');
});

test('API source/revisions use verified owner; manual creates cannot forge source metadata',async()=>{
 const calls=[],record=row('synthetic');
 const store={get:async(w)=>{calls.push(w);return record;},source:async(w)=>{calls.push(w);return {id,version:1,source:record.source};},history:async(w)=>{calls.push(w);return [record];},create:async()=>{throw Error('should not run');}};
 const handler=createOwnerMemoryHandler({store,trustedOrigin:'https://owner.example',resolveSession:r=>r.headers.get('role')==='owner'?session:{role:'guest'}});
 const req=(path,role='owner',method='GET',body)=>handler(new Request('https://owner.example/api/owner/memories'+path,{method,headers:{role,origin:'https://owner.example','content-type':'application/json'},body:body?JSON.stringify(body):undefined}));
 assert.equal((await req('/'+id+'/source','guest')).status,404);assert.equal(calls.length,0);
 const source=await req('/'+id+'/source');assert.equal(source.status,200);assert.equal((await source.json()).source.ref,'fixture');
 assert.equal((await req('/'+id+'/revisions')).status,200);assert.ok(calls.every(w=>w===session.workspaceId));
 assert.equal((await req('','owner','POST',{body:'x',source:{kind:'conversation',ref:'forged',label:'forged'}})).status,400);
 assert.equal((await req('/'+id+'/source','owner','DELETE',{version:1})).status,405);
});

test('CLI validates versions and reports errors without database or provider details',async()=>{
 const root=await mkdtemp(join(tmpdir(),'owner-memory-cli-'));let output='',errors='',closed=0;
 const capture={stdout:{write:t=>output+=t},stderr:{write:t=>errors+=t}};
 try{
  await writeFile(join(root,'host.json'),'{}');
  const openHost=async()=>({session,store:{get:async()=>{throw Error('postgres://secret@host');}},close:async()=>{closed++;}});
  assert.equal(await runOwnerMemoryCli(['get','--config',join(root,'host.json'),'--id',id],{...capture,openHost}),1);
  assert.equal(closed,1);assert.equal(output,'');assert.doesNotMatch(errors,/postgres|secret|host/);assert.match(errors,/OWNER_MEMORY_UNAVAILABLE/);
  errors='';
  assert.equal(await runOwnerMemoryCli(['delete','--config',join(root,'host.json'),'--id',id,'--version','1.5'],{...capture,openHost}),1);
  assert.match(errors,/OWNER_MEMORY_ARGUMENTS/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('durable Session accepts only exact owner memory binding; Responses keeps other working-input restrictions',async()=>{
 const f=fixture(),memory=await context(f),root=await mkdtemp(join(tmpdir(),'owner-memory-session-'));
 const store=await openSession({directory:join(root,'session')});
 try{
  const saved=await submitRun({question:'Synthetic durable owner memory',outputRoot:join(root,'runs'),allowedTools:[],publication:true,directResponses:true,workingInput:{ownerMemory:memory},gateway:{mode:'fixture',next(){throw Error('must not dispatch');}},durable:{store,runId:'owner-memory-binding',grantId:'synthetic-owner-memory-grant',bindings:{gateway:{mode:'fixture',provider:'synthetic',protocol:'fixture@1',model:'synthetic',version:'1'},plugins:[],adapters:[PUBLICATION_BINDING]},rootLimits:{model:2,tool:2}}});
  assert.deepEqual(saved.definition.config.workingInput.ownerMemory,memory.binding);assert.equal(saved.rootUsage.model,0);
  for(const workingInput of [
   {ownerMemory:{...memory.binding,body:'untrusted text'}},
   {ownerMemory:{...memory.binding,entries:[{...memory.binding.entries[0],version:0}]}},
   {ownerMemory:memory.binding,compaction:{version:'gateway-history-compaction@2',thresholdBytes:2000,maxSummaryRounds:1}},
   {memoryLibraryId:'legacy-library'},
  ])assert.throws(()=>store.create({directory:root,definition:{...saved.definition,config:{...saved.definition.config,workingInput}},snapshot:saved.snapshot}),/INVALID_DEFINITION/);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
