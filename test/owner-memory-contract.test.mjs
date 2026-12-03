import {bindOwnerMemoryLocalEmbedding} from '../src/owner-memory-local-embedding.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createOwnerMemoryHandler} from '../src/owner-memory-http.mjs';
import {createOwnerMemoryStore} from '../src/owner-memory-pg.mjs';
const id='12345678-1234-1234-1234-123456789abc';
const base='https://owner.example';
test('HTTP owner-only CRUD enforces origin and never accepts workspace from body',async()=>{
 const calls=[]; const store=Object.fromEntries(['list','get','create','update','remove'].map(m=>[m,async(...a)=>{calls.push([m,...a]);return m==='list'?[]:{id};}]));
 const handle=createOwnerMemoryHandler({trustedOrigin:base,store,resolveSession:r=>({role:r.headers.get('role'),workspaceId:'trusted'})});
 const request=(m,path='',p,role='owner',origin=base)=>handle(new Request(base+'/api/owner/memories'+path,{method:m,headers:{role,origin,'content-type':'application/json'},body:p===undefined?undefined:JSON.stringify(p)}));
 assert.equal((await request('GET','',undefined,'guest')).status,404);
 assert.equal((await request('POST','',{body:'x'},'owner','https://outside.example')).status,403);
 assert.equal((await request('POST','',{body:'x',workspaceId:'other'})).status,400);
 assert.deepEqual(calls,[]);
 assert.equal((await request('GET')).status,200);
 assert.equal((await request('GET','/'+id)).status,200);
 assert.equal((await request('POST','',{body:'x'})).status,201);
 assert.equal((await request('PATCH','/'+id,{body:'y',version:1})).status,200);
 assert.equal((await request('DELETE','/'+id,{version:2})).status,204);
 assert.ok(calls.every(c=>c[1]==='trusted'));
});
test('store atomically updates embeddings, scopes recall and scrubs tombstones',async()=>{
 const calls=[]; const embed=async t=>t==='first'?[1,0]:[0,1];
 const db={query:async(s,p)=>{calls.push([s,p]);return {rows:[{id,version:1}]};}};
 const s=createOwnerMemoryStore({db,embed,dimensions:2,embeddingSpace:'fixture-v1'});
 await s.create('a','first'); await s.update('a',id,1,'second'); await s.remove('a',id,1); await s.recall('b','second');
 assert.equal(calls[0][1][3],'[1,0]');
 assert.match(calls[2][0],/SET body=\$4,embedding=\$5::vector,embedding_space=\$6,version=version\+1/);
 assert.equal(calls[2][1][4],'[0,1]');
 assert.match(calls[3][0],/body=NULL,embedding=NULL/);
 assert.match(calls[4][0],/workspace_id=\$1 AND deleted_at IS NULL/);
 assert.deepEqual(calls[4][1],['b','[0,1]',2,'fixture-v1']);
});

test('pinned local backend uses distinct query and document encoding without preview truncation',async()=>{
 const identity={model:'fixture',manifestSha256:'a'.repeat(64)}, calls=[];
 const encode=k=>async p=>{calls.push(k);assert.equal(p.kind,k);return {truncated:false,tokenIdsSha256:p.tokenIdsSha256,vector:[1,2]};};
 const a=bindOwnerMemoryLocalEmbedding({identity,maxTokens:4,tokenize:async p=>{calls.push(p.kind+'-tokens');assert.equal(p.truncation,false);return {truncated:false,tokenIds:[1,2]};},encodeDocument:encode('document'),encodeQuery:encode('query')},{...identity,dimensions:2,maxTokens:4});
 assert.deepEqual(await Promise.all([a.embed('saved','document'),a.embed('recent','query')]),[[1,2],[1,2]]);
 assert.deepEqual(calls,['document-tokens','document','query-tokens','query']);
 await assert.rejects(a.embed('x'.repeat(513),'query'));
 assert.equal(a.embeddingSpace,'local-sha256:'+identity.manifestSha256);
});
