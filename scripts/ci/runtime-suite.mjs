import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const suitePath = /^test\/(?!\.)[^/]+\.test\.mjs$/u;
const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function discoverRuntimeTests(repository = root) {
  return readdirSync(join(repository, 'test'))
    .map((name) => `test/${name}`)
    .filter((path) => suitePath.test(path))
    .sort(comparePath);
}

export function splitRuntimeTests(files, millisecondWeights, shardCount) {
  if (!Number.isSafeInteger(shardCount) || shardCount < 1 || shardCount > files.length) {
    throw new Error('Shard count must be between one and the number of runtime test files');
  }
  if (new Set(files).size !== files.length || files.some((path) => !suitePath.test(path))) {
    throw new Error('Expected unique paths from the top-level npm test glob');
  }
  if (!millisecondWeights || Array.isArray(millisecondWeights) || typeof millisecondWeights !== 'object') {
    throw new Error('Expected a runtime test weight map');
  }
  for (const [path, milliseconds] of Object.entries(millisecondWeights)) {
    if (!suitePath.test(path) || !Number.isSafeInteger(milliseconds) || milliseconds < 1) {
      throw new Error(`Invalid runtime test weight: ${path}`);
    }
  }
  const historical = Object.values(millisecondWeights).sort((a, b) => a - b);
  const fallback = historical.length ? historical[Math.floor(historical.length / 2)] : 1;
  const ranked = files.map((path) => ({
    path,
    weight: Object.hasOwn(millisecondWeights, path) ? millisecondWeights[path] : fallback,
  }));
  ranked.sort((a, b) => b.weight - a.weight || comparePath(a.path, b.path));
  const shards = Array.from({ length: shardCount }, () => ({ files: [], weight: 0 }));
  for (const { path, weight } of ranked) {
    const lightest = shards.reduce((best, shard) => (shard.weight < best.weight ? shard : best));
    lightest.files.push(path);
    lightest.weight += weight;
  }
  return shards.map(({ files }) => files.sort(comparePath));
}

function parseIndex(input) {
  return /^(?:[1-9][0-9]*)$/u.test(input ?? '') ? Number(input) : NaN;
}

export function selectRuntimeShard(files, weights, index, count) {
  const shards = splitRuntimeTests(files, weights, count);
  if (!Number.isSafeInteger(index) || index < 1 || index > shards.length) {
    throw new Error('Expected a one-based shard index within the runtime matrix');
  }
  return shards[index - 1];
}

function main([shardIndex, shardCount, ...extra]) {
  if (extra.length) throw new Error('Usage: node scripts/ci/runtime-suite.mjs INDEX SHARD_COUNT');
  const files = discoverRuntimeTests();
  const weights = JSON.parse(readFileSync(new URL('./runtime-suite-weights.json', import.meta.url), 'utf8'));
  const suite = selectRuntimeShard(files, weights, parseIndex(shardIndex), parseIndex(shardCount));
  console.log(`Runtime shard ${shardIndex}/${shardCount}: ${suite.length} of ${files.length} files`);
  // Test files remain serial within each fresh checkout (some rebuild the same dist directory).
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...suite], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) console.error(`Runtime test child terminated by ${result.signal}`);
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
