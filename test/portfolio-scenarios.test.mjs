import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {analyzePortfolioScenarios} from '../src/portfolio-scenarios.mjs';
import {createOwnerPortfolioScenarioHttp} from '../src/owner-portfolio-http.mjs';
import {renderPortfolioScenarioHtml} from '../src/portfolio-scenario-export.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/portfolio-scenarios.json',import.meta.url),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function privateInputs(root) {
  const names={statement:'statement',composition:'compositions',factors:'riskFactors',scenarios:'scenarios'},paths={};
  for(const [key,value] of Object.entries(names)) {
    paths[key]=join(root,key+'.json');
    await writeFile(paths[key],JSON.stringify(fixture[value]),{mode:0o600});
  }
  return paths;
}

test('normal: private saved statement → two scenarios → immutable JSON / HTML / CSV exports, without source writes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'portfolio-scenarios-normal-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=await privateInputs(root),before=await Promise.all(Object.values(paths).map(path=>readFile(path).then(sha)));
  const out=join(root,'report');
  const args=Object.entries(paths).flatMap(([key,value])=>['--'+key,value]);
  const run=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../src/portfolio-scenario-cli.mjs',import.meta.url)),...args,'--out',out]);
  assert.equal(run.stderr,'');
  const receipt=JSON.parse(run.stdout),report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
  assert.equal(receipt.status,'exported');
  assert.deepEqual(report.comparisons.map(row=>row.portfolioImpactCents),[-1010000,503000]);
  assert.deepEqual(report.comparisons.map(row=>row.portfolioReturnBps),[-1010,503]);
  assert.equal(report.comparisons[0].postScenarioTotalCents,8990000);
  assert.equal(report.comparisons[0].coverage.calculatedBps,10000);
  const equity=report.comparisons[0].contributions.find(row=>row.assetId==='DEMO:EQUITY');
  assert.equal(equity.localImpactCents,-800000);
  assert.equal(equity.fxImpactCents,-200000);
  assert.equal(equity.interactionAndRoundingCents,40000);
  for(const row of report.comparisons)assert.equal(row.contributions.reduce((sum,item)=>sum+item.impactCents,0),row.knownImpactCents);
  for(const file of receipt.files)assert.equal(sha(await readFile(join(out,file.name))),file.sha256);
  const html=await readFile(join(out,'report.html'),'utf8'),csv=await readFile(join(out,'report.csv'),'utf8');
  assert.match(html,/持仓情景分析/);assert.match(html,/修正久期 5 年/);assert.doesNotMatch(html,/<script\b|<link\b|<img\b/);
  assert.match(csv,/risk-off/);assert.match(csv,/sha256|Known slice only/);
  assert.deepEqual(await Promise.all(Object.values(paths).map(path=>readFile(path).then(sha))),before);
});

test('critical boundary: missing duration leaves bond impact unknown, with total denominator and no guessed total',()=>{
  const input=structuredClone(fixture);
  delete input.riskFactors.find(row=>row.assetClass==='bond').modifiedDurationYears;
  input.riskFactors[0].label='<script>untrusted source label</script>';
  const report=analyzePortfolioScenarios(input),row=report.comparisons[0];
  assert.equal(row.status,'partial');
  assert.equal(row.coverage.calculatedBps,7000);assert.equal(row.coverage.notCalculatedBps,3000);
  assert.equal(row.knownImpactCents,-860000);assert.equal(row.knownContributionBps,-860);
  assert.equal(row.portfolioImpactCents,null);assert.equal(row.portfolioReturnBps,null);assert.equal(row.postScenarioTotalCents,null);
  assert.deepEqual(row.uncovered.map(item=>[item.assetId,item.reason,item.valueCents,item.fundCodes]),
    [['DEMO:BOND','MISSING_MODIFIED_DURATION',3000000,['000003']]]);
  const html=renderPortfolioScenarioHtml(report);
  assert.match(html,/缺少修正久期/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script\b/);
});

test('required owner isolation: host-scoped owner can analyze, guest / other workspace / forged role / other origin cannot',async t=>{
  const root=await mkdtemp(join(tmpdir(),'portfolio-scenarios-scope-')),paths=await privateInputs(root);
  const origin='https://owner.example.invalid';
  const handler=createOwnerPortfolioScenarioHttp({resolveSession:req=>{
    if(req.headers.cookie==='synthetic=owner')return {kind:'owner',portfolioAccess:true};
    if(req.headers.cookie==='synthetic=other-workspace')return {kind:'owner',portfolioAccess:false};
    return {kind:'guest',portfolioAccess:true};
  },snapshotFile:paths.statement,compositionFile:paths.composition,riskFactorsFile:paths.factors,origin});
  const server=createServer((req,res)=>handler(req,res).then(handled=>{if(!handled)res.writeHead(404).end();}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port+'/api/owner/portfolio/scenarios';
  const post=headers=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({scenarios:fixture.scenarios})});
  for(const headers of [{}, {cookie:'synthetic=guest','x-owner-role':'owner'}, {cookie:'synthetic=other-workspace'},
    {cookie:'synthetic=owner',origin:'https://other.example.invalid'}]) {
    const response=await post(headers);assert.equal(response.status,403);assert.deepEqual(await response.json(),{status:'denied'});
  }
  const response=await post({cookie:'synthetic=owner',origin});
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store, private');
  assert.equal((await response.json()).comparisons[0].portfolioImpactCents,-1010000);
});
