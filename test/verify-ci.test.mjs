import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  discoverRuntimeTests,
  selectRuntimeShard,
  splitRuntimeTests
} from '../scripts/ci/runtime-suite.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const paths = (...names) => names.map((name) => `test/${name}.test.mjs`);

test('weighted runtime shards are deterministic, balanced and exhaustive, including new tests', () => {
  const files = paths('new', 'e', 'd', 'c', 'b', 'a');
  const weights = Object.fromEntries(
    paths('a', 'b', 'c', 'd', 'e', 'old').map((path, i) => [path, [10, 9, 7, 6, 3, 1][i]])
  );
  const split = splitRuntimeTests(files, weights, 3);
  assert.deepEqual(split, [paths('a', 'e'), paths('b', 'd'), paths('c', 'new')]);
  assert.deepEqual(splitRuntimeTests([...files].reverse(), weights, 3), split);
  assert.deepEqual(split.flat().sort(), [...files].sort());
  assert.deepEqual(selectRuntimeShard(files, weights, 2, 3), split[1]);
});

test('invalid test paths, historical values and empty shard selections fail closed', () => {
  const files = paths('a', 'b');
  for (const count of [0, 1.5, 3, NaN])
    assert.throws(() => splitRuntimeTests(files, {}, count), /Shard count/);
  for (const index of [0, 1.5, 3, NaN])
    assert.throws(() => selectRuntimeShard(files, {}, index, 2), /shard index/);
  assert.throws(() => splitRuntimeTests([...files, files[0]], {}, 2), /unique paths/);
  assert.throws(
    () => splitRuntimeTests([...files, 'test/sub/hidden.test.mjs'], {}, 2),
    /unique paths/
  );
  assert.throws(
    () => splitRuntimeTests(files, { [files[0]]: 0 }, 2),
    /Invalid runtime test weight/
  );
  assert.throws(() => splitRuntimeTests(files, null, 2), /weight map/);
});

test('Verify plans precisely the old npm test glob and requires all shard jobs', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts.test, 'node --test --test-concurrency=1 test/*.test.mjs');
  const expected = globSync('test/*.test.mjs', { cwd: root })
    .map((path) => path.replaceAll('\\', '/'))
    .sort();
  assert.deepEqual(discoverRuntimeTests(), expected);
  const workflow = readFileSync(
    new URL('../.github/workflows/verify.yml', import.meta.url),
    'utf8'
  );
  const values = workflow
    .match(/index:\s*\[([\d, ]+)\]/u)[1]
    .split(',')
    .map(Number);
  const invocation = workflow.match(/node scripts\/ci\/runtime-suite\.mjs "\$SHARD_INDEX" (\d+)/u);
  const count = Number(invocation[1]);
  assert.deepEqual(
    values,
    Array.from({ length: count }, (_, i) => i + 1)
  );
  assert.match(workflow, /fail-fast: false/u);
  assert.match(workflow, /needs: runtime_shard/u);
  assert.match(workflow, /if: \$\{\{ always\(\) \}\}/u);
  assert.match(workflow, /test "\$SHARDS_RESULT" = success/u);
  const weights = JSON.parse(
    readFileSync(new URL('../scripts/ci/runtime-suite-weights.json', import.meta.url), 'utf8')
  );
  const shards = splitRuntimeTests(expected, weights, count);
  assert.equal(shards.filter((shard) => shard.length === 0).length, 0);
  assert.deepEqual(shards.flat().sort(), expected);
});
