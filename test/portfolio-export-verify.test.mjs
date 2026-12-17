import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const exporter = fileURLToPath(new URL('../src/portfolio-scenario-cli.mjs', import.meta.url));
const verifier = fileURLToPath(
  new URL('../src/portfolio-ledger/verify-export-cli.mjs', import.meta.url)
);
const run = (file, ...args) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' });
const filenames = ['report.json', 'report.csv', 'report.html', 'manifest.json'];

test('verify a copied synthetic export and identify individual failures', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'portfolio-receipt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, 'original');
  const copy = join(root, 'copied bundle');
  const made = run(exporter, '--example', '--out', original);
  assert.equal(made.status, 0, made.stderr);
  await cp(original, copy, { recursive: true });
  const input = (name) => join(copy, name);
  const verify = () => run(verifier, copy);
  function expectFailure(pattern) {
    const result = verify();
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    assert.match(output, pattern);
    assert.ok(!output.includes(root), output);
    return result;
  }

  const ok = verify();
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, 'report.json: OK\nreport.csv: OK\nreport.html: OK\n');
  await Promise.all(
    filenames.map(async (name) =>
      assert.deepEqual(await readFile(input(name)), await readFile(join(original, name)))
    )
  );

  const csv = await readFile(input('report.csv'));
  csv[0] ^= 1;
  await writeFile(input('report.csv'), csv);
  assert.match(expectFailure(/^report.csv: SHA-256 mismatch$/m).stdout, /^report.json: OK$/m);
  await writeFile(input('report.csv'), csv.subarray(1));
  expectFailure(/^report.csv: byte count mismatch$/m);
  await rm(input('report.html'));
  expectFailure(/^report.html: missing$/m);

  const manifest = JSON.parse(await readFile(input('manifest.json'), 'utf8'));
  manifest.files[1] = manifest.files[0];
  await writeFile(input('manifest.json'), JSON.stringify(manifest));
  const invalid = expectFailure(/^manifest.json: .*invalid export manifest$/m);
  assert.equal(invalid.stdout, '');
  await writeFile(input('manifest.json'), '{');
  expectFailure(/^manifest.json: .*invalid export manifest$/m);
});
