import {createHash} from 'node:crypto';
import {mkdir,open,readFile,lstat} from 'node:fs/promises';
import {resolve,join} from 'node:path';

export const DECISION_REVIEW_VERSION='investment-decision-review@1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x,(_,v)=>obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=x=>createHash('sha256').update(typeof x==='string'?x:canonical(x)).digest('hex');
const ident=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const text=(x,max=1200)=>typeof x==='string'&&x.trim().length>0&&Buffer.byteLength(x)<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x;
const stamp=()=>new Date().toISOString();
function evidence(v){if(!obj(v)||!text(v.sourceRef,500)||!hash(v.originalSha256)||!text(v.locator,300))fail('DECISION_EVIDENCE_INVALID');return {sourceRef:v.sourceRef,originalSha256:v.originalSha256,locator:v.locator};}
function inputDecision(x){
 if(!obj(x)||!ident(x.id)||!obj(x.research)||!ident(x.research.runId)||!hash(x.research.outputSha256)||!day(x.asOf)||!text(x.thesis)||
  !['consider-buy','consider-sell','hold','observe'].includes(x.intent)||!Array.isArray(x.alternatives)||!x.alternatives.length||x.alternatives.length>8||x.alternatives.some(a=>!text(a,400))||
  !Array.isArray(x.assumptions)||!x.assumptions.length||x.assumptions.length>16||!Array.isArray(x.evidence)||!x.evidence.length||x.evidence.length>16||
  !day(x.reviewOn)||!text(x.changeMindIf,500)||!ident(x.confirmationId))fail('DECISION_INVALID_INPUT');
 const ids=new Set();for(const a of x.assumptions){if(!obj(a)||!ident(a.id)||ids.has(a.id)||!text(a.statement,500))fail('DECISION_INVALID_ASSUMPTION');ids.add(a.id);}
 return {id:x.id,research:{runId:x.research.runId,outputSha256:x.research.outputSha256},asOf:x.asOf,
  thesis:x.thesis,intent:x.intent,alternatives:[...x.alternatives],assumptions:x.assumptions.map(a=>({id:a.id,statement:a.statement})),
  evidence:x.evidence.map(evidence),reviewOn:x.reviewOn,changeMindIf:x.changeMindIf,confirmationId:x.confirmationId};
}
async function safeDir(path,make){if(make)await mkdir(path,{recursive:true});const stat=await lstat(path);if(!stat.isDirectory()||stat.isSymbolicLink())fail('DECISION_UNSAFE_DIRECTORY');}
async function safeRead(path){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size>131072)fail('DECISION_UNSAFE_FILE');
 let value;try{value=JSON.parse(await readFile(path,'utf8'));}catch{fail('DECISION_CORRUPT');}return value;}
async function immutable(path,record,{same=(old,now)=>canonical(old)===canonical(now),conflict='DECISION_IDEMPOTENCY_CONFLICT'}={}){
 const body=canonical(record)+'\n';try{const f=await open(path,'wx',0o600);try{await f.writeFile(body);await f.sync();}finally{await f.close();}return {deduplicated:false,record};}
 catch(e){if(e.code!=='EEXIST')throw e;const previous=checked(await safeRead(path));
  if(!same(previous,record))fail(conflict);return {deduplicated:true,record:previous};}}
const without=(record,...keys)=>Object.fromEntries(Object.entries(record).filter(([k])=>!keys.includes(k)));
function checked(record){if(!obj(record)||!hash(record.sha256)||sha(Object.fromEntries(Object.entries(record).filter(([k])=>k!=='sha256')))!==record.sha256)fail('DECISION_CORRUPT');return record;}

