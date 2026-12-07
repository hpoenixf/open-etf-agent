import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import pg from 'pg';
import { openPostgresRows } from '../src/postgres-rows.mjs';

const dsn = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const fault = process.env.OPEN_ETF_TEST_POSTGRES_FAULTS === '1';
// Explicit opt-in to the disposable CI database. No external model or mail.
test(
  'measure unrelated HTTP responsiveness during a real PostgreSQL wait',
  {
    skip: !dsn || !fault ? 'requires PostgreSQL qualification fixture' : false,
    timeout: 10000
  },
  async (t) => {
    const store = await openPostgresRows(
      { connectionString: dsn, workspace: randomUUID(), namespace: 'heartbeat' },
      { kind: 'session', profileVersion: 2 }
    );
    t.after(() => store.close());
    const control = new pg.Client({ connectionString: dsn });
    await control.connect();
    t.after(() => control.end());
    const server = createServer(async (req, res) => {
      if (req.url === '/fast') {
        res.end('fast');
        return;
      }
      const client = side;
      try {
        client.postMessage('query-start');
        if (req.url === '/storage')
          store.consistentRead(() => store.row('SELECT 1 AS ok FROM pg_sleep($1)', 0.3));
        else await control.query('SELECT 1 AS ok FROM pg_sleep($1)', [0.3]);
        res.end('slow');
      } catch {
        res.statusCode = 500;
        res.end('failed');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    let side;
    async function measure(path) {
      side = new Worker(
        `
      const {parentPort,workerData}=require('node:worker_threads');
      const {get}=require('node:http');
      const {performance}=require('node:perf_hooks');
      function request(path) {
        return new Promise((resolve,reject)=>{
          get(workerData.origin+path,{agent:false},r=>{
            r.resume();r.once('end',()=>resolve(r.statusCode));
          }).once('error',reject);
        });
      }
      const started=new Promise(resolve=>parentPort.once('message',resolve));
      (async()=>{
        const slow=request(workerData.path);
        await started;
        await new Promise(resolve=>setTimeout(resolve,30));
        const start=performance.now();
        const fast=await request('/fast');
        const fastMs=Math.round(performance.now()-start);
        parentPort.postMessage({slow:await slow,fast,fastMs});
      })().catch(error=>{throw error;});
    `,
        { eval: true, execArgv: [], workerData: { origin, path } }
      );
      try {
        const [result] = await once(side, 'message');
        assert.equal(result.slow, 200);
        assert.equal(result.fast, 200);
        assert.ok(Number.isSafeInteger(result.fastMs) && result.fastMs >= 0);
        return result.fastMs;
      } finally {
        await side.terminate();
      }
    }
    const asyncControlMs = await measure('/async-control');
    const runtimeStorageMs = await measure('/storage');
    // Non-gating characterization on the old implementation. Tighten when the
    // owning hosted call site actually uses the async transaction contract.
    t.diagnostic(
      'open_etf_event_loop ' +
        JSON.stringify({
          postgresDelayMs: 300,
          unrelatedRequestAfterMs: 30,
          asyncControlMs,
          runtimeStorageMs
        })
    );
  }
);
