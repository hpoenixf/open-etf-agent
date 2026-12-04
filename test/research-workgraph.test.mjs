import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeResearchPlan,initialResearchWorkgraph,inspectResearchWorkgraph,advanceResearchWorkgraph,summarizeResearchWorkgraph} from '../src/research-workgraph.mjs';
const plan={schemaVersion:'research-workgraph@1',rootRunId:'original-report',maxConcurrent:3,budget:{modelCalls:8,toolCalls:12},units:[
 {id:'original',kind:'original-evidence',question:'Find original issuer filing',dependsOn:[],documents:['filing-2026'],allocation:{modelCalls:2,toolCalls:3},onDependencyFailure:'block'},
 {id:'period',kind:'period-calculation',question:'Compute period comparison',dependsOn:[],documents:['filing-2025'],allocation:{modelCalls:2,toolCalls:3},onDependencyFailure:'block'},
 {id:'peer',kind:'peer-comparison',question:'Check authorized peer filing',dependsOn:[],documents:['peer-2026'],allocation:{modelCalls:2,toolCalls:3},onDependencyFailure:'block'},
 {id:'synthesis',kind:'synthesis',question:'Synthesize only qualified evidence',dependsOn:['original','period','peer'],documents:['filing-2026'],allocation:{modelCalls:2,toolCalls:3},onDependencyFailure:'continue-with-partial'}]};
function fakeHost(original,options={}){
 let state=structuredClone(original),started=[],inFlight=0,max=0;
 return {get started(){return started},get max(){return max},
  async inspect(){return structuredClone(state);},
  async reserve({id,callKey}){const row=state.units[id];if(row.status!=='pending')return {fresh:false,receipt:row.receipt};row.status='reserved';row.receipt={callKey,evidence:[]};state.revision++;return {fresh:true,receipt:row.receipt};},
  async start({unit}){started.push(unit.id);inFlight++;max=Math.max(max,inFlight);await new Promise(r=>setTimeout(r,15));inFlight--;
   if(options.fail===unit.id)return {status:'failed',evidence:[],code:'PDF_NO_TEXT'};
   if(options.unknown===unit.id)throw Object.assign(new Error('unknown'),{code:'NETWORK_UNCERTAIN'});
   return {status:'completed',evidence:[{sourceRef:`PDF:${unit.id}:page-2`,sha256:'b'.repeat(64)}]};},
  async reconcile(){return {status:'unknown',evidence:[],code:'UNKNOWN_DISPATCH'};},
  async settle({unit,outcome}){state.units[unit.id]={status:outcome.status,receipt:{...outcome}};state.revision++;return outcome.status;},
  mutate(fn){fn(state);},
 };
}
test('three evidence workers overlap, synthesis waits, and cold resume does not start settled tasks',async()=>{
 const host=fakeHost(initialResearchWorkgraph(plan));let first=await advanceResearchWorkgraph({plan,adapter:host});assert.deepEqual(host.started,['original','period','peer']);assert.equal(host.max,3);
 assert.deepEqual(first.snapshot.ready,['synthesis']);await advanceResearchWorkgraph({plan,adapter:host});assert.equal(host.started.at(-1),'synthesis');
 const previous=host.started.length;await advanceResearchWorkgraph({plan,adapter:host});assert.equal(host.started.length,previous);
 assert.equal(summarizeResearchWorkgraph(plan,await host.inspect()).status,'complete');
});
test('one failed parallel source still produces a qualified partial synthesis',async()=>{
 const host=fakeHost(initialResearchWorkgraph(plan),{fail:'peer'});await advanceResearchWorkgraph({plan,adapter:host});assert.deepEqual((await host.inspect()).units.peer.status,'failed');
 await advanceResearchWorkgraph({plan,adapter:host});const summary=summarizeResearchWorkgraph(plan,await host.inspect());assert.equal(summary.status,'partial');
 assert.ok(summary.evidence.every(x=>x.unitId!=='peer'));assert.ok(host.started.includes('synthesis'));
});
test('unknown dispatched work blocks replay and budget/cycle/identity are validated',async()=>{
 assert.throws(()=>normalizeResearchPlan({...plan,budget:{modelCalls:7,toolCalls:12}}),{code:'WORKGRAPH_BUDGET_EXCEEDED'});
 assert.throws(()=>normalizeResearchPlan({...plan,units:plan.units.map(u=>u.id==='original'?{...u,dependsOn:['synthesis']}:u)}),{code:'WORKGRAPH_CYCLE'});
 const host=fakeHost(initialResearchWorkgraph(plan),{unknown:'period'});await advanceResearchWorkgraph({plan,adapter:host});const before=host.started.length;
 await advanceResearchWorkgraph({plan,adapter:host});assert.equal(host.started.filter(x=>x==='period').length,1);assert.equal(host.started.length,before+1);
 const state=await host.inspect();state.rootRunId='someone-else';assert.throws(()=>inspectResearchWorkgraph(plan,state),{code:'WORKGRAPH_CHECKPOINT_MISMATCH'});
});

test('accepts native Root IDs and content-addressed PDF document identities without an authority expansion',()=>{
 const native={...plan,rootRunId:'Run_2026Q3',units:plan.units.map(u=>({...u,documents:[`pdf:${'a'.repeat(64)}`]}))};
 assert.equal(normalizeResearchPlan(native).rootRunId,'Run_2026Q3');
 assert.throws(()=>normalizeResearchPlan({...native,units:[{...native.units[0],documents:['https://external.invalid/x']},...native.units.slice(1)]}),{code:'WORKGRAPH_INVALID_UNIT'});
});
