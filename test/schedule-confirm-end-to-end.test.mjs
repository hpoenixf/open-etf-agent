import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createResearchProject} from '../src/research-project.mjs';
import {importProjectSources} from '../src/project-sources.mjs';
import {listScheduledTasks} from '../src/scheduled-tasks.mjs';
import {previewScheduleDraft} from '../src/schedule-draft.mjs';
import {createScheduleConfirmHandler} from '../src/schedule-confirm-http.mjs';
import {createOnceScheduleConfirmer} from '../src/schedule-draft-confirm.mjs';
import {createNativeOnceSchedulePort} from '../src/schedule-once-native.mjs';

test('HTTP owner confirmation persists a single occurrence across concurrent submits and reopening',async()=>{
 await mkdir('test-output',{recursive:true});
 const projectDir=await mkdtemp(resolve('test-output/schedule-confirm-end-to-end-'));
 try{
  await createResearchProject({directory:projectDir,config:{schemaVersion:'research-project@1',
   gateway:{mode:'fixture',provider:'test',protocol:'fixture@1',model:'synthetic'},capabilities:['report','schedule']}});
  const sourceFile=join(projectDir,'fixture.md');
  await writeFile(sourceFile,'Synthetic test input.');
  const source=await importProjectSources({projectDir,files:[sourceFile]});
  const scope={workspaceId:'fixture-owner',conversationId:'fixture-conversation',draftId:'fixture-draft'};
  const draft={...scope,revision:2,...previewScheduleDraft({
   question:'Summarize the synthetic input.',timing:{kind:'relative',amount:30,unit:'minute'}},
  {nowMs:Date.now(),timeZone:'UTC'})};
  const origin='https://schedule-fixture.example';
  const open=(role,workspaceId=scope.workspaceId,stored=draft)=>createScheduleConfirmHandler({
   trustedOrigin:origin,resolveSession:async()=>({role,workspaceId}),
   confirm:createOnceScheduleConfirmer({maxLatenessMs:60_000,
    readDraft:async query=>query.workspaceId===scope.workspaceId?stored:null,
    confirmOnce:createNativeOnceSchedulePort({resolveProject:async query=>{
     assert.deepEqual(query,{workspaceId:scope.workspaceId,conversationId:scope.conversationId});
     return {projectDir,sourceManifestSha256:source.manifestSha256};
    }})})});
  const send=(handle,fields={})=>handle(new Request(origin+'/api/schedule-management/confirm-once',{
   method:'POST',headers:{origin,'content-type':'application/json'},
   body:JSON.stringify({conversationId:scope.conversationId,draftId:scope.draftId,revision:2,confirm:true,...fields})}));
  assert.equal((await send(open('guest'))).status,404);
  assert.equal((await send(open('owner','other-workspace'))).status,404);
  assert.equal((await send(open('owner'),{revision:1})).status,409);
  assert.equal((await send(open('owner'),{confirm:false})).status,400);
  assert.equal((await listScheduledTasks({projectDir})).items.length,0);

  const owner=open('owner');
  const replies=await Promise.all(Array.from({length:6},()=>send(owner)));
  assert.deepEqual(replies.map(x=>x.status),Array(6).fill(200));
  const receipts=await Promise.all(replies.map(x=>x.json()));
  const [first]=receipts;
  assert.deepEqual(receipts,Array(6).fill(first));
  assert.deepEqual(Object.keys(first).sort(),['runId','scheduledAt','state']);
  assert.equal(first.state,'confirmed');
  assert.equal(first.scheduledAt,draft.scheduledAt);
  const {items}=await listScheduledTasks({projectDir});
  assert.equal(items.length,1);
  assert.equal(items[0].definition.runId,first.runId);
  assert.equal(items[0].definition.schedule.scheduledInstant,draft.scheduledAt);
  assert.deepEqual(await (await send(open('owner'))).json(),first);
 }finally{await rm(projectDir,{recursive:true,force:true});}
});
