import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {compareSourceClaims,saveSourceDispute,readSourceDispute} from '../src/source-disputes.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
function value({id,scope='consolidated',scopeId='all',period='2026-09-30',amount=100,revision=1,sourceKind='primary',supersedes=null}={}){
 const excerpt=`Revenue ${amount} CNY million (${id})`;
 return {id,subject:'issuer-a',metric:'revenue',period:{start:'2026-07-01',end:period},basis:{scope,scopeId,method:'GAAP',unit:'CNY million'},
  value:{kind:'number',normalized:amount,unit:'CNY million'},source:{id:`filing-${id}`,documentId:'issuer-q3',originalSha256:'a'.repeat(64),excerptSha256:sha(excerpt),excerpt,revision,kind:sourceKind,locator:{page:3,line:12},supersedes}};
}
const proof=async ({documentId,locator,originalSha256})=>{assert.equal(documentId,'issuer-q3');assert.equal(locator.page,3);return proof.current;};
test('same-period consolidated versus segment is not a conflict',async()=>{
 const result=await compareSourceClaims({left:value({id:'one'}),right:value({id:'two',scope:'segment',scopeId:'main',amount:80})});
 assert.equal(result.classification,'not-comparable');assert.equal(result.reason,'different-reporting-basis-or-scope');assert.equal(result.adopted,null);
});
test('missing original proof never chooses between incompatible primary/secondary claims',async()=>{
 const result=await compareSourceClaims({left:value({id:'one'}),right:value({id:'two',amount:70,sourceKind:'secondary'})});
 assert.equal(result.classification,'unresolved');assert.equal(result.reviewRequired,true);assert.equal(result.adopted,null);
 assert.deepEqual(result.verifiedOriginals,[false,false]);assert.equal(result.right.source.locator.line,12);
});
test('explicit verified revision wins, immutable report survives a cold read',async()=>{
 const a=value({id:'one'}),b=value({id:'two',amount:70,revision:2,supersedes:'filing-one'});
 const result=await compareSourceClaims({left:a,right:b,resolveOriginal:async ({documentId,locator})=>{
  assert.equal(documentId,'issuer-q3');assert.equal(locator.page,3);return 'incorrect original excerpt';
 }}).catch(e=>e);assert.equal(result.code,'DISPUTE_SOURCE_PROOF_FAILED');
 let called=0;const unproved=await compareSourceClaims({left:a,right:b,resolveOriginal:async()=>[a.source.excerpt,b.source.excerpt][called++]});
 assert.equal(unproved.classification,'unresolved');assert.equal(unproved.adopted,null);
 called=0;const verified=await compareSourceClaims({left:a,right:b,resolveOriginal:async()=>[a.source.excerpt,b.source.excerpt][called++],
  resolveSupersession:async ({older,newer,documentId})=>documentId==='issuer-q3'&&older.sourceId==='filing-one'&&newer.sourceId==='filing-two'&&older.revision===1&&newer.revision===2});
 assert.equal(verified.classification,'superseded');assert.equal(verified.adopted.claimId,'two');
 const root=await mkdtemp(join(tmpdir(),'dispute-'));try{await saveSourceDispute({directory:root,result:verified});const cold=await readSourceDispute({directory:root,comparisonSha256:verified.comparisonSha256});assert.deepEqual(cold,verified);}finally{await rm(root,{recursive:true,force:true});}
});
