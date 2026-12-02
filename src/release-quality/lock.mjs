import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve,dirname} from 'node:path';
import {mkdir} from 'node:fs/promises';
import definitions from '../../fixtures/cases.json' with {type:'json'};
import documents from '../../fixtures/documents.json' with {type:'json'};
import {bytes,canonical,copyVerifiedFiles,fail,freshDirectory,gitBlob,hash,json,listFiles,put,safeDirectory,sha,validPath} from './files.mjs';

const exec=promisify(execFile);
const capturedCommand=['node','${BUILD}/src/cli.mjs','--case','document-compare','--output','${CAPTURE}/artifacts'];
// Native builds copy these reviewed support assets as well as src/fixtures.
// A path absent from the fixed historical commit remains optional; a tracked
// path must be present and byte-identical in the shipped build. Do not accept
// an arbitrary scripts directory: newly shipped assets need explicit review.
const shippedSupportAssets=[
  'scripts/local-embedding-worker.py','scripts/owner-portfolio-preview.mjs',
  'scripts/deploy/postgres-runtime.sql','scripts/deploy/postgres-research-delivery.sql',
];
export const cohortSha256=sha(JSON.stringify({definitions,documents}));
export const cases=definitions.cases.map(c=>({caseId:c.id,question:c.question,inputSha256:sha({caseId:c.id,question:c.question,documentsSha256:sha(documents)})}));
const sameKeys=(x,names)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===[...names].sort().join(',');
export function defaultPolicy(){return {schemaVersion:'release-quality-policy@1',cohortSha256,expectedDegradations:[],contentChanges:'review'};}
export function validatePolicy(policy) {
  if(!sameKeys(policy,['schemaVersion','cohortSha256','expectedDegradations','contentChanges'])||policy.schemaVersion!=='release-quality-policy@1'||
    policy.cohortSha256!==cohortSha256||!['review','record'].includes(policy.contentChanges)||!Array.isArray(policy.expectedDegradations)||policy.expectedDegradations.length>cases.length)
    fail('QUALITY_INVALID_POLICY');
  const seen=new Set();for(const row of policy.expectedDegradations){
    if(!sameKeys(row,['caseId','inputSha256','kind','reason','approvalRef'])||!cases.some(c=>c.caseId===row.caseId&&c.inputSha256===row.inputSha256)||
      seen.has(row.caseId)||!['missing-evidence','optional-chart-omitted'].includes(row.kind)||typeof row.reason!=='string'||row.reason.trim().length<8||row.reason.length>1000||
      typeof row.approvalRef!=='string'||row.approvalRef.trim().length<3||row.approvalRef.length>200)fail('QUALITY_INVALID_DEGRADATION');
    seen.add(row.caseId);
  }
  return policy;
}

async function git(source,args) {
  try{return (await exec('git',['-C',source,...args],{maxBuffer:32*1024*1024,encoding:'buffer'})).stdout;}
  catch{fail('QUALITY_GIT_SOURCE_UNAVAILABLE');}
}
export async function fingerprintBuild({sourceDir,buildDir}) {
  sourceDir=await safeDirectory(sourceDir);buildDir=await safeDirectory(buildDir);
  const sourceCommit=(await git(sourceDir,['rev-parse','HEAD'])).toString().trim();
  const sourceTree=(await git(sourceDir,['rev-parse','HEAD^{tree}'])).toString().trim();
  const files=await listFiles(buildDir);
  if(!files.length||!files.some(f=>f.path==='src/cli.mjs')||files.some(f=>!f.path.startsWith('src/')&&!f.path.startsWith('fixtures/')&&!shippedSupportAssets.includes(f.path)))
    fail('QUALITY_INVALID_BUILD_LAYOUT');
  const tracked=(await git(sourceDir,['ls-tree','-r',sourceCommit,'--','src','fixtures',...shippedSupportAssets]))
    .toString().trim().split('\n').filter(Boolean).map(line=>{const [metadata,path]=line.split('\t'),[mode,type,id]=metadata.split(' ');return {mode,type,id,path};});
  if(tracked.some(f=>f.type!=='blob'||!['100644','100755'].includes(f.mode))||canonical(files.map(f=>f.path).sort())!==canonical(tracked.map(f=>f.path).sort()))fail('QUALITY_BUILD_SOURCE_SET_MISMATCH');
  // Native ESM build copies bytes; every shipped file must match the fixed commit.
  const objects=new Map(tracked.map(f=>[f.path,f.id]));
  for(const file of files)if(gitBlob(await bytes(join(buildDir,file.path)))!==objects.get(file.path))fail('QUALITY_BUILD_SOURCE_MISMATCH');
  const lockfile=await git(sourceDir,['show',sourceCommit+':package-lock.json']);
  return {sourceCommit,sourceTree,buildSha256:sha(files),dependencyLockSha256:sha(lockfile),files};
}

