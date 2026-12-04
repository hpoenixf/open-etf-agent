import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {openResearchContinuity} from '../src/research-continuity.mjs';
const evidence=(sha='a'.repeat(64))=>({sourceRef:'PDF:issuer-q3-revision-1',sha256:sha,locator:'page=3,line=12'});
const change=(statement='Income increased by 8%',extra={})=>({kind:'fact',topic:'earnings',subject:'issuer-a',statement,period:'2026-Q3',evidence:evidence(),review:{due:'2026-12-04',condition:'next revised filing'},importance:5,...extra});
const fixture=async fn=>{const root=await mkdtemp(join(tmpdir(),'continuity-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}};

test('dedup by original evidence, correction supersedes old claim and survives cold read',async()=>fixture(async root=>{
 const track=await openResearchContinuity({projectDir:root});await track.register({id:'issuer-project',title:'Issuer financial health'});
 const original=await track.propose(change());assert.equal(original.deduplicated,false);await track.confirm(original.id);
 const again=await track.propose(change('The income grew eight percent'));assert.equal(again.id,original.id);assert.equal(again.deduplicated,true);
 const replacement=await track.propose(change('Revised income rose 6%',{evidence:evidence('b'.repeat(64)),supersedes:original.id}));
 await track.confirm(replacement.id);
 const cold=await openResearchContinuity({projectDir:root,readOnly:true});const state=await cold.inspect();
 assert.equal(state.changes.find(x=>x.id===original.id).status,'replaced');assert.equal(state.changes.find(x=>x.id===replacement.id).status,'active');
 assert.deepEqual((await cold.brief({kind:'morning',on:'2026-12-04'})).items.map(x=>x.id),[replacement.id]);
 assert.ok((await cold.brief({kind:'evening',on:new Date().toISOString().slice(0,10)})).items.some(x=>x.id===original.id));
 assert.equal(JSON.stringify(state).includes('chatMessages'),false);
}));

test('revocation and source invalidation fail closed; read-only cannot mutate',async()=>fixture(async root=>{
 const rw=await openResearchContinuity({projectDir:root});await rw.register({id:'p1',title:'p1'});const p=await rw.propose(change());await rw.confirm(p.id);
 const reader=await openResearchContinuity({projectDir:root,readOnly:true});await assert.rejects(()=>reader.confirm(p.id),{code:'CONTINUITY_READ_ONLY'});
 assert.deepEqual((await rw.invalidateSource(evidence())).invalidated,[p.id]);
 assert.equal((await reader.brief({kind:'morning',on:'2026-12-04'})).items.length,0);
 await assert.rejects(()=>rw.confirm(p.id),{code:'CONTINUITY_NOT_CONFIRMABLE'});
}));

test('two independent CLI processes read the same scoped brief and not another project',async()=>fixture(async root=>{
 const other=join(root,'other');const p1=join(root,'first');
 const one=await openResearchContinuity({projectDir:p1});await one.register({id:'first-project',title:'One'});const a=await one.propose(change());await one.confirm(a.id);
 const two=await openResearchContinuity({projectDir:other});await two.register({id:'other-project',title:'Two'});const b=await two.propose(change('Private other',{topic:'secret'}));await two.confirm(b.id);
 const cli=new URL('../src/research-continuity-cli.mjs',import.meta.url).pathname;
 const call=()=>JSON.parse(execFileSync(process.execPath,[cli,'brief','--project',p1,'--kind','morning','--date','2026-12-04'],{encoding:'utf8'}));
 const x=call(),y=call();assert.deepEqual(x,y);assert.equal(x.projectId,'first-project');assert.equal(JSON.stringify(x).includes('Private other'),false);
}));
