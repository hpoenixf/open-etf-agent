import {createHash} from 'node:crypto';

export const RESEARCH_WORKGRAPH_VERSION='research-workgraph@1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x,(_,v)=>obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=x=>createHash('sha256').update(canonical(x)).digest('hex');
const id=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(x);
// Root run IDs and source document IDs follow the existing Project/Source contracts.
const runId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x);
const documentId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(x)&&!x.includes('://');
const bounded=(x,max)=>Number.isSafeInteger(x)&&x>=1&&x<=max;
const statuses=['pending','reserved','running','completed','failed','cancelled','unknown'];
const settled=x=>['completed','failed','cancelled','unknown'].includes(x);

// An operator-reviewed plan is a frozen input to ONE existing root Run, not a second job registry.
export function normalizeResearchPlan(input){
 if(!obj(input)||input.schemaVersion!==RESEARCH_WORKGRAPH_VERSION||!runId(input.rootRunId)||
    !bounded(input.maxConcurrent,8)||!obj(input.budget)||!bounded(input.budget.modelCalls,256)||!bounded(input.budget.toolCalls,512)||
    !Array.isArray(input.units)||input.units.length<2||input.units.length>16)fail('WORKGRAPH_INVALID_PLAN');
 const units=[],ids=new Set();let model=0,tool=0;
 for(const u of input.units){
  if(!obj(u)||!id(u.id)||ids.has(u.id)||!['original-evidence','period-calculation','peer-comparison','synthesis'].includes(u.kind)||
     typeof u.question!=='string'||!u.question.trim()||Buffer.byteLength(u.question)>2000||
     !Array.isArray(u.dependsOn)||u.dependsOn.length>15||new Set(u.dependsOn).size!==u.dependsOn.length||u.dependsOn.some(x=>!id(x)||x===u.id)||
     !Array.isArray(u.documents)||!u.documents.length||u.documents.length>2||new Set(u.documents).size!==u.documents.length||u.documents.some(x=>!documentId(x))||
     !obj(u.allocation)||!bounded(u.allocation.modelCalls,8)||!bounded(u.allocation.toolCalls,8)||
     !['block','continue-with-partial'].includes(u.onDependencyFailure)||u.kind!=='synthesis'&&u.onDependencyFailure!=='block')fail('WORKGRAPH_INVALID_UNIT');
  ids.add(u.id);model+=u.allocation.modelCalls;tool+=u.allocation.toolCalls;
  units.push({id:u.id,kind:u.kind,question:u.question,dependsOn:[...u.dependsOn],documents:[...u.documents],allocation:{...u.allocation},onDependencyFailure:u.onDependencyFailure});
 }
 if(model>input.budget.modelCalls||tool>input.budget.toolCalls)fail('WORKGRAPH_BUDGET_EXCEEDED');
 const byId=new Map(units.map(u=>[u.id,u]));
 for(const u of units)if(u.dependsOn.some(dep=>!byId.has(dep)))fail('WORKGRAPH_MISSING_DEPENDENCY');
 const stack=new Set(),done=new Set();
 function visit(i){if(stack.has(i))fail('WORKGRAPH_CYCLE');if(done.has(i))return;stack.add(i);for(const dep of byId.get(i).dependsOn)visit(dep);stack.delete(i);done.add(i);}
 for(const u of units)visit(u.id);
 if(!units.some(u=>u.kind==='synthesis'&&u.dependsOn.length>=2))fail('WORKGRAPH_SYNTHESIS_REQUIRED');
 const normalized={schemaVersion:RESEARCH_WORKGRAPH_VERSION,rootRunId:input.rootRunId,maxConcurrent:input.maxConcurrent,
  budget:{modelCalls:input.budget.modelCalls,toolCalls:input.budget.toolCalls},units};
 return Object.freeze({...normalized,planSha256:sha(normalized)});
}
export function initialResearchWorkgraph(input){const plan=normalizeResearchPlan(input);return {schemaVersion:'research-workgraph-state@1',rootRunId:plan.rootRunId,planSha256:plan.planSha256,revision:0,
 units:Object.fromEntries(plan.units.map(u=>[u.id,{status:'pending',receipt:null}]))};}