/** An authenticated caller must supply the existing saved-output proof adapter. */
export async function openInvestmentDecisionReview({directory,verifySavedResearch,verifyReviewEvidence,readOnly=false}){
 const root=resolve(directory),decisions=join(root,'decisions'),reviews=join(root,'reviews');
 await safeDir(root,!readOnly);await safeDir(decisions,!readOnly);await safeDir(reviews,!readOnly);
 return Object.freeze({
  async confirm(raw,{approved=false}={}){
   if(readOnly)fail('DECISION_READ_ONLY');if(approved!==true)fail('DECISION_EXPLICIT_CONFIRMATION_REQUIRED');
   const x=inputDecision(raw);
   if(typeof verifySavedResearch!=='function'||await verifySavedResearch(x.research)!==true)fail('DECISION_SAVED_RESEARCH_UNVERIFIED');
   const snapshot={schemaVersion:DECISION_REVIEW_VERSION,...x,confirmedAt:stamp(),executionStatus:'not-executed',recordKind:'confirmed-investment-research-intent'};
   const path=join(decisions,`${x.id}.json`);
   // Same confirmation ID + same payload must be idempotent, including its original timestamp.
   let existing;try{existing=checked(await safeRead(path));}catch(e){if(e.code!=='ENOENT')throw e;}
   if(existing){const {confirmedAt:_,executionStatus:__,recordKind:___,sha256:____,schemaVersion:_____,...data}=existing;
    if(canonical(data)!==canonical(x))fail('DECISION_IDEMPOTENCY_CONFLICT');return {id:x.id,sha256:existing.sha256,deduplicated:true,executionStatus:existing.executionStatus};}
   const record={...snapshot,sha256:sha(snapshot)};const written=await immutable(path,record,{
    same:(old,now)=>canonical(without(old,'confirmedAt','sha256'))===canonical(without(now,'confirmedAt','sha256'))});
   return {id:x.id,sha256:written.record.sha256,deduplicated:written.deduplicated,executionStatus:'not-executed'};
  },
  async inspect(id){if(!ident(id))fail('DECISION_INVALID_ID');return checked(await safeRead(join(decisions,`${id}.json`)));},
  async review({decisionId,eventId,observedOn,outcome,assumptions,reviewEvidence}={}){
   if(readOnly)fail('DECISION_READ_ONLY');if(!ident(decisionId)||!ident(eventId)||!day(observedOn)||
     !['met','not-met','unknown'].includes(outcome)||!Array.isArray(assumptions)||!Array.isArray(reviewEvidence)||!reviewEvidence.length||reviewEvidence.length>16)fail('DECISION_REVIEW_INVALID');
   const historical=checked(await safeRead(join(decisions,`${decisionId}.json`)));
   if(observedOn<historical.asOf)fail('DECISION_REVIEW_BEFORE_DECISION');
   if(assumptions.length!==historical.assumptions.length||new Set(assumptions.map(a=>a?.id)).size!==assumptions.length||
     assumptions.some(a=>!obj(a)||!historical.assumptions.some(x=>x.id===a.id)||!['unchanged','changed','unknown'].includes(a.status)))fail('DECISION_REVIEW_INVALID_ASSUMPTION');
   const proven=reviewEvidence.map(evidence);
   // The Host must prove BOTH original provenance and each claimed assumption/outcome
   // classification against the supplied evidence, not merely that pages exist.
   if(typeof verifyReviewEvidence!=='function'||await verifyReviewEvidence({
     historical,observedOn,outcome,assumptions:structuredClone(assumptions),reviewEvidence:proven})!==true)fail('DECISION_REVIEW_EVIDENCE_UNVERIFIED');
   const allKnown=assumptions.every(a=>a.status!=='unknown');
   const classification=assumptions.some(a=>a.status==='changed')?'premise-changed':
     !allKnown||outcome==='unknown'?'undetermined':outcome==='not-met'?'judgement-wrong':'judgement-supported';
   const original={id:historical.id,sha256:historical.sha256,thesis:historical.thesis,assumptions:historical.assumptions,
     evidence:historical.evidence,asOf:historical.asOf,reviewOn:historical.reviewOn,intent:historical.intent,executionStatus:historical.executionStatus};
   const snapshot={schemaVersion:'investment-decision-review-result@1',decisionId,eventId,observedOn,outcome,assumptions:assumptions.map(a=>({id:a.id,status:a.status})),
     reviewEvidence:proven,classification,original,reviewedAt:stamp(),executionStatus:'not-executed'};
   const path=join(reviews,`${decisionId}--${eventId}.json`);
   let existing;try{existing=checked(await safeRead(path));}catch(e){if(e.code!=='ENOENT')throw e;}
   if(existing){const {sha256:_,reviewedAt:__, ...data}=existing;const {reviewedAt:___,...candidate}=snapshot;
    if(canonical(data)!==canonical(candidate))fail('DECISION_REVIEW_EVENT_CONFLICT');return {...existing,deduplicated:true};}
   const result={...snapshot,sha256:sha(snapshot)};const written=await immutable(path,result,{
    same:(old,now)=>canonical(without(old,'reviewedAt','sha256'))===canonical(without(now,'reviewedAt','sha256')),conflict:'DECISION_REVIEW_EVENT_CONFLICT'});
   return {...written.record,deduplicated:written.deduplicated};
  },
  async inspectReview({decisionId,eventId}){if(!ident(decisionId)||!ident(eventId))fail('DECISION_REVIEW_INVALID');return checked(await safeRead(join(reviews,`${decisionId}--${eventId}.json`)));}
 });
}
