import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openResearchContinuity} from './research-continuity.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
export async function runResearchContinuityCli(args){
 const [action,...rest]=args;if(!['register','propose','confirm','revoke','invalidate','inspect','brief'].includes(action))fail('CONTINUITY_COMMAND');
 const flags={};for(let i=0;i<rest.length;i+=2){if(!/^--[a-z-]+$/.test(rest[i])||!rest[i+1]||rest[i+1].startsWith('--')||Object.hasOwn(flags,rest[i].slice(2)))fail('CONTINUITY_ARGS');flags[rest[i].slice(2)]=rest[i+1];}
 const allowed={register:['project','id','title'],propose:['project','file'],confirm:['project','id'],revoke:['project','id','reason'],invalidate:['project','source','sha256'],inspect:['project'],brief:['project','kind','date','since','limit']}[action];
 if(!flags.project||Object.keys(flags).some(k=>!allowed.includes(k)))fail('CONTINUITY_ARGS');
 const tracker=await openResearchContinuity({projectDir:flags.project,readOnly:['inspect','brief'].includes(action)});
 switch(action){
  case 'register':if(!flags.id||!flags.title)fail('CONTINUITY_ARGS');return tracker.register({id:flags.id,title:flags.title});
  case 'propose':if(!flags.file)fail('CONTINUITY_ARGS');return tracker.propose(JSON.parse(await readFile(flags.file,'utf8')));
  case 'confirm':if(!flags.id)fail('CONTINUITY_ARGS');return tracker.confirm(flags.id);
  case 'revoke':if(!flags.id||!flags.reason)fail('CONTINUITY_ARGS');return tracker.revoke(flags.id,flags.reason);
  case 'invalidate':if(!flags.source||!flags.sha256)fail('CONTINUITY_ARGS');return tracker.invalidateSource({sourceRef:flags.source,sha256:flags.sha256});
  case 'inspect':return tracker.inspect();
  case 'brief':if(!flags.kind||!flags.date)fail('CONTINUITY_ARGS');return tracker.brief({kind:flags.kind,on:flags.date,...(flags.since?{since:flags.since}:{}),...(flags.limit?{maxItems:Number(flags.limit)}:{})});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const result=await runResearchContinuityCli(process.argv.slice(2));process.stdout.write(JSON.stringify(result,null,2)+'\n');}
 catch(e){process.stderr.write(JSON.stringify({status:'failed',code:/^[A-Z0-9_]+$/.test(e.code)?e.code:'CONTINUITY_FAILED'})+'\n');process.exitCode=1;}
}
