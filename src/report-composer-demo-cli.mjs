import {resolve} from 'node:path';
import {startReportComposerDemo} from '../fixtures/report-composer-demo.mjs';

let demo;
try{
 const args=process.argv.slice(2),options=new Map();
 if(args.length%2)throw Error('INVALID_OPTIONS');
 for(let i=0;i<args.length;i+=2){const [key,value]=args.slice(i,i+2);if(!['--project','--port'].includes(key)||options.has(key)||!value||value.startsWith('--'))throw Error('INVALID_OPTIONS');options.set(key,value);}
 if(!options.has('--project')||(options.has('--port')&&!/^\d+$/.test(options.get('--port'))))throw Error('INVALID_OPTIONS');
 demo=await startReportComposerDemo({projectDir:resolve(options.get('--project')),port:Number(options.get('--port')??0)});
 process.stdout.write(JSON.stringify({origin:demo.origin,conversationId:demo.conversationId,messageId:demo.message.id,synthetic:true,providerCalls:0,syntheticModelSteps:demo.syntheticModelSteps})+'\n');
 await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);});
}catch(error){process.stderr.write('REPORT_COMPOSER_DEMO_FAILED: '+(error.message??'unknown')+'\n');process.exitCode=1;}
finally{await demo?.close();}
