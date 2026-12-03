import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {startLocalGui} from '../src/gui-server.mjs';
import {listResearchResults,readResearchResult,organizeResearchResult} from '../src/research-workbench.mjs';

async function setup(t){
  await mkdir('test-output',{recursive:true});const projectDir=await mkdtemp(resolve('test-output/workbench-'));
  const gui=await startLocalGui({projectDir});t.after(async()=>{await gui.close();await rm(projectDir,{recursive:true,force:true});});
  const api=async(path,data)=>{const r=await fetch(gui.origin+path,data===undefined?{}:{method:'POST',headers:{origin:gui.origin,'content-type':'application/json'},body:JSON.stringify(data)});assert.ok(r.ok,await r.clone().text());return r.json();};
  const workspace=await api('/api/workspace');
  const save=async(question)=>{
    const {id}=await api('/api/conversations',{});
    const {runId}=await api('/api/conversations/'+id+'/messages',{messageId:'first',question,sourceId:workspace.sources[0].id});
    for(let i=0;i<200;i++){const detail=await api('/api/conversations/'+id);if(detail.messages[0]?.status==='completed')return {runId,conversationId:id};await new Promise(r=>setTimeout(r,10));}
    assert.fail('fixture Run did not complete');
  };
  return {projectDir,gui,api,save};
}
test('saved research -> full-text/date/status search -> tags/pin/archive -> original report readback',async t=>{
  const f=await setup(t),saved=await f.save('比较 Alpha 与 Beta 管理费率');
  const list=await f.api('/api/research-results?query=Alpha&searchIn=body&status=completed');
  assert.equal(list.total,1);assert.equal(list.items[0].runId,saved.runId);
  assert.equal((await listResearchResults({projectDir:f.projectDir,filters:{from:'2000-01-01',to:'2099-12-31',query:'比较',searchIn:'title'}})).total,1);
  const original=await readResearchResult({projectDir:f.projectDir,runId:saved.runId});assert.match(original.text,/0.20%/);assert.ok(original.sources.length);
  await f.api('/api/research-results/'+saved.runId,{expectedRevision:0,patch:{tags:['ETF 对比','复盘'],pinned:true}});
  const tagged=await listResearchResults({projectDir:f.projectDir,filters:{tag:'ETF 对比'}});assert.equal(tagged.items[0].pinned,true);
  await organizeResearchResult({projectDir:f.projectDir,runId:saved.runId,expectedRevision:1,patch:{archived:true}});
  assert.equal((await listResearchResults({projectDir:f.projectDir})).total,0);
  const archived=await listResearchResults({projectDir:f.projectDir,filters:{archived:'archived'}});assert.equal(archived.total,1);
  const cold=await readResearchResult({projectDir:f.projectDir,runId:saved.runId});assert.equal(cold.reportSha256,original.reportSha256);assert.equal(cold.text,original.text);assert.equal(cold.revision,2);
  // Newly exposed routes inherit the existing owner GUI origin boundary.
  assert.equal((await fetch(f.gui.origin+'/api/research-results',{headers:{origin:'https://unrelated.invalid'}})).status,403);
});
test('stable cursor retains all original rows once when a new Run is inserted between pages',async t=>{
  const f=await setup(t),a=await f.save('旧研究 A'),b=await f.save('旧研究 B');
  const first=await listResearchResults({projectDir:f.projectDir,limit:1});assert.equal(first.total,2);assert.ok(first.nextCursor);
  const c=await f.save('翻页中新研究 C');
  const second=await listResearchResults({projectDir:f.projectDir,limit:1,cursor:first.nextCursor});
  assert.deepEqual(new Set([...first.items,...second.items].map(r=>r.runId)),new Set([a.runId,b.runId]));
  assert.equal(second.nextCursor,null);assert.equal(second.total,2);
  const refreshed=await listResearchResults({projectDir:f.projectDir});assert.equal(refreshed.total,3);assert.ok(refreshed.items.some(r=>r.runId===c.runId));
  await assert.rejects(listResearchResults({projectDir:f.projectDir,cursor:first.nextCursor,filters:{query:'different'}}),{code:'WORKBENCH_CURSOR_SCOPE'});
});
