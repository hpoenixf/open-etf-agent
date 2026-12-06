import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const entry = new URL('../scripts/owner-portfolio-preview.mjs', import.meta.url);
const statement = {
  schemaVersion: 'fund-valuation-statement@1',
  currency: 'CNY',
  asOf: '2026-11-29',
  declaredTotalCents: 10000,
  holdings: [
    { fundCode: '000010', bucket: 'synthetic-growth', navDate: '2026-11-27', valueCents: 10000 }
  ]
};
const composition = [
  { fundCode: '000010', asOf: '2026-10-30', exposures: [{ assetId: 'DEMO:A', weightBps: 6000 }] }
];
const run = (...args) =>
  spawnSync(process.execPath, [fileURLToPath(entry), ...args], { encoding: 'utf8' });
test(
  'default CLI is unchanged and dated look-through remains local and aggregated',
  { skip: process.platform === 'win32' },
  async () => {
    const root = await mkdtemp(fileURLToPath(new URL('../portfolio-fixture-', import.meta.url)));
    try {
      const s = join(root, 'statement.json'),
        c = join(root, 'composition.json'),
        sym = join(root, 'link.json');
      await writeFile(s, JSON.stringify(statement), { mode: 0o600 });
      await writeFile(c, JSON.stringify(composition), { mode: 0o600 });
      const old = run(s);
      assert.equal(old.status, 0);
      assert.deepEqual(JSON.parse(old.stdout).buckets, [
        { id: 'synthetic-growth', actualBps: 10000 }
      ]);
      const next = run(s, '--composition', c);
      assert.equal(next.status, 0);
      assert.equal(next.stderr, '');
      const read = JSON.parse(next.stdout);
      assert.equal(read.holdingsAsOf, '2026-11-29');
      assert.equal(read.compositionDates.latest, '2026-10-30');
      assert.deepEqual(read.coverage, {
        mappedBps: 6000,
        unmappedFundBps: 0,
        undisclosedWithinMappedFundsBps: 4000
      });
      assert.doesNotMatch(next.stdout, /000010|valueCents|fundCode/);
      for (const args of [
        [s, '--composition', 'relative.json'],
        [s, '--composition', c, 'extra'],
        [s, '--composition']
      ])
        assert.equal(run(...args).status, 2);
      await symlink(c, sym);
      const bad = run(s, '--composition', sym);
      assert.equal(bad.status, 1);
      assert.deepEqual(JSON.parse(bad.stdout), { status: 'unavailable' });
      await chmod(c, 0o644);
      const publicFile = run(s, '--composition', c);
      assert.equal(publicFile.status, 1);
      assert.deepEqual(JSON.parse(publicFile.stdout), { status: 'unavailable' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);
