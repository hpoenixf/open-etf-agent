import {readFile} from 'node:fs/promises';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
import {compareSourceClaims,saveSourceDispute,readSourceDispute} from './source-disputes.mjs';
export async function runSourceDisputesCli(args){
 const [command,a,b,c,d]=args;
 if(command==='compare'&&a==='--input'&&b&&c==='--store'&&d&&args.length===5){
  const {left,right}=JSON.parse(await readFile(b,'utf8'));const result=await compareSourceClaims({left,right});
  const saved=await saveSourceDispute({directory:d,result});return {saved,...result};
 }
 if(command==='inspect'&&a==='--store'&&b&&c==='--sha'&&d&&args.length===5)return readSourceDispute({directory:b,comparisonSha256:d});
 throw Object.assign(new Error('DISPUTE_CLI_ARGS'),{code:'DISPUTE_CLI_ARGS'});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{process.stdout.write(JSON.stringify(await runSourceDisputesCli(process.argv.slice(2)),null,2)+'\n');}catch(e){process.stderr.write(JSON.stringify({status:'failed',code:e.code??'DISPUTE_FAILED'})+'\n');process.exitCode=1;}}
