import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

test('optional OpenBao launcher never starts research or logs stdout on denied retrieval', async (t) => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/openbao-launcher-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = 'fixture-partial-key-never-print';
  await writeFile(resolve(dir, 'bao'), '#!/bin/sh\nprintf %s ' + secret + '\nexit 3\n', {
    mode: 0o700
  });
  const run = spawnSync(
    process.execPath,
    ['src/openbao-byok-cli.mjs', 'sandbox-kv', 'sandbox/fake', 'run', 'ask'],
    {
      env: { PATH: dir + ':/bin', BAO_ADDR: 'https://vault.example.invalid' },
      encoding: 'utf8',
      timeout: 5000
    }
  );
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /research not started/);
  assert.ok(!run.stderr.includes(secret));
});
