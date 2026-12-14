import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { prepareOwnerLangfuse } from '../src/gui-langfuse.mjs';

const localEnv = {
  ETF_LANGFUSE_ENABLED: '1',
  ETF_LANGFUSE_PROFILE: 'jaeger',
  ETF_JAEGER_OTLP_PORT: '4318',
  ETF_JAEGER_RECEIPT_STORE: 'postgres',
  ETF_LANGFUSE_TRACE_SALT: 'trace-synthetic-identifier-salt-only-do-not-use'
};

test('Jaeger opt-in fails closed for invalid ports, store selection and cloud credential conflicts', () => {
  for (const value of [
    undefined,
    '',
    4318,
    'localhost:4318',
    'http://127.0.0.1:4318',
    '4318/v1/traces',
    '4318\n',
    '04318',
    '808',
    '1023',
    '65536',
    '43e2'
  ])
    assert.equal(prepareOwnerLangfuse({ ...localEnv, ETF_JAEGER_OTLP_PORT: value }), null);
  for (const override of [
    { ETF_LANGFUSE_ENABLED: '0' },
    { ETF_LANGFUSE_PROFILE: 'cloud' },
    { ETF_LANGFUSE_PROFILE: 'unknown' },
    { ETF_LANGFUSE_PUBLIC_KEY: 'pk-lf-synthetic' },
    { ETF_LANGFUSE_SECRET_KEY: 'sk-lf-synthetic' },
    { ETF_LANGFUSE_REGION: 'us' },
    { ETF_LANGFUSE_TRACE_SALT: '' },
    { ETF_JAEGER_RECEIPT_STORE: undefined },
    { ETF_JAEGER_RECEIPT_STORE: '' },
    { ETF_JAEGER_RECEIPT_STORE: 'sqlite' }
  ])
    assert.equal(prepareOwnerLangfuse({ ...localEnv, ...override }), null);
  assert.ok(prepareOwnerLangfuse({ ...localEnv, ETF_JAEGER_OTLP_PORT: '1024' }));
  assert.ok(prepareOwnerLangfuse({ ...localEnv, ETF_JAEGER_OTLP_PORT: '65535' }));
});

test('explicit Jaeger configuration cannot open or create an obsolete receipt database', async (t) => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/jaeger-no-database-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.now();
  let packets = 0;
  const sink = createServer((req, res) => {
    packets++;
    req.resume();
    res.writeHead(200).end('{}');
  });
  sink.listen(0, '127.0.0.1');
  await once(sink, 'listening');
  t.after(() => new Promise((ok) => sink.close(ok)));
  const exporter = prepareOwnerLangfuse(
    { ...localEnv, ETF_JAEGER_OTLP_PORT: String(sink.address().port) },
    { now: () => now, send: async () => assert.fail('cloud must not be used') }
  );
  assert.ok(exporter);
  const exportRun = async () => {
    exporter
      .start()
      .finish(dir, {
        runId: 'fixture-not-authorized',
        status: 'completed',
        admittedAt: now,
        delivery: 'report',
        modelUsed: 0,
        toolUsed: 0,
        modelLimit: 1,
        toolLimit: 1
      });
    await exporter.drain();
  };
  await exportRun();
  assert.deepEqual(await readdir(dir), []);
  const legacy = join(dir, 'jaeger-export');
  await mkdir(legacy);
  const receipt = join(legacy, 'receipts.sqlite');
  await writeFile(receipt, 'old synthetic receipt, do not reopen');
  await assert.rejects(exporter.sweep(dir), { code: 'JAEGER_RECEIPT_LEGACY_HELD' });
  await exportRun();
  assert.equal(await readFile(receipt, 'utf8'), 'old synthetic receipt, do not reopen');
  assert.deepEqual(await readdir(legacy), ['receipts.sqlite']);
  assert.equal(packets, 0);
});
