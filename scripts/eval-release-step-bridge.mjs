
// Keyless Eval -> Fundlix release cohort boundary. Does not sign, publish or send directly.
import {createHash} from 'node:crypto';
const sha=(s)=>createHash('sha256').update(s).digest('hex');
const json=JSON.stringify;
const git=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(x);
const runId=x=>typeof x==='string'&&/^conversation-[a-f0-9]{40}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const require=(q,c)=>{if(!q)throw Object.assign(Error(c),{code:c});};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const same=(a,b)=>json(a)===json(b);
const checkedMode={fixture:'synthetic-release-cohort',stage:'provider-release-cohort'};
const SCOPE='fundlix-release-ordinary-workspace@1';
const safeRecord=(r)=>{
  require(r&&['success','failure','unknown'].includes(r.status),'RELEASE_RECORD_INVALID');
  return Object.freeze(structuredClone(r));
};

export function createReleaseStepBridge({nativePlan, frozenEvalPlan, expected, operator, journal, now=Date.now}) {
  require(git(nativePlan?.commit)&&git(nativePlan?.tree)&&hex(nativePlan.executionIdentity)&&
    hex(nativePlan.harnessSha256)&&hex(nativePlan.safetyReceiptSha256)&&checkedMode[nativePlan.mode]&&
    nativePlan.model==='gpt-6.1-terra'&&nativePlan.route==='openai-responses@1'&&
    nativePlan.maximumPhysicalRequests===10&&pos(nativePlan.deadlineMs)&&
    pos(nativePlan.maxRequestBytes)&&pos(nativePlan.maxOutputTokens)&&
    Array.isArray(nativePlan.cases)&&nativePlan.cases.length===10,'NATIVE_PLAN_REFUSED');
  const releasePlan=structuredClone(nativePlan), evalPlan=structuredClone(frozenEvalPlan);
  const nativePlanSha256=sha(json(releasePlan)), evalPlanSha256=sha(json(evalPlan));
  const {executionIdentity,...identityInput}=releasePlan;
  require(executionIdentity===sha(json(identityInput)),'NATIVE_EXECUTION_IDENTITY_DRIFT');
  require(expected?.commit===releasePlan.commit&&expected.tree===releasePlan.tree&&
    expected.executionIdentity===executionIdentity&&expected.nativePlanSha256===nativePlanSha256&&
    expected.evalPlanSha256===evalPlanSha256&&expected.safetyReceiptSha256===releasePlan.safetyReceiptSha256&&
    expected.profile==='stage'&&expected.mode===checkedMode[releasePlan.mode],
    'TRUSTED_EXPECTED_CONTEXT_REQUIRED');
  require(exact(evalPlan,['profile','cases'])&&evalPlan.profile==='workspace-ordinary.v1'&&
    Array.isArray(evalPlan.cases)&&evalPlan.cases.length===10&&releasePlan.cases.every((c,i)=>{
      const r=evalPlan.cases[i];
      return c.id==='f1314-owner-'+String(i+1).padStart(2,'0')&&
        hex(c.questionSha256)&&sha(c.question)===c.questionSha256&&
        exact(r,['id','questionSha256','rubricSha256'])&&c.id===r.id&&c.questionSha256===r.questionSha256&&hex(r.rubricSha256);
    }),'EVAL_NATIVE_PLAN_MISMATCH');
  require(['attest','warm','cold'].every(k=>typeof operator?.[k]==='function')&&
    ['read','reserve','settle'].every(k=>typeof journal?.[k]==='function')&&typeof now==='function',
    'PRIVATE_HOST_REQUIRED');
  const context=Object.freeze({profile:'stage',mode:checkedMode[releasePlan.mode],scope:SCOPE,
    commit:releasePlan.commit,tree:releasePlan.tree,executionIdentity,nativePlanSha256,evalPlanSha256,
    safetyReceiptSha256:releasePlan.safetyReceiptSha256});
  const get = async (i)=>{
    const cid=releasePlan.cases[i].id,x=await journal.read(context,cid);
    if(x===null)return null;
    require(x?.context===executionIdentity&&x.caseId===cid&&pos(x.startedAt)&&
      (x.result===null||(['success','failure','unknown'].includes(x.result?.status)&&
        x.result.caseId===cid&&x.result.context===executionIdentity)),
      'RELEASE_JOURNAL_INVALID');
    return x;
  };
  const rows=async()=>Promise.all(releasePlan.cases.map((_,i)=>get(i)));
  const goodUsage=(u)=>pos(u?.input)&&pos(u?.output)&&u.total===u.input+u.output&&u.output<=releasePlan.maxOutputTokens;
  const warmOk=(w,c)=>w?.executionIdentity===executionIdentity&&w.id===c.id&&
    w.questionSha256===c.questionSha256&&w.model===releasePlan.model&&
    w.projectPersistence==='postgres@1'&&runId(w.runId)&&id(w.conversationId)&&
    w.physicalRequests===1&&w.terminalStatus==='completed'&&w.published===true&&
    hex(w.answerSha256)&&pos(w.answerBytes)&&hex(w.wireSha256)&&
    pos(w.wireBytes)&&w.wireBytes<=releasePlan.maxRequestBytes&&goodUsage(w.usage)&&w.unknownEffects===false;
  const coldOk=(w,c)=>c?.executionIdentity===executionIdentity&&c.id===w.id&&
    c.questionSha256===w.questionSha256&&c.model===w.model&&c.runId===w.runId&&
    c.projectPersistence==='postgres@1'&&c.conversationId===w.conversationId&&
    c.physicalRequests===0&&c.terminalStatus==='completed'&&c.published===true&&
    c.answerSha256===w.answerSha256&&c.answerBytes===w.answerBytes&&same(c.usage,w.usage)&&c.unknownEffects===false;
  const project=(r)=>({
    id:r.caseId,status:r.status,questionSha256:r.questionSha256,rubricSha256:r.rubricSha256,
    ...(r.status==='success'?{runId:r.runId,answerSha256:r.answerSha256,usage:r.usage,
      coldRead:true,realProvider:r.realProvider}:{}),
    releaseEligible:false
  });
  const take=(found,i)=>found[i]?.result?project(found[i].result):
    {id:releasePlan.cases[i].id,status:found[i]?'unknown':'not-run',releaseEligible:false};
  const authority=async()=>{
    const a=await operator.attest(context);
    require(a?.scope===SCOPE&&a.executionIdentity===executionIdentity&&
      a.nativePlanSha256===nativePlanSha256&&a.evalPlanSha256===evalPlanSha256&&a.mode===context.mode&&
      a.allowed===true&&pos(a.expiresAt)&&a.expiresAt>now()&&
      a.expiresAt<=now()+900000,'WORKSPACE_AUTHORITY_REFUSED');
    if(releasePlan.mode==='stage')require(a.historicalBudgetProven===true&&a.separateSafetyProven===true&&
      a.sameOriginalHost===true&&a.durableReserveAndSettle===true,'REAL_PROVIDER_AUTHORITY_REFUSED');
  };
  const requestFor=(r)=>{
    require(exact(r,['profile','scope','mode','executionIdentity','nativePlanSha256','evalPlanSha256','caseId'])&&
      r.profile===context.profile&&r.scope===SCOPE&&r.mode===context.mode&&r.executionIdentity===executionIdentity&&
      r.nativePlanSha256===nativePlanSha256&&r.evalPlanSha256===evalPlanSha256,
      'RELEASE_REQUEST_IDENTITY_REFUSED');
    const i=releasePlan.cases.findIndex(c=>c.id===r.caseId);
    require(i>=0,'FROZEN_RELEASE_CASE_REQUIRED');
    return i;
  };
  const launch=async(req)=>{
    const i=requestFor(req), found=await rows();
    if(found[i])return take(found,i); // duplicate start is a read, including unknown
    require(!found.some(x=>x&&(x.result===null||x.result.status==='unknown')),'UNKNOWN_PRIOR_DISPATCH');
    require(found.findIndex(x=>x===null)===i,'FROZEN_RELEASE_ORDER_REFUSED');
    await authority();
    const c=releasePlan.cases[i], rubric=evalPlan.cases[i];
    const began=now();
    const reservation=await journal.reserve(context,c.id,began);
    require(reservation?.durable===true&&reservation.context===executionIdentity&&reservation.caseId===c.id,
      'DURABLE_CASE_CLAIM_REQUIRED');
    if(reservation.created===false){
      const next=await rows();
      require(next[i]!==null,'DUPLICATE_CLAIM_NOT_READABLE');
      return take(next,i);
    }
    require(reservation.created===true,'CASE_CLAIM_CONTRACT_INVALID');
    let warm;
    let result={context:executionIdentity,caseId:c.id,questionSha256:c.questionSha256,
      rubricSha256:rubric.rubricSha256,status:'unknown',released:false,
      realProvider:releasePlan.mode==='stage',unknownEffects:true};
    try{
      warm=await operator.warm(structuredClone(releasePlan),structuredClone(c)); // never eval-provided raw data
      require(warmOk(warm,c)&&!found.some(x=>x?.result?.runId===warm.runId),'ORIGINAL_NATIVE_WARM_REFUSED');
      const cold=await operator.cold(structuredClone(releasePlan),structuredClone(c),structuredClone(warm));
      require(coldOk(warm,cold),'ORIGINAL_NATIVE_COLD_REFUSED');
      require(now()-began<=releasePlan.deadlineMs,'ORIGINAL_NATIVE_DEADLINE_REFUSED');
      result={...result,status:'success',runId:warm.runId,answerSha256:warm.answerSha256,answerBytes:warm.answerBytes,
        wireSha256:warm.wireSha256,usage:structuredClone(warm.usage),unknownEffects:false,physicalRequests:1,
        coldPhysicalRequests:0,onTime:true,
        // Protocol hash of sanitized original observation, not independent signed usage/accounting custody.
        unsignedNativeObservationSha256:sha(json([warm,cold]))};
    }catch{
      if(warmOk(warm,c))result={...result,physicalRequests:1};
    }
    const saved=safeRecord(result);
    await journal.settle(context,c.id,saved); // failure leaves durable unknown; never dispatch again
    return project(saved);
  };
  return Object.freeze({
    context,
    // Stage-only trusted launcher's read surface: browser never supplies callbacks, route or raw text.
    async availability(){
      try {await authority();return {...context,available:true};} catch {return null;}
    },
    async readProgress(){
      const found=await rows();
      const cases=found.map((_,i)=>take(found,i));
      const counts={planned:10,attempted:found.filter(Boolean).length,
        complete:cases.filter(x=>x.status==='success').length,
        unknown:cases.filter(x=>x.status==='unknown').length};
      return {...context,...counts,cases,releaseEligible:false};
    },
    async readCase(req){const i=requestFor(req);return take(await rows(),i);},
    startNext:launch
  });
}
