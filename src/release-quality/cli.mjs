import {resolve} from 'node:path';
import {captureEvaluation,lockEvaluation,defaultPolicy,verifyLock,cases,cohortSha256} from './lock.mjs';
import {evaluateRelease} from './gate.mjs';
import {json} from './files.mjs';

const help=`Release quality: fixed artifacts → recorded CLI → locked evidence → layered decision
  node src/release-quality/cli.mjs policy
  node src/release-quality/cli.mjs capture --source CHECKOUT --build CHECKOUT/dist --out NEW_CAPTURE_DIR
  node src/release-quality/cli.mjs lock --source CHECKOUT --build CHECKOUT/dist --capture CAPTURE_DIR --policy POLICY_JSON --out NEW_LOCK_DIR
  node src/release-quality/cli.mjs verify --lock LOCK_DIR --id quality-lock:SHA
  node src/release-quality/cli.mjs evaluate --baseline BASE_LOCK --baseline-id quality-lock:SHA --candidate CANDIDATE_LOCK --candidate-id quality-lock:SHA --out NEW_REPORT_DIR

Build each candidate with its existing 'node scripts/build.mjs' on its committed source first.
Capture runs the fixed public synthetic CLI. Lock/evaluate make no model calls.
Use one policy, fixed before either side. Preserve the returned lock IDs externally.
Exit codes: 0 pass/success; 1 release blocked; 3 content review; 2 invalid command or lock operation.
No command merges, releases, tags, deploys or sends mail.
`;
const commands={capture:['source','build','out'],lock:['source','build','capture','policy','out'],verify:['lock','id'],
  evaluate:['baseline','baseline-id','candidate','candidate-id','out']};
try{
  const [command,...args]=process.argv.slice(2);
  if(!command||command==='help'||command==='--help')process.stdout.write(help);
  else if(command==='policy'&&!args.length)process.stdout.write(JSON.stringify({policy:defaultPolicy(),cohort:{cohortSha256,cases}},null,2)+'\n');
  else{
    if(!commands[command]||args.length%2)throw new Error('QUALITY_INVALID_COMMAND');
    const options={};for(let i=0;i<args.length;i+=2){const key=args[i].replace(/^--/,'');
      if(!args[i].startsWith('--')||!commands[command].includes(key)||Object.hasOwn(options,key)||!args[i+1])throw new Error('QUALITY_INVALID_ARGUMENT');options[key]=args[i+1];}
    if(commands[command].some(k=>!options[k]))throw new Error('QUALITY_INVALID_ARGUMENT');
    let result;
    if(command==='capture')result=await captureEvaluation({sourceDir:resolve(options.source),buildDir:resolve(options.build),outputDir:resolve(options.out)});
    if(command==='lock')result=await lockEvaluation({sourceDir:resolve(options.source),buildDir:resolve(options.build),captureDir:resolve(options.capture),policy:await json(resolve(options.policy),128*1024),outputDir:resolve(options.out)});
    if(command==='verify'){result=await verifyLock(resolve(options.lock),options.id);if(result.violations.length)process.exitCode=1;}
    if(command==='evaluate'){
      result=await evaluateRelease({baselineDir:resolve(options.baseline),baselineId:options['baseline-id'],candidateDir:resolve(options.candidate),candidateId:options['candidate-id'],outputDir:resolve(options.out)});
      if(result.decision==='block')process.exitCode=1;if(result.decision==='review')process.exitCode=3;
    }
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }
}catch(error){const code=/^[A-Z][A-Z0-9_]+$/.test(error.message)?error.message:'QUALITY_OPERATION_FAILED';process.stderr.write(JSON.stringify({status:'failed',code})+'\n');process.exitCode=2;}
