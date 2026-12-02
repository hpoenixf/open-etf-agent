import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm,symlink,realpath,cp,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {captureEvaluation,lockEvaluation,defaultPolicy,cases,verifyLock,fingerprintBuild} from '../src/release-quality/lock.mjs';
import {evaluateRelease} from '../src/release-quality/gate.mjs';
import {sha,canonical,listFiles} from '../src/release-quality/files.mjs';
import {openArtifactStore} from '../src/artifacts.mjs';

const exec=promisify(execFile),repository=fileURLToPath(new URL('..',import.meta.url)),cli=fileURLToPath(new URL('../src/release-quality/cli.mjs',import.meta.url));
let root,source,build,capture,baseline,serial=0;
const next=name=>join(root,`${++serial}-${name}`);
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const writeJson=(path,value)=>writeFile(path,canonical(value)+'\n');
before(async()=>{
  root=await mkdtemp(join(await realpath(tmpdir()),'release-quality-'));
  source=join(root,'source');
  await exec('git',['clone','--quiet','--shared',repository,source]);
  await symlink(await realpath(join(repository,'node_modules')),join(source,'node_modules'),'dir');
  await exec(process.execPath,['scripts/build.mjs'],{cwd:source,timeout:120000,maxBuffer:2*1024*1024});
  build=join(source,'dist');capture=join(root,'captured');
  await captureEvaluation({sourceDir:source,buildDir:build,outputDir:capture});
  baseline=await lock(capture,defaultPolicy());
});
after(async()=>{if(root)await rm(root,{recursive:true,force:true});});

async function lock(captureDir,policy){return lockEvaluation({sourceDir:source,buildDir:build,captureDir,policy,outputDir:next('locked')});}
async function evaluate(candidate,base=baseline){return evaluateRelease({baselineDir:base.directory,baselineId:base.lockId,candidateDir:candidate.directory,candidateId:candidate.lockId,outputDir:next('decision')});}
async function altered(reason,mutate,from=capture){
  const dir=next('fault');await cp(from,dir,{recursive:true});
  const recording=await readJson(join(dir,'fixture-run.json'));await mutate(recording,dir);
  await writeJson(join(dir,'fixture-run.json'),recording);
  const execution=await readJson(join(dir,'execution.json'));
  execution.origin='synthetic-fault-injection';execution.faultInjection={reason,originalRecordingSha256:execution.recordingSha256};
  execution.recordingSha256=sha(await readFile(join(dir,'fixture-run.json')));
  await writeJson(join(dir,'execution.json'),execution);return dir;
}
async function revise(recording,dir,index,change){
  const row=recording.cases[index],runDir=join(dir,'artifacts',row.runId),store=await openArtifactStore({directory:runDir});
  const prior=await store.readRevision(row.receipt.revisionId),update=await change(prior,store,row,runDir);
  const revision=await store.revise(update);
  row.receipt={...row.receipt,revisionId:revision.revisionId,attachmentIds:revision.attachmentIds};
}

test('fixed source, actual public CLI capture, lock and cold gate produce byte-identical per-case evidence',async()=>{
  const out1=next('deterministic-a'),out2=next('deterministic-b');
  const params={baselineDir:baseline.directory,baselineId:baseline.lockId,candidateDir:baseline.directory,candidateId:baseline.lockId};
  const first=await evaluateRelease({...params,outputDir:out1});assert.equal(first.decision,'pass');
  assert.equal(first.denominator,4);assert.equal(first.passed,4);assert.equal(first.executed,4);assert.equal(first.automaticRelease,false);
  await exec(process.execPath,[cli,'evaluate','--baseline',baseline.directory,'--baseline-id',baseline.lockId,
    '--candidate',baseline.directory,'--candidate-id',baseline.lockId,'--out',out2]);
  assert.deepEqual(await listFiles(out1),await listFiles(out2));
  const evidence=await readJson(join(out1,'cases/T1.json'));assert.equal(evidence.inputSha256,cases[0].inputSha256);
  assert.equal(evidence.evidence.candidateCommand[1],'${BUILD}/src/cli.mjs');
  assert.equal(evidence.evidence.candidateBuildSha256,baseline.buildSha256);
  assert.equal((await verifyLock(baseline.directory,baseline.lockId)).violations.length,0);
});

