// Acceptance instrumentation: abort if an offline report command tries network,
// a subprocess or a worker. This is an audit guard, not a general OS sandbox.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import {syncBuiltinESMExports} from 'node:module';

const denied=()=>{throw Object.assign(new Error('OFFLINE_TEST_FORBIDS_NETWORK_OR_PARSER_PROCESS'),{code:'FINANCIAL_OFFLINE_GUARD'});};
globalThis.fetch=denied;
for(const module of [http,https])for(const name of ['request','get'])module[name]=denied;
for(const module of [net,tls])for(const name of ['connect','createConnection'])if(name in module)module[name]=denied;
net.Socket.prototype.connect=denied;
for(const module of [dns,dns.promises])for(const name of Object.keys(module))
  if(name==='lookup'||name==='lookupService'||name==='reverse'||name.startsWith('resolve'))module[name]=denied;
for(const name of ['spawn','spawnSync','fork','exec','execSync','execFile','execFileSync'])childProcess[name]=denied;
workerThreads.Worker=denied;
syncBuiltinESMExports();
