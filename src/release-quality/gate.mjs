import {join,resolve} from 'node:path';
import {replayEvaluation,compareEvaluationReplays} from '../eval-replay.mjs';
import {bytes,canonical,fail,freshDirectory,json,put,sha} from './files.mjs';
import {cases,cohortSha256,validatePolicy,verifyLock} from './lock.mjs';

function expectedDegradation(row,expectation) {
  if(!row||!expectation||row.failure.runtime!=='none'||row.body.status!=='verified'||row.toolResults.status!=='verified')return false;
  if(expectation.kind==='missing-evidence')return row.outcome==='missing-evidence'&&row.failure.replay==='evidence'&&
    ['missing','unavailable'].includes(row.citations.status)&&['verified','not-requested'].includes(row.charts.status);
  return expectation.kind==='optional-chart-omitted'&&row.failure.replay==='none'&&row.charts.status==='not-requested'&&row.citations.status==='verified';
}
const clean=row=>row?.failure.runtime==='none'&&row?.failure.replay==='none'&&row.outcome==='success';

async function inspect(directory,id) {
  let verified;
  try{verified=await verifyLock(directory,id);}catch(error){return {lockId:id,integrity:[{code:error.message}],replay:null};}
  const {manifest,violations}=verified;
  const integrity=[...violations,...(Array.isArray(manifest.inputIssues)?manifest.inputIssues:[{code:'INVALID_INPUT_ISSUES'}])];
  if(manifest.cohortSha256!==cohortSha256||manifest.denominator!==cases.length)integrity.push({code:'COHORT_CHANGED'});
  let policy,execution,recording,replay=null;
  try{
    policy=validatePolicy(await json(join(directory,'inputs/policy.json'),128*1024));
    execution=await json(join(directory,'inputs/execution.json'),64*1024);
    recording=await json(join(directory,'inputs/fixture-run.json'),8*1024*1024);
    if(sha(policy)!==manifest.policySha256||sha(execution)!==manifest.executionSha256||
      sha(canonical(recording)+'\n')!==manifest.normalizedRecordingSha256)integrity.push({code:'BOUND_INPUT_CHANGED'});
    const recordedCohort=await json(join(directory,'inputs/cohort.json'),128*1024);
    if(canonical(recordedCohort)!==canonical({cohortSha256,denominator:cases.length,cases}))integrity.push({code:'CASE_INPUT_CHANGED'});
    if(!integrity.length)replay=await replayEvaluation(join(directory,'inputs/fixture-run.json'),join(directory,'artifacts'));
  }catch(error){integrity.push({code:error.message==='INVALID_REPLAY_INPUT'?'REPLAY_INPUT_REJECTED':'BOUND_INPUT_INVALID'});}
  const semantic={};
  if(replay)for(const row of replay.cases){
    const recorded=recording.cases.find(r=>r.caseId===row.caseId);
    if(row.body.status!=='verified'||!recorded?.runId)continue;
    try{
      const body=new TextDecoder('utf-8',{fatal:true}).decode(await bytes(join(directory,'artifacts',recorded.runId,'report.md'),1024*1024));
      // The replay validator binds the last generated source appendix. A model
      // may use the same heading earlier in its body; that content still counts.
      const sourceAppendix=body.lastIndexOf('\n\n## Acquired sources\n\n');
      const content=(sourceAppendix<0?body:body.slice(0,sourceAppendix)).replace(/\r\n/g,'\n');
      semantic[row.caseId]={sha256:sha(content),bytes:Buffer.byteLength(content)};
    }catch{integrity.push({code:'VERIFIED_BODY_UNREADABLE',caseId:row.caseId});}
  }
  return {lockId:id,manifest,integrity,policy,execution,replay,semantic};
}

