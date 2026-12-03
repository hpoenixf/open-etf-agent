import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createResearchProject,submitResearchTask,inspectResearchTask} from '../src/research-project.mjs';
import {createMaterialPreflight,openMaterialPreflight} from '../src/material-preflight.mjs';
import {loadProjectSources} from '../src/project-sources.mjs';
import {startMaterialPreflightServer} from '../src/material-preflight-http.mjs';
import {mockWebNetwork} from './fixtures/web-network.mjs';

const rootUrl='https://example.com',webUrl=rootUrl+'/preflight-good',badUrl=rootUrl+'/preflight-repair',unknownUrl=rootUrl+'/preflight-unknown';
const page={headers:{'content-type':'text/html; charset=utf-8'},body:'<h1>Synthetic source</h1><p>Source facts retained for the selected round only.</p>'};
async function setup(t){
  const projectDir=await mkdtemp(join(tmpdir(),'material-preflight-'));
  t.after(()=>rm(projectDir,{recursive:true,force:true}));
  await createResearchProject({directory:projectDir,config:{schemaVersion:'research-project@1',
    gateway:{mode:'fixture',provider:'fixture',protocol:'fixture@1',model:'preflight-test'},capabilities:['report','pdf']}});
  return projectDir;
}
const upload=(name,bytes)=>({name,base64:Buffer.from(bytes).toString('base64')});

test('normal: real HTTP PDF / Markdown / CSV / web preflight → preview, dedup, primary, removal and frozen ordinary Run',async t=>{
  const network=mockWebNetwork(t,{passthroughLoopback:true,routes:{[rootUrl+'/robots.txt']:{body:'User-agent: *\nAllow: /\n'},[webUrl]:page}});
  const projectDir=await setup(t),server=await startMaterialPreflightServer({projectDir});
  t.after(()=>server.close());
  const call=async(path,body)=>{
    const response=await fetch(server.origin+path,body===undefined?{}:{method:'POST',headers:{origin:server.origin,'content-type':'application/json'},body:JSON.stringify(body)});
    const value=await response.json();assert.equal(response.ok,true,JSON.stringify(value));return value;
  };
  const pdf=JSON.parse(await readFile(new URL('../fixtures/local-pdf.json',import.meta.url),'utf8')).documents.text.base64;
  let state=await call('/api/material-preflights',{}),route='/api/material-preflights/'+state.id;
  state=await call(route+'/files',{expectedRevision:state.revision,files:[
    {name:'synthetic.pdf',base64:pdf},upload('notes.md','# Removed draft notes\nThis should not enter the final selection.'),
    upload('same-content.md','# Removed draft notes\nThis should not enter the final selection.'),upload('data.csv','fund,fee\nSYNTHETIC_A,0.20%\n'),
  ]});
  assert.equal(state.items.length,3);assert.ok(state.items.every(item=>item.status==='ready'));
  const pdfItem=state.items.find(item=>item.kind==='pdf'),notes=state.items.find(item=>item.name==='notes.md'),csv=state.items.find(item=>item.name==='data.csv');
  assert.equal(pdfItem.pages,3);assert.equal(pdfItem.readablePages,2);
  const blank=await call(route+'/preview?itemId='+pdfItem.id+'&page=2');assert.equal(blank.text,'');assert.equal(blank.page,2);
  state=await call(route+'/urls',{expectedRevision:state.revision,urls:[webUrl,webUrl+'#section'],approvePublicFetch:true});
  assert.equal(state.items.length,4);assert.equal(network.calls.length,2);
  state=await call(route+'/primary',{expectedRevision:state.revision,itemId:csv.id});
  state=await call(route+'/remove',{expectedRevision:state.revision,itemId:notes.id});
  const callsBeforeFreeze=network.calls.length;
  state=await call(route+'/freeze',{expectedRevision:state.revision});
  assert.equal(state.status,'frozen');assert.equal(state.items.length,3);assert.match(state.runCommand,/run submit/);
  const loaded=await loadProjectSources({projectDir,manifestSha256:state.frozen.manifestSha256});
  assert.equal(loaded.manifest.schemaVersion,'project-sources@3');assert.equal(loaded.manifest.members.length,3);
  assert.equal(loaded.catalog.documents.length,2);assert.equal(loaded.pdfSnapshot.pages.length,3);
  assert.equal(loaded.primarySource.manifestSha256,csv.manifestSha256);
  assert.doesNotMatch(JSON.stringify(loaded.catalog),/Removed draft notes/);
  await submitResearchTask({projectDir,runId:'preflight-normal',question:'Compare only the frozen synthetic sources.',sourceManifestSha256:state.frozen.manifestSha256});
  assert.equal((await inspectResearchTask({projectDir,runId:'preflight-normal'})).definition.sourceManifestSha256,state.frozen.manifestSha256);
  assert.equal(network.calls.length,callsBeforeFreeze);
  const store=await openMaterialPreflight({projectDir,id:state.id});
  await assert.rejects(store.remove({itemId:csv.id,expectedRevision:state.revision}),error=>error.code==='PREFLIGHT_FROZEN');
  assert.equal((await store.read()).frozen.manifestSha256,state.frozen.manifestSha256);
});