function validateState(plan,state){
 if(!obj(state)||state.schemaVersion!=='research-workgraph-state@1'||state.rootRunId!==plan.rootRunId||state.planSha256!==plan.planSha256||
    !Number.isSafeInteger(state.revision)||!obj(state.units)||Object.keys(state.units).length!==plan.units.length||
    plan.units.some(u=>!obj(state.units[u.id])||!statuses.includes(state.units[u.id].status)))fail('WORKGRAPH_CHECKPOINT_MISMATCH');
 return state;
}
export function inspectResearchWorkgraph(raw,state){
 const plan=normalizeResearchPlan(raw);validateState(plan,state);
 const byId=state.units;
 const running=plan.units.filter(u=>['reserved','running','unknown'].includes(byId[u.id].status));
 const open=Math.max(0,plan.maxConcurrent-running.length);
 const ready=[],blocked=[];
 for(const unit of plan.units){if(byId[unit.id].status!=='pending')continue;
  const dependencies=unit.dependsOn.map(dep=>byId[dep].status);
  if(dependencies.some(x=>!settled(x))){blocked.push({id:unit.id,reason:'waiting-for-dependency'});continue;}
  if(dependencies.some(x=>x!=='completed')&&unit.onDependencyFailure!=='continue-with-partial'){
   blocked.push({id:unit.id,reason:'failed-dependency'});continue;
  }
  ready.push(unit);
 }
 return {rootRunId:plan.rootRunId,planSha256:plan.planSha256,ready:ready.slice(0,open).map(u=>u.id),blocked,
  active:running.map(u=>u.id),completed:plan.units.filter(u=>byId[u.id].status==='completed').map(u=>u.id),
  terminal:plan.units.every(u=>settled(byId[u.id].status)||blocked.some(b=>b.id===u.id&&b.reason==='failed-dependency'))};
}

// A native Run adapter is the ONLY component permitted to reserve, spawn, reconcile,
// cancel, and account for Child requests. This coordinator holds no timer or own store.
// Contract: inspect()->checkpoint, reserve({id,callKey,allocation,expectedRevision})
// atomically claims a unit in the ORIGINAL Run; returns {fresh,receipt};
// start({unit,receipt,signal}) performs existing spawn_child; reconcile is read-only
// for an already reserved call. settle writes a qualified Child observation.
export async function advanceResearchWorkgraph({plan:raw,adapter,signal}){
 const plan=normalizeResearchPlan(raw);
 if(!adapter||!['inspect','reserve','start','reconcile','settle'].every(k=>typeof adapter[k]==='function'))fail('WORKGRAPH_ADAPTER_REQUIRED');
 const state=validateState(plan,await adapter.inspect(plan.rootRunId));
 if(signal?.aborted)return {status:'cancelled-local',snapshot:inspectResearchWorkgraph(raw,state)};
 const current=inspectResearchWorkgraph(raw,state),units=new Map(plan.units.map(u=>[u.id,u]));
 // One call of the original Run Worker admits a bounded batch; it never polls independently.
 const jobs=current.ready.map(async id=>{
  const unit=units.get(id),callKey=sha([plan.planSha256,plan.rootRunId,id]);
  const reservation=await adapter.reserve({id,callKey,allocation:unit.allocation,expectedPlanSha256:plan.planSha256});
  if(!obj(reservation)||!obj(reservation.receipt))fail('WORKGRAPH_RESERVATION_INVALID');
  let outcome;
  if(!reservation.fresh){outcome=await adapter.reconcile({unit,receipt:reservation.receipt,signal});}
  else if(signal?.aborted){outcome={status:'cancelled',evidence:[],code:'CANCELLED'};}
  else{
   try{outcome=await adapter.start({unit,receipt:reservation.receipt,signal});}
   catch(e){outcome={status:'unknown',evidence:[],code:e?.code==='PRE_DISPATCH_REJECTED'?'PRE_DISPATCH_REJECTED':'DISPATCH_OUTCOME_UNKNOWN'};}
  }
  if(!obj(outcome)||!['completed','failed','cancelled','unknown'].includes(outcome.status)||!Array.isArray(outcome.evidence)||outcome.evidence.length>16||
     outcome.evidence.some(x=>!obj(x)||typeof x.sourceRef!=='string'||!/^.{1,300}$/.test(x.sourceRef)||typeof x.sha256!=='string'||!/^[a-f0-9]{64}$/.test(x.sha256)))fail('WORKGRAPH_OUTCOME_INVALID');
  return adapter.settle({unit,receipt:reservation.receipt,outcome});
 });
 // All independent jobs in the admitted batch run together. A local failure must
 // not erase other qualified results; it also never authorizes request replay.
 const results=await Promise.allSettled(jobs);
 const after=validateState(plan,await adapter.inspect(plan.rootRunId));
 return {status:results.some(x=>x.status==='rejected')?'partial-with-adapter-failure':'observed',
  results:results.map((x,i)=>({id:current.ready[i],status:x.status,code:x.status==='rejected'?'WORKGRAPH_ADAPTER_ERROR':null})),
  snapshot:inspectResearchWorkgraph(raw,after)};
}
export function summarizeResearchWorkgraph(raw,state){
 const plan=normalizeResearchPlan(raw);validateState(plan,state);
 const completed=plan.units.filter(u=>state.units[u.id].status==='completed');
 const evidence=completed.flatMap(u=>(state.units[u.id].receipt?.evidence??[]).map(e=>({unitId:u.id,...e})));
 const missing=plan.units.filter(u=>state.units[u.id].status!=='completed').map(u=>({id:u.id,status:state.units[u.id].status}));
 return {schemaVersion:'research-workgraph-result@1',rootRunId:plan.rootRunId,planSha256:plan.planSha256,
  status:missing.length?'partial':'complete',completed:completed.map(u=>u.id),missing,evidence,
  note:missing.length?'Missing/unknown work is not treated as verified evidence; no automatic replay.':'All planned units settled with qualified evidence.'};
}
