import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,lstat,open} from 'node:fs/promises';
import {join,resolve} from 'node:path';

export const DISPUTE_VERSION='source-dispute@1';
const fail=code=>{throw Object.assign(new Error(code),{code});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>JSON.stringify(x,(_,v)=>obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=x=>createHash('sha256').update(typeof x==='string'?x:canonical(x)).digest('hex');
const validHash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const ident=x=>typeof x==='string'&&/^[a-zA-Z0-9][\w.-]{0,99}$/.test(x);
const label=(x,n=500)=>typeof x==='string'&&!!x.trim()&&Buffer.byteLength(x)<=n&&!/[\u0000-\u001f\u007f]/.test(x);
const date=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x;
function claim(raw){
 if(!obj(raw)||!ident(raw.id)||!ident(raw.subject)||!ident(raw.metric)||!obj(raw.period)||!date(raw.period.start)||!date(raw.period.end)||raw.period.start>raw.period.end||
  !obj(raw.basis)||!['consolidated','segment','fund','share-class'].includes(raw.basis.scope)||!label(raw.basis.scopeId,100)||
  !label(raw.basis.method,100)||!label(raw.basis.unit,40)||!obj(raw.value)||!['number','text'].includes(raw.value.kind)||
  (raw.value.kind==='number'&&(!Number.isFinite(raw.value.normalized)||!label(raw.value.unit,40)))||
  (raw.value.kind==='text'&&!label(raw.value.normalized,500))||!obj(raw.source)||!ident(raw.source.id)||!ident(raw.source.documentId)||
  !validHash(raw.source.originalSha256)||!validHash(raw.source.excerptSha256)||!label(raw.source.excerpt,2000)||
  sha(raw.source.excerpt)!==raw.source.excerptSha256||!Number.isSafeInteger(raw.source.revision)||raw.source.revision<1||
  !['primary','secondary'].includes(raw.source.kind)||!obj(raw.source.locator)||
  !Number.isSafeInteger(raw.source.locator.page)||raw.source.locator.page<1||
  !Number.isSafeInteger(raw.source.locator.line)||raw.source.locator.line<1||
  (raw.source.supersedes!==null&&raw.source.supersedes!==undefined&&!ident(raw.source.supersedes)))fail('DISPUTE_INVALID_CLAIM');
 return {id:raw.id,subject:raw.subject,metric:raw.metric,period:{...raw.period},basis:{...raw.basis},value:{...raw.value},
  source:{id:raw.source.id,documentId:raw.source.documentId,originalSha256:raw.source.originalSha256,excerptSha256:raw.source.excerptSha256,
   excerpt:raw.source.excerpt,revision:raw.source.revision,kind:raw.source.kind,locator:{...raw.source.locator},supersedes:raw.source.supersedes??null}};
}
function same(a,b,keys){return keys.every(k=>a[k]===b[k]);}
function supersession(a,b){return a.source.documentId===b.source.documentId&&b.source.revision>a.source.revision&&b.source.supersedes===a.source.id;}
function equalValue(a,b){return a.value.kind===b.value.kind&&a.value.unit===b.value.unit&&a.value.normalized===b.value.normalized;}
/** resolveOriginal is an ORIGINAL evidence-reader callback, not model-written evidence. */
export async function compareSourceClaims({left:rawLeft,right:rawRight,resolveOriginal,resolveSupersession}={}){
 const left=claim(rawLeft),right=claim(rawRight);if(left.id===right.id)fail('DISPUTE_SAME_CLAIM');
 const verified=[];
 for(const c of [left,right]){
  if(!resolveOriginal){verified.push(false);continue;}
  const original=await resolveOriginal({documentId:c.source.documentId,originalSha256:c.source.originalSha256,locator:c.source.locator});
  if(typeof original!=='string'||sha(original)!==c.source.excerptSha256||original!==c.source.excerpt)fail('DISPUTE_SOURCE_PROOF_FAILED');
  verified.push(true);
 }
 let classification='unresolved',reason='same-context-inconsistent',adopted=null;
 if(!same(left,right,['subject','metric'])){classification='not-comparable';reason='different-subject-or-metric';}
 else if(!same(left.period,right.period,['start','end'])){classification='not-comparable';reason='different-reporting-period';}
 else if(!same(left.basis,right.basis,['scope','scopeId','method','unit'])||left.value.kind!==right.value.kind||left.value.unit!==right.value.unit){
  classification='not-comparable';reason='different-reporting-basis-or-scope';
 }else if(equalValue(left,right)){classification='consistent';reason='same-normalized-claim';}
 else if(supersession(left,right)||supersession(right,left)){
  const older=supersession(left,right)?left:right,latest=supersession(left,right)?right:left;
  // A model-provided supersedes field is only a claim; verify the actual
  // source registry's revision chain separately from the two original excerpts.
  const revisionProved=verified.every(Boolean)&&typeof resolveSupersession==='function'&&
   await resolveSupersession({documentId:older.source.documentId,older:{sourceId:older.source.id,revision:older.source.revision,originalSha256:older.source.originalSha256},
    newer:{sourceId:latest.source.id,revision:latest.source.revision,originalSha256:latest.source.originalSha256}})===true;
  classification=revisionProved?'superseded':'unresolved';reason=revisionProved?'documented-revision-replaces-old-claim':'unverified-revision';
  if(revisionProved)adopted={claimId:latest.id,sourceId:latest.source.id,reason:'verified-explicit-revision-chain'};
 }else if(left.source.kind==='secondary'||right.source.kind==='secondary'){
  classification='unresolved';reason=left.source.kind===right.source.kind?'secondary-claims-disagree':'primary-vs-secondary-discrepancy';
 }
 const result={schemaVersion:DISPUTE_VERSION,classification,reason,verifiedOriginals:verified,adopted,
  left,right,reviewRequired:classification==='unresolved',
  rationale:adopted?'The original revision link is verified; the earlier claim remains traceable.':
   classification==='unresolved'?'Comparable sources disagree or provenance is insufficient; no automatic selection.':
   classification==='not-comparable'?'Different periods or reporting basis do not constitute a direct contradiction.':'No unresolved same-basis contradiction.'};
 return {...result,comparisonSha256:sha(result)};
}
async function safeDir(path){const stat=await lstat(path);if(!stat.isDirectory()||stat.isSymbolicLink())fail('DISPUTE_UNSAFE_DIRECTORY');}
export async function saveSourceDispute({directory,result}){
 if(!obj(result)||result.schemaVersion!==DISPUTE_VERSION||!validHash(result.comparisonSha256)||
  sha(Object.fromEntries(Object.entries(result).filter(([k])=>k!=='comparisonSha256')))!==result.comparisonSha256)fail('DISPUTE_INVALID_RESULT');
 const root=resolve(directory);await mkdir(root,{recursive:true});await safeDir(root);
 const name=`${result.comparisonSha256}.json`,path=join(root,name),body=canonical(result)+'\n';
 try{const file=await open(path,'wx',0o600);try{await file.writeFile(body);await file.sync();}finally{await file.close();}}
 catch(e){if(e.code!=='EEXIST')throw e;if(await readFile(path,'utf8')!==body)fail('DISPUTE_IMMUTABLE_CONFLICT');}
 return {comparisonSha256:result.comparisonSha256,path};
}
export async function readSourceDispute({directory,comparisonSha256}){
 if(!validHash(comparisonSha256))fail('DISPUTE_INVALID_HASH');const root=resolve(directory);await safeDir(root);
 const path=join(root,`${comparisonSha256}.json`),stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)fail('DISPUTE_UNSAFE_FILE');
 const parsed=JSON.parse(await readFile(path,'utf8'));
 if(parsed.comparisonSha256!==comparisonSha256||sha(Object.fromEntries(Object.entries(parsed).filter(([k])=>k!=='comparisonSha256')))!==comparisonSha256)fail('DISPUTE_CORRUPT');
 return parsed;
}
