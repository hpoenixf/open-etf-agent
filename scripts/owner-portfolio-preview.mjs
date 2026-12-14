import {isAbsolute} from 'node:path';
import {createOwnerPortfolioTool,readPrivatePortfolioJson} from '../src/portfolio-ledger/statement.mts';
import {projectPortfolioLookThrough} from '../src/portfolio-ledger/portfolio-look-through.mjs';

const [statement,flag,composition,...rest]=process.argv.slice(2);
const lookThrough=flag==='--composition'&&typeof composition==='string'&&isAbsolute(composition)&&!rest.length;
if(typeof statement!=='string'||!isAbsolute(statement)||(!lookThrough&&flag!==undefined)){
 process.stderr.write('Usage: node scripts/owner-portfolio-preview.mjs /absolute/private-snapshot.json [--composition /absolute/composition.json]\n');
 process.exitCode=2;
}else{
 // Only the local operator that owns the private files may supply their paths.
 let result;
 if(lookThrough){
  try{
   result=projectPortfolioLookThrough(await readPrivatePortfolioJson(statement),await readPrivatePortfolioJson(composition));
  }catch{result={status:'unavailable'};}
 }else{
  const local=Object.freeze({});
  result=await createOwnerPortfolioTool({authorize:ctx=>ctx===local?'owner':null,snapshotFile:statement})(local);
 }
 if(result.status==='unavailable')process.exitCode=1;
 process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