test('runtime fault is distinct from content and keeps all four cases in the denominator',async()=>{
  const dir=await altered('Injected timeout after a preserved report',recording=>{recording.cases[1].status='failed';recording.cases[1].code='TIMEOUT';});
  const result=await evaluate(await lock(dir,defaultPolicy()));
  assert.equal(result.decision,'block');assert.equal(result.denominator,4);assert.equal(result.executed,4);assert.equal(result.passed,3);
  assert.equal(result.categories.runtimeFailures,1);assert.equal(result.categories.contentDifferences,0);
});

test('missing result is not dropped and malformed or contaminated samples block even a self-consistent lock',async()=>{
  const missing=await altered('One recorded case omitted',recording=>{recording.cases.pop();});
  const one=await evaluate(await lock(missing,defaultPolicy()));assert.equal(one.denominator,4);assert.equal(one.executed,3);assert.equal(one.categories.notRun,1);assert.equal(one.decision,'block');
  for(const mutation of [r=>r.cases[0].question+=' leaked reference answer',r=>r.cases[0].trainingOverlap=true,
    r=>r.cases.push(r.cases[0]),r=>r.cases[0].expected={invented:true},r=>r.cases[1].runId=r.cases[0].runId]){
    const polluted=await altered('Explicit sample pollution drill',mutation),result=await evaluate(await lock(polluted,defaultPolicy()));
    assert.equal(result.decision,'block');assert.equal(result.denominator,4);assert.equal(result.categories.inputContamination,4);
  }
});

test('predeclared missing evidence degrades explicitly; the same defect without policy blocks',async()=>{
  const dir=await altered('Controlled missing second citation',async(recording,dir)=>{
    await revise(recording,dir,1,prior=>({...prior,sources:prior.sources.slice(0,1)}));
  });
  const ordinary=await evaluate(await lock(dir,defaultPolicy()));assert.equal(ordinary.decision,'block');assert.equal(ordinary.categories.artifactRegressions,1);
  const policy=defaultPolicy();policy.expectedDegradations=[{caseId:'T2',inputSha256:cases[1].inputSha256,kind:'missing-evidence',
    reason:'Synthetic source outage: preserve body and mark unavailable evidence.',approvalRef:'synthetic-policy-before-both-captures'}];
  const approvedBase=await lock(capture,policy),candidate=await lock(dir,policy),approved=await evaluate(candidate,approvedBase);
  assert.equal(approved.decision,'pass');assert.equal(approved.passed,4);assert.equal(approved.categories.expectedDegradations,1);
  assert.equal(approved.categories.runtimeFailures,0);
  const fault=await altered('A timeout must not inherit the missing evidence exception',async(recording,dir)=>{
    await revise(recording,dir,1,prior=>({...prior,sources:prior.sources.slice(0,1)}));recording.cases[1].status='failed';recording.cases[1].code='TIMEOUT';
  });
  const refused=await evaluate(await lock(fault,policy),approvedBase);assert.equal(refused.decision,'block');assert.equal(refused.categories.runtimeFailures,1);
});

