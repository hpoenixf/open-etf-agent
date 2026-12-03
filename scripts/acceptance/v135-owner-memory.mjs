import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {Client} from 'pg';

// This qualification creates and owns a local disposable cluster. It does not
// accept a production URL, create cloud services or alter an existing database.
const pgBin=process.env.OWNER_MEMORY_PG_BIN;
if(!pgBin)throw Error('Set OWNER_MEMORY_PG_BIN to a trusted PostgreSQL bin directory with pgvector installed');
const execute=promisify(execFile),root=await mkdtemp(join(tmpdir(),'owner-memory-qualification-'));
const data=join(root,'data'),repo=fileURLToPath(new URL('../../',import.meta.url));
const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
const database='owner_memory_qualification_'+randomBytes(6).toString('hex');
let running=false,stage='initialize';
try{
 await execute(join(pgBin,'initdb'),['-D',data,'--auth=trust','--username=owner_memory_bootstrap','--no-locale','--encoding=UTF8'],{maxBuffer:1024*1024});
 stage='start';
 await execute(join(pgBin,'pg_ctl'),['-D',data,'-l',join(root,'server.log'),'-w','-t','15','-o',`-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`,'start'],{maxBuffer:1024*1024});running=true;
 stage='provision';
 const admin=new Client({connectionString:`postgresql://owner_memory_bootstrap@127.0.0.1:${port}/postgres`});await admin.connect();
 try{await admin.query('CREATE DATABASE '+database);}finally{await admin.end();}
 stage='verify';
 const child=spawn(process.execPath,['--test','--test-concurrency=1','test/owner-memory-contract.test.mjs','test/owner-memory-runtime.test.mjs','test/owner-memory-postgres.test.mjs'],{cwd:repo,stdio:'inherit',env:{...process.env,OPEN_ETF_OWNER_MEMORY_TEST_ISOLATED:'1',OPEN_ETF_OWNER_MEMORY_TEST_URL:`postgresql://owner_memory_bootstrap@127.0.0.1:${port}/${database}`}});
 const status=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});
 if(status!==0)throw Error('qualification failed');
 console.log('Owner memory qualification completed against an independently owned PostgreSQL/pgvector cluster.');
}catch{process.stderr.write('OWNER_MEMORY_QUALIFICATION_FAILED at '+stage+'\n');process.exitCode=1;}
finally{
 if(running)await execute(join(pgBin,'pg_ctl'),['-D',data,'-w','-t','10','-m','fast','stop']).catch(()=>{});
 await rm(root,{recursive:true,force:true});
}
