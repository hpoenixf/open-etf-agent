import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve('scripts/check-planning-boundary.mjs');
const run = (...args) =>
  spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: {} });

async function graph(t, entries) {
  const dir = resolve('test-output');
  await mkdir(dir, { recursive: true });
  const root = await mkdtemp(join(dir, 'planning-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, source] of Object.entries(entries)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  return run('--root', root);
}

test('the present repository allows independent Agent CLI and foundational runtime dependencies', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Planning boundary: OK/);
});

test('planning may consume foundational contracts without creating a reverse dependency', async (t) => {
  const result = await graph(t, {
    'src/core/decimal.mts': 'export const scale = 100;',
    'src/finance/planning/retire.mts': "import { scale } from '../../core/decimal.mts';",
    'src/agent/cli.mjs': "// import '../finance/planning/ignore.mts';\nexport {};",
    'src/runtime/compat.mts': "import type { X } from '../../unrelated.mts';"
  });
  assert.equal(result.status, 0, result.stderr);
});

test('a forwarded export cannot smuggle a retirement package into the runtime', async (t) => {
  const result = await graph(t, {
    'src/composition/runtime.mts': "export { age } from '../public-helper/port.mts';",
    'src/public-helper/port.mts': "export { age } from '../finance/planning/retirement.mts';",
    'src/finance/planning/retirement.mts': 'export const age = 60;'
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stderr,
    /PLANNING_DEPENDENCY_DIRECTION: src\/composition\/runtime.mts -> src\/public-helper\/port.mts -> src\/finance\/planning\/retirement.mts/
  );
});

test('literal dynamic and type dependencies are diagnosed, even before the destination exists', async (t) => {
  for (const statement of [
    "await import('../life-planning/career.mts')",
    "type Goal = import('../life-planning/career.mts').Goal",
    "const goal = require('../life-planning/career.mts')"
  ]) {
    const result = await graph(t, { 'src/agent/cli.mjs': statement });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /src\/agent\/cli.mjs -> src\/life-planning\/career.mts/);
  }
});

test('an empty foundation root cannot report a passing check', async (t) => {
  const result = await graph(t, { 'src/life-planning/career.mts': 'export {};' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /No foundational source files/);
});
