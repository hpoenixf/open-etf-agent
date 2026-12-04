import {readFile} from 'node:fs/promises';import {resolve} from 'node:path';import {pathToFileURL} from 'node:url';
import {identifyOffexchangeFund,compareOffexchangeFunds} from './offexchange-fund-dd.mjs';
export async function runFundDdCli(args){
 const [action,catalogFlag,file,...rest]=args;if(!['identify','compare'].includes(action)||catalogFlag!=='--catalog'||!file)throw Object.assign(new Error('FUND_DD_CLI_ARGS'),{code:'FUND_DD_CLI_ARGS'});
 const catalog=JSON.parse(await readFile(file,'utf8'));
 if(action==='identify'&&rest.length===2&&rest[0]==='--code')return identifyOffexchangeFund(catalog,{code:rest[1]});
 if(action==='compare'&&rest.length===2&&rest[0]==='--scenario')return compareOffexchangeFunds(catalog,JSON.parse(await readFile(rest[1],'utf8')));
 throw Object.assign(new Error('FUND_DD_CLI_ARGS'),{code:'FUND_DD_CLI_ARGS'});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{process.stdout.write(JSON.stringify(await runFundDdCli(process.argv.slice(2)),null,2)+'\n');}catch(e){process.stderr.write(JSON.stringify({status:'failed',code:e.code??'FUND_DD_FAILED'})+'\n');process.exitCode=1;}}
