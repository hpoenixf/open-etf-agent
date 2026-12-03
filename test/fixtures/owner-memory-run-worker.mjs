import {readFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openOwnerMemoryHost} from '../../src/owner-memory-cli.mjs';
import {createOwnerMemoryContext} from '../../src/owner-memory-runtime.mjs';
import {run,submitRun} from '../../src/runtime.mjs';
import {openSession} from '../../src/session.mjs';
import {PUBLICATION_BINDING} from '../../src/publication.mjs';

const [configFile,role='owner',stateDirectory,action='run']=process.argv.slice(2);
const host=await openOwnerMemoryHost(JSON.parse(await readFile(configFile,'utf8')));
const root=stateDirectory??await mkdtemp(join(tmpdir(),'owner-memory-worker-'));
await mkdir(root,{recursive:true});
const store=await openSession({directory:join(root,'session')});
try{
 const runId='owner-memory-fixture';
 const prior=action==='resume'?store.inspect(runId):null;
 const selection=prior?.definition.config.workingInput?.ownerMemory;
 const ownerMemory=await createOwnerMemoryContext({store:host.store,session:{...host.session,role},query:'remembered formatting preference',personalDataApproved:true,...(selection?{selection}:{})});
 let entries=[];
 const options={question:'What formatting preference did I save?',outputRoot:join(root,'runs'),allowedTools:[],publication:true,directResponses:true,
  ...(ownerMemory?{workingInput:{ownerMemory}}:{}),gateway:{mode:'fixture',async next({messages}){
   const projection=messages.find(m=>m.ownerMemoryProjection?.kind==='owner-memory-projection@1');
   if(projection)entries=JSON.parse(projection.content.slice(projection.content.indexOf('\n')+1)).entries;
   return {kind:'final',text:entries.length?'Synthetic memory was supplied.':'No saved preference was supplied.'};
  }},durable:{store,runId,grantId:'synthetic-owner-memory-grant',rootLimits:{model:3,tool:3},bindings:{gateway:{mode:'fixture',provider:'synthetic',protocol:'fixture@1',model:'owner-memory-worker',version:'1'},plugins:[],adapters:[PUBLICATION_BINDING]}}};
 if(action!=='resume')await submitRun(options);
 const result=action==='submit'?{status:'submitted',answer:null}:await run(options);
 const persisted=store.inspect(runId);
 process.stdout.write(JSON.stringify({pid:process.pid,status:result.status,answer:result.answer,entries,selection:persisted.definition.config.workingInput?.ownerMemory??null,published:!!store.publication(runId),rootUsage:persisted.rootUsage})+'\n');
}finally{store.close();await host.close();if(!stateDirectory)await rm(root,{recursive:true,force:true});}