export async function captureEvaluation({sourceDir,buildDir,outputDir}) {
  const build=await fingerprintBuild({sourceDir,buildDir});
  const directory=await freshDirectory(outputDir),artifactRoot=join(directory,'artifacts');await mkdir(artifactRoot,{mode:0o700});
  let output,exitCode=0;
  const argv=[join(resolve(buildDir),'src/cli.mjs'),'--case','document-compare','--output',artifactRoot];
  try{output=await exec(process.execPath,argv,{cwd:resolve(sourceDir),timeout:120000,maxBuffer:8*1024*1024});}
  catch(error){if(error.code!==1||!error.stdout)fail('QUALITY_CAPTURE_PROCESS_FAILED');output=error;exitCode=1;}
  const current=await listFiles(buildDir);if(sha(current)!==build.buildSha256)fail('QUALITY_BUILD_CHANGED_DURING_CAPTURE');
  const recording=JSON.parse(output.stdout);
  if(recording.mode!=='fixture'||recording.denominator!==definitions.denominator||!Array.isArray(recording.cases))fail('QUALITY_CAPTURE_INVALID');
  await put(directory,'fixture-run.json',output.stdout);
  const execution={schemaVersion:'release-quality-execution@1',origin:'executed-public-fixture-cli',
    command:capturedCommand,
    nodeVersion:process.version,exitCode,stdoutSha256:sha(output.stdout),stderrSha256:sha(output.stderr??''),
    recordingSha256:sha(output.stdout),buildSha256:build.buildSha256,sourceCommit:build.sourceCommit,sourceTree:build.sourceTree,
    modelCalls:0,faultInjection:null};
  await put(directory,'execution.json',canonical(execution)+'\n');
  return {status:'captured',directory,sourceCommit:build.sourceCommit,sourceTree:build.sourceTree,buildSha256:build.buildSha256,
    recordingSha256:execution.recordingSha256,command:execution.command,exitCode,denominator:definitions.denominator};
}

function inspectRecording(recording,buildFiles,execution) {
  const issues=[];
  if(recording?.mode!=='fixture'||recording.denominator!==definitions.denominator||!Array.isArray(recording.cases))fail('QUALITY_INVALID_RECORDING');
  if(recording.cases.length>definitions.denominator)issues.push({code:'EXCESS_SAMPLE_ROWS'});
  const seen=new Set(),runs=new Set();
  for(const row of recording.cases){
    const expected=cases.find(c=>c.caseId===row?.caseId);
    if(!expected){issues.push({code:'UNKNOWN_SAMPLE',caseId:String(row?.caseId??'')});continue;}
    if(seen.has(row.caseId))issues.push({code:'DUPLICATE_SAMPLE',caseId:row.caseId});seen.add(row.caseId);
    if(row.question!==undefined&&row.question!==expected.question)issues.push({code:'QUESTION_CHANGED',caseId:row.caseId});
    if(row.expected!==undefined&&canonical(row.expected)!==canonical(definitions.cases.find(c=>c.id===row.caseId).expected))issues.push({code:'REFERENCE_DATA_CHANGED',caseId:row.caseId});
    if(row.mode!==undefined&&row.mode!=='fixture')issues.push({code:'UNSUPPORTED_DATA_SCOPE',caseId:row.caseId});
    if(row.runId&&runs.has(row.runId))issues.push({code:'REUSED_RUN_ID',caseId:row.caseId});if(row.runId)runs.add(row.runId);
    if(row.referenceAnswerInPrompt===true||row.trainingOverlap===true)issues.push({code:'DECLARED_SAMPLE_CONTAMINATION',caseId:row.caseId});
  }
  for(const [path,expected] of [['fixtures/cases.json',sha(JSON.stringify(definitions))],['fixtures/documents.json',sha(JSON.stringify(documents))]]){
    const raw=buildFiles.find(f=>f.path===path);
    if(!raw)issues.push({code:'MISSING_DATASET_FILE',path});
  }
  if(execution.modelCalls!==0)issues.push({code:'UNSUPPORTED_LIVE_SCOPE'});
  return issues;
}