function caseDecision(definition,baseline,candidate,comparison,pairIssues) {
  const before=baseline.replay?.cases.find(r=>r.caseId===definition.caseId),after=candidate.replay?.cases.find(r=>r.caseId===definition.caseId);
  const expectation=candidate.policy?.expectedDegradations.find(e=>e.caseId===definition.caseId);
  const beforeExpected=expectedDegradation(before,expectation),afterExpected=expectedDegradation(after,expectation);
  const beforeBody=baseline.semantic?.[definition.caseId],afterBody=candidate.semantic?.[definition.caseId];
  const contentChanged=Boolean(beforeBody&&afterBody&&beforeBody.sha256!==afterBody.sha256);
  const waivedDimensions=new Set(afterExpected?(expectation.kind==='missing-evidence'?['citations']:['charts']):[]);
  const unwaivedRegressions=Object.entries(comparison?.dimensions??{}).filter(([name,value])=>value.change==='regression'&&!waivedDimensions.has(name)).map(([name])=>name);
  const inputs=[...pairIssues,...baseline.integrity.map(x=>({side:'baseline',...x})),...candidate.integrity.map(x=>({side:'candidate',...x}))];
  let category='passed',decision='pass',reasons=[];
  if(inputs.length){category='input-contamination';decision='block';reasons=inputs;}
  else if(!before||before.outcome==='not-run'){category='baseline-missing';decision='block';reasons=[{code:'BASELINE_CASE_NOT_EXECUTED'}];}
  else if(!after||after.outcome==='not-run'){category='not-run';decision='block';reasons=[{code:'CANDIDATE_CASE_NOT_EXECUTED'}];}
  else if(after.failure.runtime!=='none'){category='runtime-failure';decision='block';reasons=[{code:'RUNTIME_FAILURE',kind:after.failure.runtime}];}
  else if(!clean(before)&&!beforeExpected){category='baseline-unqualified';decision='block';reasons=[{code:'BASELINE_CASE_UNQUALIFIED',failure:before.failure}];}
  else if(afterExpected&&unwaivedRegressions.length){category='artifact-regression';decision='block';reasons=[{code:'UNWAIVED_DIMENSION_REGRESSION',dimensions:unwaivedRegressions}];}
  else if(afterExpected&&!clean(after)||afterExpected&&comparison?.change==='regression'){
    category='expected-degradation';reasons=[{code:expectation.kind,reason:expectation.reason,approvalRef:expectation.approvalRef}];
    if(contentChanged){decision=candidate.policy.contentChanges==='review'?'review':'pass';
      reasons.push({code:'CONTENT_CHANGED',semanticQuality:'unreviewed',policy:candidate.policy.contentChanges});}
  }else if(!clean(after)||comparison?.change==='regression'){
    category='artifact-regression';decision='block';reasons=[{code:'REPLAY_OR_ARTIFACT_REGRESSION',failure:after.failure}];
  }else if(contentChanged){category='content-difference';decision=candidate.policy.contentChanges==='review'?'review':'pass';
    reasons=[{code:'CONTENT_CHANGED',semanticQuality:'unreviewed',policy:candidate.policy.contentChanges}];}
  return {schemaVersion:'release-quality-case@1',caseId:definition.caseId,inputSha256:definition.inputSha256,decision,category,reasons,
    layers:{inputIntegrity:inputs.length?'failed':'passed',runtime:after?after.failure.runtime:'not-run',
      replay:after?after.failure.replay:'not-run',expectedDegradation:afterExpected,content:contentChanged?'changed':'unchanged-or-unavailable'},
    baseline:{lockId:baseline.lockId,outcome:before?.outcome??'unavailable',observation:before??null,content:beforeBody??null},
    candidate:{lockId:candidate.lockId,outcome:after?.outcome??'unavailable',observation:after??null,content:afterBody??null},
    comparison:comparison??null,evidence:{input:'inputs/cohort.json#'+definition.caseId,
      baselineRecording:'baseline:inputs/fixture-run.json#'+definition.caseId,candidateRecording:'candidate:inputs/fixture-run.json#'+definition.caseId,
      baselineBuildSha256:baseline.manifest?.buildSha256??null,candidateBuildSha256:candidate.manifest?.buildSha256??null,
      baselineCommand:baseline.execution?.command??null,candidateCommand:candidate.execution?.command??null}};
}

