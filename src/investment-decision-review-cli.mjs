import {readFile} from 'node:fs/promises';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';import {createHash} from 'node:crypto';
import {openInvestmentDecisionReview} from './investment-decision-review.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
export async function runInvestmentDecisionCli(args){
 const [command,...rest]=args,flags={};if(rest.length%2)throw Error('DECISION_CLI_ARGS');
 for(let i=0;i<rest.length;i+=2){if(!/^--[a-z-]+$/.test(rest[i])||!rest[i+1]||Object.hasOwn(flags,rest[i].slice(2)))throw Error('DECISION_CLI_ARGS');flags[rest[i].slice(2)]=rest[i+1];}
 if(!flags.store)throw Error('DECISION_CLI_ARGS');
 const readOnly=['inspect','inspect-review'].includes(command);
 const ledger=await openInvestmentDecisionReview({directory:flags.store,readOnly,
  verifySavedResearch:async r=>flags['saved-report']?sha(await readFile(flags['saved-report']))===r.outputSha256:false,
  verifyReviewEvidence:async ({historical,assumptions,reviewEvidence})=>flags['evidence-approval']==='verified-by-original-reader'&&reviewEvidence.length>0&&assumptions.length===historical.assumptions.length});
 if(command==='confirm'&&flags.file&&flags['saved-report']&&flags.approve==='yes')return ledger.confirm(JSON.parse(await readFile(flags.file,'utf8')),{approved:true});
 if(command==='inspect'&&flags.id)return ledger.inspect(flags.id);
 if(command==='review'&&flags.file&&flags['evidence-approval']==='verified-by-original-reader')return ledger.review(JSON.parse(await readFile(flags.file,'utf8')));
 if(command==='inspect-review'&&flags.id&&flags.event)return ledger.inspectReview({decisionId:flags.id,eventId:flags.event});
 throw Error('DECISION_CLI_ARGS');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{process.stdout.write(JSON.stringify(await runInvestmentDecisionCli(process.argv.slice(2)),null,2)+'\n');}catch(e){process.stderr.write(JSON.stringify({status:'failed',code:e.code??'DECISION_CLI_FAILED'})+'\n');process.exitCode=1;}}