test('planted chart corruption blocks with the original offline replay evidence',async()=>{
  const dir=await altered('Corrupt a referenced SVG after generation',async(recording,dir)=>{
    let target;
    await revise(recording,dir,0,async(prior,store,row,runDir)=>{
      const chart=await store.put({format:'svg',content:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="4" height="8"/></svg>'});
      target=join(runDir,chart.contentPath);return {...prior,attachmentIds:[chart.artifactId]};
    });
    await writeFile(target,'corrupt chart bytes');
  });
  const result=await evaluate(await lock(dir,defaultPolicy()));assert.equal(result.decision,'block');assert.equal(result.categories.artifactRegressions,1);
});

test('valid changed content requests semantic review without becoming a runtime fault',async()=>{
  const dir=await altered('Valid synthetic content alternative',async(recording,dir)=>{
    await revise(recording,dir,0,async(prior,store,row,runDir)=>{
      const body=await readFile(join(runDir,'report.md'),'utf8'),content='Additional synthetic observation.\n\n'+body;
      const artifact=await store.put({format:'markdown',content});
      await writeFile(join(runDir,'report.md'),content);
      row.receipt={...row.receipt,artifactId:artifact.artifactId,sha256:artifact.sha256,bytes:artifact.bytes};
      return {...prior,reportId:artifact.artifactId};
    });
  });
  const result=await evaluate(await lock(dir,defaultPolicy()));assert.equal(result.decision,'review');
  assert.equal(result.categories.contentDifferences,1);assert.equal(result.categories.runtimeFailures,0);assert.equal(result.blocked,0);
});

test('changed policy cannot retroactively waive candidate defects',async()=>{
  const policy={...defaultPolicy(),contentChanges:'record'};
  const result=await evaluate(await lock(capture,policy));assert.equal(result.decision,'block');assert.equal(result.categories.inputContamination,4);
});

test('fixed lock ID binds input, command and shipped build; mutation and extra files block release',async()=>{
  const lockCopy=next('tampered-lock');await cp(baseline.directory,lockCopy,{recursive:true});
  await writeFile(join(lockCopy,'build/src/cli.mjs'),'changed build');
  await writeFile(join(lockCopy,'undeclared.json'),'{}');
  const v=await verifyLock(lockCopy,baseline.lockId);assert.ok(v.violations.some(x=>x.code==='FILE_CHANGED'));assert.ok(v.violations.some(x=>x.code==='UNLOCKED_FILE'));
  const result=await evaluate({...baseline,directory:lockCopy});assert.equal(result.decision,'block');assert.equal(result.categories.inputContamination,4);
  const commandCopy=next('wrong-command');await cp(capture,commandCopy,{recursive:true});
  const execution=await readJson(join(commandCopy,'execution.json'));execution.command=['node','invented-success.mjs'];await writeJson(join(commandCopy,'execution.json'),execution);
  await assert.rejects(lock(commandCopy,defaultPolicy()),/COMMAND_BINDING_MISMATCH/);
  await assert.rejects(verifyLock(baseline.directory,'quality-lock:'+'0'.repeat(64)),/LOCK_ID_MISMATCH/);
});

test('the source/build binding rejects a changed executable instead of trusting its declared commit',async()=>{
  const buildCopy=next('build-copy');await cp(build,buildCopy,{recursive:true});await writeFile(join(buildCopy,'src/cli.mjs'),'console.log("fake")');
  await assert.rejects(captureEvaluation({sourceDir:source,buildDir:buildCopy,outputDir:next('bad-capture')}),/BUILD_SOURCE_MISMATCH/);
});

test('PostgreSQL migration assets are pinned to the native build and reject missing, changed or extra files',async()=>{
  const migration='scripts/deploy/postgres-runtime.sql';
  const fixed=await fingerprintBuild({sourceDir:source,buildDir:build});
  assert.ok(fixed.files.some(f=>f.path===migration));
  assert.equal(fixed.files.find(f=>f.path===migration).sha256,sha(await readFile(join(source,migration))));
  for(const [kind,mutate,code] of [
    ['missing',dir=>unlink(join(dir,migration)),/BUILD_SOURCE_SET_MISMATCH/],
    ['changed',dir=>writeFile(join(dir,migration),'-- substituted migration\n'),/BUILD_SOURCE_MISMATCH/],
    ['extra',dir=>writeFile(join(dir,'scripts/deploy/unreviewed.sql'),'-- unreviewed\n'),/INVALID_BUILD_LAYOUT/],
  ]){
    const copy=next('migration-'+kind);await cp(build,copy,{recursive:true});await mutate(copy);
    await assert.rejects(fingerprintBuild({sourceDir:source,buildDir:copy}),code);
  }
});

test('PostgreSQL migration mutation in a fixed lock blocks all cases before artifact scoring',async()=>{
  const changed=next('locked-migration');await cp(baseline.directory,changed,{recursive:true});
  await writeFile(join(changed,'build/scripts/deploy/postgres-runtime.sql'),'-- altered locked migration\n');
  const verification=await verifyLock(changed,baseline.lockId);
  assert.ok(verification.violations.some(v=>v.code==='FILE_CHANGED'&&v.path==='build/scripts/deploy/postgres-runtime.sql'));
  const result=await evaluate({...baseline,directory:changed});
  assert.equal(result.decision,'block');assert.equal(result.denominator,4);
  assert.equal(result.blocked,4);assert.equal(result.categories.inputContamination,4);
});
test('an expected evidence gap cannot waive an unrelated chart regression',async()=>{
  const policy=defaultPolicy();policy.expectedDegradations=[{caseId:'T2',inputSha256:cases[1].inputSha256,kind:'missing-evidence',
    reason:'Only the missing second source is expected in this drill.',approvalRef:'synthetic-frozen-policy'}];
  const withCharts=await altered('Baseline with two verified chart assets',async(recording,dir)=>{
    await revise(recording,dir,1,async(prior,store)=>{
      const ids=[];for(const width of [4,8])ids.push((await store.put({format:'svg',content:`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="${width}" height="8"/></svg>`})).artifactId);
      return {...prior,attachmentIds:ids};
    });
  });
  const decreased=await altered('Missing evidence plus unintended chart loss',async(recording,dir)=>{
    await revise(recording,dir,1,prior=>({...prior,sources:prior.sources.slice(0,1),attachmentIds:prior.attachmentIds.slice(0,1)}));
  },withCharts);
  const result=await evaluate(await lock(decreased,policy),await lock(withCharts,policy));
  assert.equal(result.decision,'block');assert.equal(result.categories.artifactRegressions,1);assert.equal(result.categories.expectedDegradations,0);
});
test('an expected evidence gap still requires review for an independently changed valid body',async()=>{
  const policy=defaultPolicy();policy.expectedDegradations=[{caseId:'T2',inputSha256:cases[1].inputSha256,kind:'missing-evidence',
    reason:'Only one unavailable original source is a declared degradation.',approvalRef:'synthetic-frozen-policy'}];
  const changed=await altered('Expected source gap with different model content',async(recording,dir)=>{
    await revise(recording,dir,1,async(prior,store,row,runDir)=>{
      const content='Changed synthetic body requiring human review.\n\n'+await readFile(join(runDir,'report.md'),'utf8');
      const artifact=await store.put({format:'markdown',content});await writeFile(join(runDir,'report.md'),content);
      row.receipt={...row.receipt,artifactId:artifact.artifactId,sha256:artifact.sha256,bytes:artifact.bytes};
      return {...prior,reportId:artifact.artifactId,sources:prior.sources.slice(0,1)};
    });
  });
  const result=await evaluate(await lock(changed,policy),await lock(capture,policy));
  assert.equal(result.decision,'review');assert.equal(result.categories.expectedDegradations,1);assert.equal(result.categories.contentDifferences,1);
  assert.equal(result.categories.runtimeFailures,0);assert.equal(result.blocked,0);
});
test('a model-authored source heading cannot hide later body changes from semantic review',async()=>{
  const withHeading=await altered('Model body contains its own source heading',async(recording,dir)=>{
    await revise(recording,dir,0,async(prior,store,row,runDir)=>{
      const content='Model introduction\n\n## Acquired sources\n\nOriginal body observation.\n\n'+await readFile(join(runDir,'report.md'),'utf8');
      const artifact=await store.put({format:'markdown',content});await writeFile(join(runDir,'report.md'),content);
      row.receipt={...row.receipt,artifactId:artifact.artifactId,sha256:artifact.sha256,bytes:artifact.bytes};return {...prior,reportId:artifact.artifactId};
    });
  });
  const changed=await altered('Change content after the first repeated source heading',async(recording,dir)=>{
    await revise(recording,dir,0,async(prior,store,row,runDir)=>{
      const content=(await readFile(join(runDir,'report.md'),'utf8')).replace('Original body observation.','Different body observation.');
      const artifact=await store.put({format:'markdown',content});await writeFile(join(runDir,'report.md'),content);
      row.receipt={...row.receipt,artifactId:artifact.artifactId,sha256:artifact.sha256,bytes:artifact.bytes};return {...prior,reportId:artifact.artifactId};
    });
  },withHeading);
  const result=await evaluate(await lock(changed,defaultPolicy()),await lock(withHeading,defaultPolicy()));
  assert.equal(result.decision,'review');assert.equal(result.categories.contentDifferences,1);assert.equal(result.blocked,0);
});