test('critical repair boundary: retry only known failed item, preserve successful bytes, and never replay removed unknown operations',async t=>{
  const routes={[rootUrl+'/robots.txt']:{body:'User-agent: *\nAllow: /\n'},[webUrl]:page,
    [badUrl]:{status:403,body:'Synthetic denied response'},[unknownUrl]:{error:true}};
  const network=mockWebNetwork(t,{routes}),projectDir=await setup(t);
  let state=await createMaterialPreflight({projectDir}),store=await openMaterialPreflight({projectDir,id:state.id});
  state=await store.addUrls({expectedRevision:state.revision,urls:[webUrl,badUrl,unknownUrl],approvePublicFetch:true});
  const good=state.items.find(item=>item.url===webUrl),bad=state.items.find(item=>item.url===badUrl),unknown=state.items.find(item=>item.url===unknownUrl);
  assert.equal(good.status,'ready');assert.equal(bad.status,'failed');assert.equal(unknown.status,'unknown');
  const success=JSON.stringify(await loadProjectSources({projectDir,manifestSha256:good.manifestSha256}));
  routes[badUrl]=page;const before=network.calls.length;
  state=await store.retryFailed({expectedRevision:state.revision,approvePublicFetch:true});
  assert.equal(network.calls.length,before+2);assert.equal(state.items.find(item=>item.id===bad.id).status,'ready');
  assert.equal(state.items.find(item=>item.id===good.id).attempts.length,1);
  assert.equal(JSON.stringify(await loadProjectSources({projectDir,manifestSha256:good.manifestSha256})),success);
  const afterRepair=network.calls.length;
  state=await store.remove({expectedRevision:state.revision,itemId:unknown.id});
  state=await store.addUrls({expectedRevision:state.revision,urls:[unknownUrl],approvePublicFetch:true});
  assert.equal(state.items.find(item=>item.id===unknown.id).status,'unknown');assert.equal(network.calls.length,afterRepair);
  await assert.rejects(store.retryFailed({expectedRevision:state.revision,itemIds:[unknown.id],approvePublicFetch:true}),error=>error.code==='PREFLIGHT_RETRY_FAILED_ONLY');
  state=await store.remove({expectedRevision:state.revision,itemId:good.id});
  state=await store.addUrls({expectedRevision:state.revision,urls:[webUrl],approvePublicFetch:true});
  assert.equal(state.items.find(item=>item.id===good.id).manifestSha256,good.manifestSha256);assert.equal(network.calls.length,afterRepair);
  state=await store.remove({expectedRevision:state.revision,itemId:unknown.id});
  state=await store.freeze({expectedRevision:state.revision});
  const frozen=await loadProjectSources({projectDir,manifestSha256:state.frozen.manifestSha256});
  assert.equal(frozen.catalog.documents.length,2);assert.equal(network.calls.length,afterRepair);
  assert.ok(frozen.catalog.documents.every(doc=>doc.web.requestedUrl!==unknownUrl));
});
