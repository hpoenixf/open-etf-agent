import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';

// Diagnostic baseline for the old production adapter, not a DB integration
// test or a permanent CI gate. Only the worker's driver is substituted.
const workerSource=`
import {parentPort,workerData} from 'node:worker_threads';
const {port,signal}=workerData, status=new Int32Array(signal);
port.on('message',({id,sql,close})=>{
  setTimeout(()=>{
    port.postMessage({id,rows:[{ok:1}]});
    Atomics.add(status,0,1);
    Atomics.notify(status,0);
  },!close&&sql==='SELECT 1'?300:0);
});
parentPort.postMessage({ready:true,tables:[]});
`;
const source=await readFile(resolve(process.argv[2]??'src/postgres-rows.mjs'),'utf8');
assert.match(source,/Atomics\.wait\(status, 0, before, 10000\)/,
  'Measure this baseline only against the synchronous PostgreSQL adapter');
const dir=await mkdtemp(join(process.cwd(),'.open-etf-lag-'));
try{
  const copy=join(dir,'postgres-rows.mjs');
  await writeFile(copy,source);
  await writeFile(join(dir,'postgres-client-worker.mjs'),workerSource);
  const {verifyPostgresRuntime}=await import(pathToFileURL(copy).href);
  async function measure(operation){
    let previous=performance.now(),maxGap=0;
    const ticker=setInterval(()=>{
      const now=performance.now();
      maxGap=Math.max(maxGap,now-previous);
      previous=now;
    },10);
    try{
      await delay(25);
      const start=performance.now();
      await operation();
      const operationMs=performance.now()-start;
      await delay(25);
      return {operationMs:Math.round(operationMs),maxHeartbeatGapMs:Math.round(maxGap)};
    }finally{clearInterval(ticker);}
  }
  const samples=[];
  for(let i=0;i<3;i++){
    const asyncControl=await measure(()=>delay(300));
    const synchronousAdapter=await measure(()=>verifyPostgresRuntime('postgres://fixture.invalid/synthetic'));
    samples.push({asyncControl,synchronousAdapter});
  }
  console.log(JSON.stringify({workerDelayMs:300,intervalMs:10,samples},null,2));
}finally{await rm(dir,{recursive:true,force:true});}
