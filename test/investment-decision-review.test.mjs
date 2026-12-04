import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openInvestmentDecisionReview} from '../src/investment-decision-review.mjs';
const proof={sourceRef:'PDF:synthetic-q3-page-2',originalSha256:'a'.repeat(64),locator:'page=2,line=16'};
const decision={id:'research-001',research:{runId:'issuer-2026',outputSha256:'b'.repeat(64)},asOf:'2026-09-30',thesis:'Operating margin expected to improve',intent:'consider-buy',
 alternatives:['hold cash','research similar issuer'],assumptions:[{id:'pricing',statement:'Demand stable'},{id:'cost',statement:'Input cost stable'}],
 evidence:[proof],reviewOn:'2026-12-04',changeMindIf:'Demand contracts',confirmationId:'user-confirm-01'};
const event=(eid='filing-q4',outcome='not-met',assumptions=[{id:'pricing',status:'unchanged'},{id:'cost',status:'unchanged'}])=>({decisionId:'research-001',eventId:eid,observedOn:'2026-12-04',outcome,assumptions,reviewEvidence:[proof]});
const fixture=async fn=>{const dir=await mkdtemp(join(tmpdir(),'decision-'));try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}};
test('requires user confirmation and original saved research; snapshot survives cold read, never claims execution',async()=>fixture(async dir=>{
 const invalid=await openInvestmentDecisionReview({directory:dir,verifySavedResearch:async()=>false,verifyReviewEvidence:async()=>true});
 await assert.rejects(()=>invalid.confirm(decision,{approved:true}),{code:'DECISION_SAVED_RESEARCH_UNVERIFIED'});
 await assert.rejects(()=>invalid.confirm(decision),{code:'DECISION_EXPLICIT_CONFIRMATION_REQUIRED'});
 const api=await openInvestmentDecisionReview({directory:dir,verifySavedResearch:async()=>true,verifyReviewEvidence:async()=>true});
 const first=await api.confirm(decision,{approved:true});const second=await api.confirm(decision,{approved:true});assert.equal(second.deduplicated,true);
 const cold=await openInvestmentDecisionReview({directory:dir,readOnly:true});const original=await cold.inspect(decision.id);
 assert.equal(original.sha256,first.sha256);assert.equal(original.executionStatus,'not-executed');assert.equal(original.intent,'consider-buy');
 await assert.rejects(()=>cold.confirm(decision,{approved:true}),{code:'DECISION_READ_ONLY'});
}));
test('reviews distinguish wrong judgement, changed premises and unknown with frozen original facts',async()=>fixture(async dir=>{
 const api=await openInvestmentDecisionReview({directory:dir,verifySavedResearch:async()=>true,verifyReviewEvidence:async()=>true});await api.confirm(decision,{approved:true});
 const wrong=await api.review(event());assert.equal(wrong.classification,'judgement-wrong');assert.equal(wrong.original.thesis,decision.thesis);
 const changed=await api.review(event('demand-shock','not-met',[{id:'pricing',status:'changed'},{id:'cost',status:'unchanged'}]));assert.equal(changed.classification,'premise-changed');
 const unknown=await api.review(event('incomplete','unknown'));assert.equal(unknown.classification,'undetermined');
 const cold=await openInvestmentDecisionReview({directory:dir,readOnly:true});const again=await cold.inspectReview({decisionId:decision.id,eventId:'filing-q4'});
 assert.equal(again.sha256,wrong.sha256);assert.equal(again.executionStatus,'not-executed');
}));
test('same event cannot double-review or overwrite evidence, review permission fails closed',async()=>fixture(async dir=>{
 const api=await openInvestmentDecisionReview({directory:dir,verifySavedResearch:async()=>true,verifyReviewEvidence:async()=>true});await api.confirm(decision,{approved:true});
 await api.review(event());assert.equal((await api.review(event())).deduplicated,true);
 await assert.rejects(()=>api.review(event('filing-q4','met')),{code:'DECISION_REVIEW_EVENT_CONFLICT'});
 const denied=await openInvestmentDecisionReview({directory:dir,verifyReviewEvidence:async()=>false});
 await assert.rejects(()=>denied.review(event('unverified')),{code:'DECISION_REVIEW_EVIDENCE_UNVERIFIED'});
}));

test('concurrent repeated submissions preserve a single immutable decision and review',async()=>fixture(async dir=>{
 const api=await openInvestmentDecisionReview({directory:dir,verifySavedResearch:async()=>true,verifyReviewEvidence:async ({historical,reviewEvidence,assumptions})=>
  historical.id===decision.id&&reviewEvidence.length===1&&assumptions.length===2});
 const records=await Promise.all(Array.from({length:8},()=>api.confirm(decision,{approved:true})));
 assert.equal(new Set(records.map(x=>x.sha256)).size,1);assert.equal(records.filter(x=>!x.deduplicated).length,1);
 const outputs=await Promise.all(Array.from({length:8},()=>api.review(event())));
 assert.equal(new Set(outputs.map(x=>x.sha256)).size,1);assert.equal(outputs.filter(x=>!x.deduplicated).length,1);
}));

test('public CLI completes confirmed decision -> reviewed evidence -> cold inspect workflow',async()=>fixture(async dir=>{
 const report=join(dir,'report.json'),decisionPath=join(dir,'decision.json'),eventPath=join(dir,'event.json'),store=join(dir,'ledger');
 const reportBytes=JSON.stringify({schemaVersion:'synthetic-saved-research@1',text:'Synthetic evidence'});
 const hash=createHash('sha256').update(reportBytes).digest('hex');
 await writeFile(report,reportBytes);
 await writeFile(decisionPath,JSON.stringify({...decision,research:{...decision.research,outputSha256:hash}}));
 await writeFile(eventPath,JSON.stringify(event()));
 const cli=(...args)=>spawnSync(process.execPath,[new URL('../src/investment-decision-review-cli.mjs',import.meta.url).pathname,...args],{encoding:'utf8'});
 const saved=cli('confirm','--store',store,'--file',decisionPath,'--saved-report',report,'--approve','yes');
 assert.equal(saved.status,0,saved.stderr);assert.equal(JSON.parse(saved.stdout).executionStatus,'not-executed');
 const review=cli('review','--store',store,'--file',eventPath,'--evidence-approval','verified-by-original-reader');
 assert.equal(review.status,0,review.stderr);assert.equal(JSON.parse(review.stdout).classification,'judgement-wrong');
 const cold=cli('inspect-review','--store',store,'--id',decision.id,'--event','filing-q4');
 assert.equal(cold.status,0,cold.stderr);assert.equal(JSON.parse(cold.stdout).executionStatus,'not-executed');
}));