export async function lockEvaluation({sourceDir,buildDir,captureDir,policy,outputDir}) {
  validatePolicy(policy);captureDir=await safeDirectory(captureDir);
  const build=await fingerprintBuild({sourceDir,buildDir});
  const recordingBytes=await bytes(join(captureDir,'fixture-run.json'),8*1024*1024),recording=JSON.parse(recordingBytes);
  const execution=await json(join(captureDir,'execution.json'),64*1024);
  if(execution.schemaVersion!=='release-quality-execution@1'||!['executed-public-fixture-cli','synthetic-fault-injection','imported-historical-fixture'].includes(execution.origin)||
    execution.recordingSha256!==sha(recordingBytes)||execution.buildSha256!==build.buildSha256||execution.sourceCommit!==build.sourceCommit||execution.sourceTree!==build.sourceTree||
    !Array.isArray(execution.command)||execution.command.length<1||execution.command.some(x=>typeof x!=='string'||x.length>2048)||
    ![0,1].includes(execution.exitCode)||!hash(execution.stdoutSha256)||!hash(execution.stderrSha256))fail('QUALITY_EXECUTION_BINDING_MISMATCH');
  if(execution.origin==='executed-public-fixture-cli'&&canonical(execution.command)!==canonical(capturedCommand))fail('QUALITY_COMMAND_BINDING_MISMATCH');
  if(execution.origin==='synthetic-fault-injection'&&(!execution.faultInjection||typeof execution.faultInjection.reason!=='string'||
    !hash(execution.faultInjection.originalRecordingSha256)))fail('QUALITY_INJECTION_PROVENANCE_REQUIRED');
  const issues=inspectRecording(recording,build.files,execution);
  const actualDefinitions=await json(join(buildDir,'fixtures/cases.json')),actualDocuments=await json(join(buildDir,'fixtures/documents.json'));
  if(sha(JSON.stringify({definitions:actualDefinitions,documents:actualDocuments}))!==cohortSha256)issues.push({code:'BUILD_DATASET_CHANGED'});
  const normalized=structuredClone(recording);
  // Relocation is explicit: only validated Run IDs select directories under the
  // supplied artifact root. Original receipt bytes and source hashes are retained.
  for(const row of normalized.cases)if(typeof row.runId==='string'&&/^run-[A-Za-z0-9]{1,124}$/.test(row.runId))row.directory=row.runId;
  const directory=await freshDirectory(outputDir);
  await put(directory,'inputs/fixture-run.json',canonical(normalized)+'\n');
  await put(directory,'inputs/execution.json',canonical(execution)+'\n');
  await put(directory,'inputs/policy.json',canonical(policy)+'\n');
  await put(directory,'inputs/cohort.json',canonical({cohortSha256,denominator:definitions.denominator,cases})+'\n');
  await copyVerifiedFiles(buildDir,directory,build.files,'build/');
  const artifacts=await listFiles(join(captureDir,'artifacts'));
  await copyVerifiedFiles(join(captureDir,'artifacts'),directory,artifacts,'artifacts/');
  const files=await listFiles(directory);
  const manifest={schemaVersion:'release-quality-lock@1',sourceCommit:build.sourceCommit,sourceTree:build.sourceTree,
    buildSha256:build.buildSha256,dependencyLockSha256:build.dependencyLockSha256,cohortSha256,policySha256:sha(policy),
    rawRecordingSha256:sha(recordingBytes),normalizedRecordingSha256:sha(canonical(normalized)+'\n'),
    executionSha256:sha(execution),denominator:definitions.denominator,inputIssues:issues,files};
  const lockId='quality-lock:'+sha(manifest);
  await put(directory,'manifest.json',canonical({lockId,...manifest})+'\n');
  return {status:'locked',lockId,directory,sourceCommit:build.sourceCommit,sourceTree:build.sourceTree,buildSha256:build.buildSha256,
    denominator:definitions.denominator,inputIssues:issues,files:files.length};
}

export async function verifyLock(directory,expectedId) {
  directory=await safeDirectory(directory);
  if(typeof expectedId!=='string'||!/^quality-lock:[a-f0-9]{64}$/.test(expectedId))fail('QUALITY_LOCK_ID_REQUIRED');
  const original=await json(join(directory,'manifest.json'),4*1024*1024),{lockId,...manifest}=original;
  if(manifest.schemaVersion!=='release-quality-lock@1'||lockId!==expectedId||lockId!=='quality-lock:'+sha(manifest)||
    !Array.isArray(manifest.files)||manifest.files.some(f=>!validPath(f.path)||!hash(f.sha256)||!Number.isSafeInteger(f.bytes)||f.bytes<0)||
    new Set(manifest.files.map(f=>f.path)).size!==manifest.files.length)fail('QUALITY_LOCK_ID_MISMATCH');
  const actual=(await listFiles(directory)).filter(f=>f.path!=='manifest.json');
  const violations=[];
  const known=new Map(manifest.files.map(f=>[f.path,f]));
  for(const row of actual){const want=known.get(row.path);if(!want)violations.push({code:'UNLOCKED_FILE',path:row.path});
    else if(want.sha256!==row.sha256||want.bytes!==row.bytes)violations.push({code:'FILE_CHANGED',path:row.path});known.delete(row.path);}
  for(const row of known.values())violations.push({code:'LOCKED_FILE_MISSING',path:row.path});
  return {lockId,manifest,violations};
}