export async function evaluateRelease({baselineDir,baselineId,candidateDir,candidateId,outputDir}) {
  baselineDir=resolve(baselineDir);candidateDir=resolve(candidateDir);outputDir=resolve(outputDir);
  if([baselineDir,candidateDir].some(root=>outputDir===root||outputDir.startsWith(root+'/')))fail('QUALITY_OUTPUT_INSIDE_LOCK');
  const baseline=await inspect(baselineDir,baselineId),candidate=await inspect(candidateDir,candidateId),pairIssues=[];
  if(baseline.manifest&&candidate.manifest&&baseline.manifest.policySha256!==candidate.manifest.policySha256)pairIssues.push({code:'POLICY_CHANGED_BETWEEN_SIDES'});
  const directory=await freshDirectory(outputDir);
  let comparison=null;
  if(baseline.replay&&candidate.replay){
    await put(directory,'replay-baseline.json',canonical(baseline.replay)+'\n');
    await put(directory,'replay-candidate.json',canonical(candidate.replay)+'\n');
    comparison=await compareEvaluationReplays(join(directory,'replay-baseline.json'),join(directory,'replay-candidate.json'));
    await put(directory,'comparison.json',canonical(comparison)+'\n');
  }
  const results=cases.map(definition=>caseDecision(definition,baseline,candidate,
    comparison?.cases.find(r=>r.caseId===definition.caseId),pairIssues));
  for(const row of results)await put(directory,'cases/'+row.caseId+'.json',canonical(row)+'\n');
  const decision=results.some(r=>r.decision==='block')?'block':results.some(r=>r.decision==='review')?'review':'pass';
  const count=name=>results.filter(r=>r.category===name).length;
  const receipt={schemaVersion:'release-quality-decision@1',decision,denominator:cases.length,
    executed:results.filter(r=>!['not-run','unavailable'].includes(r.candidate.outcome)).length,
    passed:results.filter(r=>r.decision==='pass').length,blocked:results.filter(r=>r.decision==='block').length,
    review:results.filter(r=>r.decision==='review').length,
    categories:{runtimeFailures:count('runtime-failure'),expectedDegradations:count('expected-degradation'),contentDifferences:results.filter(r=>r.layers.content==='changed').length,
      inputContamination:count('input-contamination'),artifactRegressions:count('artifact-regression'),notRun:count('not-run')},
    baseline:{lockId:baselineId,sourceCommit:baseline.manifest?.sourceCommit??null,sourceTree:baseline.manifest?.sourceTree??null,buildSha256:baseline.manifest?.buildSha256??null},
    candidate:{lockId:candidateId,sourceCommit:candidate.manifest?.sourceCommit??null,sourceTree:candidate.manifest?.sourceTree??null,buildSha256:candidate.manifest?.buildSha256??null},
    cohortSha256,policySha256:candidate.manifest?.policySha256??null,modelCalls:0,semanticQuality:'unreviewed',automaticRelease:false,
    scope:'locked public fixture cohort; runtime/artifact regression decision only',
    cases:results.map(r=>({caseId:r.caseId,decision:r.decision,category:r.category,evidence:'cases/'+r.caseId+'.json',sha256:sha(canonical(r)+'\n')}))};
  const receiptId='quality-decision:'+sha(receipt);
  await put(directory,'decision.json',canonical({receiptId,...receipt})+'\n');
  const lines=['# Release quality decision','',`**${decision.toUpperCase()}** — ${receipt.passed}/${receipt.denominator} passed, ${receipt.blocked} blocked, ${receipt.review} require content review.`,
    '',`Decision: \`${receiptId}\``, '',`Baseline: \`${baselineId}\``, `Candidate: \`${candidateId}\``,
    `Baseline build: \`${receipt.baseline.buildSha256??'unavailable'}\``, `Candidate build: \`${receipt.candidate.buildSha256??'unavailable'}\``,
    '', '| Case | Decision | Classification | Evidence |','| --- | --- | --- | --- |',
    ...results.map(r=>`| ${r.caseId} | ${r.decision} | ${r.category} | [case evidence](cases/${r.caseId}.json) |`),
    '', 'The fixed denominator includes failed and missing cases. Expected degradations use the same predeclared policy on both sides. Runtime faults cannot be waived as expected degradation.',
    '', 'Content quality remains unreviewed. This report neither merges code nor tags, releases or deploys a build. Input, artifact, source/build digests and the recorded test commands are linked in each case evidence.',
    '', '## Exact captured commands', '', '```json',canonical({baseline:baseline.execution?.command??null,candidate:candidate.execution?.command??null}),'```',''];
  await put(directory,'report.md',lines.join('\n'));
  return {receiptId,...receipt};
}
