import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const source = process.cwd();
const root = realpathSync(process.argv[2]);
assert.notEqual(root, source);
assert.equal(existsSync(join(root, 'src')), false, 'archive must be runnable without a checkout');
assert.equal(existsSync(join(root, 'node_modules/typescript')), false, 'no dev dependency');
const checkout = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).scripts;
const packaged = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
for (const alias of ['agent', 'demo', 'serve', 'research', 'wealth:cashfloor', 'workspace', 'gui'])
  assert.ok(Object.hasOwn(packaged, alias), alias);
for (const sourceOnly of ['eval', 'build', 'test', 'docs:check', 'lint'])
  assert.equal(Object.hasOwn(packaged, sourceOnly), false, sourceOnly);
for (const [alias, command] of Object.entries(packaged)) {
  const target = /^node (dist\/src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:mjs|mts))$/i.exec(
    command
  )?.[1];
  assert.ok(target, alias + ' must run a dist entry point');
  const executable = realpathSync(join(root, target));
  assert.equal(relative(root, executable), target);
  assert.ok(statSync(executable).isFile(), alias);
  assert.equal(
    checkout[alias],
    command.replace('dist/', ''),
    alias + ' preserves the checkout command'
  );
}

const home = mkdtempSync(join(root, '.archive-cli-'));
try {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    LANG: 'C',
    NODE_OPTIONS: '--no-experimental-sqlite'
  };
  const run = (alias, ...args) =>
    execFileSync('npm', ['run', '--silent', alias, '--', ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 20_000
    });
  assert.match(run('research', '--help'), /run ask --project DIR/);
  assert.ok(statSync(join(root, 'dist/fixtures/research-cli-live-public-model.json')).isFile());
  const cashfloor = JSON.parse(
    run(
      'wealth:cashfloor',
      '--json',
      '--input',
      'dist/fixtures/wealth-life/cashfloor-opening-funding.v1.json'
    )
  );
  assert.equal(cashfloor.monthlyAdditional, '1500.00');
  assert.equal(cashfloor.months.length, 12);
  const demo = JSON.parse(
    run('demo', '--case', 'document-compare', '--output', join(home, 'runs'))
  );
  assert.equal(demo.mode, 'fixture');
  assert.equal(demo.cases.length, 4);
  assert.ok(demo.cases.every((item) => item.status === 'completed'));
  console.log(
    JSON.stringify({
      archiveAliases: Object.keys(packaged).length,
      researchHelp: true,
      cashfloorMonths: cashfloor.months.length,
      demo: demo.cases.length
    })
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
