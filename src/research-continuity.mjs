import {createHash} from 'node:crypto';
import {open, readFile, writeFile, mkdir, rename, lstat, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';

const VERSION='research-continuity@1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x,(_,v)=>obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=x=>createHash('sha256').update(typeof x==='string'?x:canonical(x)).digest('hex');
const identity=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const text=(x,max=500)=>typeof x==='string'&&x.trim()!==''&&Buffer.byteLength(x,'utf8')<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const date=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x;
const iso=()=>new Date().toISOString();
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const maxRecords=4096;

function validateChange(x){
 if(!obj(x)||!['fact','judgement','decision','todo'].includes(x.kind)||!identity(x.topic)||!identity(x.subject)||!text(x.statement,1200)||!obj(x.evidence)||
   !text(x.evidence.sourceRef,500)||!digest(x.evidence.sha256)||!text(x.evidence.locator,300)||
   (x.period!==undefined&&!text(x.period,80))||!obj(x.review)||!date(x.review.due)||!text(x.review.condition,300)||
   !Number.isInteger(x.importance)||x.importance<1||x.importance>5||
   (x.supersedes!==undefined&&!identity(x.supersedes)))fail('CONTINUITY_INVALID_CHANGE');
 return {kind:x.kind,topic:x.topic,subject:x.subject,statement:x.statement,period:x.period??null,
  evidence:{sourceRef:x.evidence.sourceRef,sha256:x.evidence.sha256,locator:x.evidence.locator},
  review:{due:x.review.due,condition:x.review.condition},importance:x.importance,supersedes:x.supersedes??null};
}
function changeId(x){return 'c'+sha([x.kind,x.topic,x.subject,x.period,x.evidence.sourceRef,x.evidence.sha256,x.evidence.locator,x.supersedes]).slice(0,40);}
function empty(){return {schemaVersion:VERSION,revision:0,project:null,changes:[],events:[]};}
function validateState(s){
 if(!obj(s)||s.schemaVersion!==VERSION||!Number.isSafeInteger(s.revision)||!Array.isArray(s.changes)||!Array.isArray(s.events)||s.changes.length>maxRecords||s.events.length>maxRecords*4)fail('CONTINUITY_CORRUPT');
 if(s.project!==null&&(!identity(s.project?.id)||!text(s.project.title)))fail('CONTINUITY_CORRUPT');
 const ids=new Set();for(const c of s.changes){if(!identity(c.id)||ids.has(c.id)||!['pending','active','replaced','revoked','source-invalid'].includes(c.status))fail('CONTINUITY_CORRUPT');ids.add(c.id);}
 return s;
}
async function ensureDirectory(path,make){
 if(make)await mkdir(path,{recursive:true});
 const stat=await lstat(path);
 if(!stat.isDirectory()||stat.isSymbolicLink())fail('CONTINUITY_UNSAFE_DIRECTORY');
}
async function load(root){
 await ensureDirectory(root,false);
 const path=join(root,'continuity.json');
 let stat;try{stat=await lstat(path);}catch(e){if(e.code==='ENOENT')return empty();throw e;}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)fail('CONTINUITY_UNSAFE_FILE');
 let data;try{data=JSON.parse(await readFile(path,'utf8'));}catch{fail('CONTINUITY_CORRUPT');}
 return validateState(data);
}
async function persist(root,state){
 const tmp=join(root,`.continuity-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
 const handle=await open(tmp,'wx',0o600);
 try{await handle.writeFile(canonical(state)+'\n');await handle.sync();}finally{await handle.close();}
 try{await rename(tmp,join(root,'continuity.json'));}catch(e){await rm(tmp,{force:true});throw e;}
 const dir=await open(root,'r');try{await dir.sync();}finally{await dir.close();}
}
async function locked(root,action){
 const lock=join(root,'.continuity-lock');
 try{await mkdir(lock);}catch(e){if(e.code==='EEXIST')fail('CONTINUITY_LOCKED');throw e;}
 try{const s=await load(root);const out=await action(s);if(out.changed){s.revision++;await persist(root,s);}return out.value;}
 finally{await rm(lock,{recursive:true});}
}
function addEvent(s,kind,id,detail){s.events.push({revision:s.revision+1,kind,id,detail,at:iso()});}
function find(s,id){const c=s.changes.find(c=>c.id===id);if(!c)fail('CONTINUITY_NOT_FOUND');return c;}

/** The supplied projectDir is an already-authorized Project root. This module never lists sibling projects. */
export async function openResearchContinuity({projectDir,readOnly=false}){
 if(typeof projectDir!=='string'||!projectDir)fail('CONTINUITY_PROJECT_REQUIRED');
 const root=resolve(projectDir,'continuity');
 if(!readOnly)await ensureDirectory(root,true);
 else await ensureDirectory(root,false);
 const current=async()=>validateState(await load(root));
 async function mutate(fn){if(readOnly)fail('CONTINUITY_READ_ONLY');return locked(root,fn);}
 return Object.freeze({
  async register({id,title}){
   if(!identity(id)||!text(title))fail('CONTINUITY_INVALID_PROJECT');
   return mutate(s=>{
    if(s.project){if(s.project.id!==id)fail('CONTINUITY_PROJECT_MISMATCH');return {changed:false,value:s.project};}
    s.project={id,title,registeredAt:iso()};addEvent(s,'registered',id,null);return {changed:true,value:s.project};
   });
  },
  async propose(input){const x=validateChange(input),id=changeId(x);
   return mutate(s=>{
    if(!s.project)fail('CONTINUITY_PROJECT_NOT_REGISTERED');
    const found=s.changes.find(c=>c.id===id);if(found)return {changed:false,value:{id,status:found.status,deduplicated:true}};
    if(s.changes.length>=maxRecords)fail('CONTINUITY_LIMIT');
    if(x.supersedes){const old=find(s,x.supersedes);if(old.status!=='active'||old.kind!==x.kind||old.subject!==x.subject||old.topic!==x.topic||old.period!==x.period)fail('CONTINUITY_INVALID_REPLACEMENT');}
    const c={id,...x,status:'pending',createdAt:iso(),updatedAt:iso()};s.changes.push(c);addEvent(s,'proposed',id,{kind:x.kind,sourceRef:x.evidence.sourceRef});
    return {changed:true,value:{id,status:c.status,deduplicated:false}};
   });
  },
  async confirm(id){return mutate(s=>{
   const c=find(s,id);if(c.status==='active')return {changed:false,value:{id,status:c.status}};
   if(c.status!=='pending')fail('CONTINUITY_NOT_CONFIRMABLE');
   if(c.supersedes){const old=find(s,c.supersedes);if(old.status!=='active')fail('CONTINUITY_REPLACED_OR_INVALID');old.status='replaced';old.updatedAt=iso();addEvent(s,'replaced',old.id,{by:id});}
   c.status='active';c.updatedAt=iso();addEvent(s,'confirmed',id,{supersedes:c.supersedes});return {changed:true,value:{id,status:c.status}};
  });},
  async revoke(id,reason){if(!text(reason,300))fail('CONTINUITY_REASON_REQUIRED');return mutate(s=>{
   const c=find(s,id);if(c.status==='revoked')return {changed:false,value:{id,status:c.status}};
   if(!['active','pending'].includes(c.status))fail('CONTINUITY_NOT_REVOCABLE');c.status='revoked';c.updatedAt=iso();addEvent(s,'revoked',id,{reason});return {changed:true,value:{id,status:c.status}};
  });},
  async invalidateSource({sourceRef,sha256}){if(!text(sourceRef,500)||!digest(sha256))fail('CONTINUITY_SOURCE_INVALID');return mutate(s=>{
   const changed=s.changes.filter(c=>['pending','active'].includes(c.status)&&c.evidence.sourceRef===sourceRef&&c.evidence.sha256===sha256);
   for(const c of changed){c.status='source-invalid';c.updatedAt=iso();addEvent(s,'source-invalid',c.id,{sourceRef});}
   return {changed:changed.length>0,value:{invalidated:changed.map(c=>c.id)}};
  });},
  async inspect(){const s=await current();return {schemaVersion:VERSION,revision:s.revision,project:s.project,changes:s.changes};},
  async brief({kind,on,maxItems=3,since}){
   if(!['morning','evening'].includes(kind)||!date(on)||!Number.isInteger(maxItems)||maxItems<1||maxItems>5||since!==undefined&&!date(since))fail('CONTINUITY_BRIEF_ARGUMENT');
   const s=await current();if(!s.project)fail('CONTINUITY_PROJECT_NOT_REGISTERED');
   if(kind==='morning'){
    const items=s.changes.filter(c=>c.status==='active'&&c.review.due<=on)
     .sort((a,b)=>b.importance-a.importance||a.review.due.localeCompare(b.review.due)||a.id.localeCompare(b.id))
     .slice(0,maxItems).map(c=>({id:c.id,kind:c.kind,subject:c.subject,topic:c.topic,statement:c.statement,review:c.review,evidence:c.evidence}));
    return {schemaVersion:'continuity-brief@1',kind,on,projectId:s.project.id,items};
   }
   const events=s.events.filter(e=>e.at.slice(0,10)>= (since??on)&&e.at.slice(0,10)<=on&&['confirmed','replaced','revoked','source-invalid'].includes(e.kind));
   const ids=[...new Set(events.map(e=>e.id))];const items=ids.map(id=>{
    const c=find(s,id);return {...{id,kind:c.kind,subject:c.subject,topic:c.topic,statement:c.statement,status:c.status},events:events.filter(e=>e.id===id).map(e=>({kind:e.kind,at:e.at,detail:e.detail})),evidence:c.evidence,importance:c.importance};
   }).sort((a,b)=>b.importance-a.importance||a.id.localeCompare(b.id)).slice(0,maxItems);
   return {schemaVersion:'continuity-brief@1',kind,on,projectId:s.project.id,items};
  }
 });
}
