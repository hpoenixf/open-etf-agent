import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {normalizeResearchPlan,inspectResearchWorkgraph,summarizeResearchWorkgraph} from './research-workgraph.mjs';
export async function runResearchWorkgraphCli(args){
 if(!['validate','inspect','summarize'].includes(args[0])||args[1]!=='--plan'||!args[2]||args.length!==(args[0]==='validate'?3:5)||args.length===5&&(args[3]!=='--checkpoint'||!args[4]))throw Object.assign(new Error('WORKGRAPH_CLI_ARGS'),{code:'WORKGRAPH_CLI_ARGS'});
 const plan=JSON.parse(await readFile(args[2],'utf8'));
 if(args[0]==='validate'){const norm=normalizeResearchPlan(plan);return {planSha256:norm.planSha256,units:norm.units.length,rootRunId:norm.rootRunId};}
 const state=JSON.parse(await readFile(args[4],'utf8'));return args[0]==='inspect'?inspectResearchWorkgraph(plan,state):summarizeResearchWorkgraph(plan,state);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{process.stdout.write(JSON.stringify(await runResearchWorkgraphCli(process.argv.slice(2)),null,2)+'\n');}
 catch(e){process.stderr.write(JSON.stringify({status:'failed',code:e.code??'WORKGRAPH_FAILED'})+'\n');process.exitCode=1;}
}
