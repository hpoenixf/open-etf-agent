import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { ESLint } from 'eslint';

test('native .mts lint parses real type syntax and catches control-flow defects', async () => {
  const lint = new ESLint();
  const opts = { filePath: 'src/runtime/lint-probe.mts' };
  const [valid] = await lint.lintText(
    'export function ident<T>(value: T): T { return value; }',
    opts
  );
  assert.equal(valid.errorCount, 0);
  const [broken] = await lint.lintText(
    'const n: number = 1; debugger; if (true) { n == 1; }',
    opts
  );
  assert.equal(broken.fatalErrorCount, 0);
  assert.deepEqual(broken.messages.map((message) => message.ruleId).sort(), [
    'eqeqeq',
    'no-constant-condition',
    'no-debugger'
  ]);
});

test('native TypeScript implementations live in owner directories, not at the source root', async () => {
  const entries = await readdir(new URL('../src/', import.meta.url));
  assert.deepEqual(
    entries.filter((name) => name.endsWith('.mts')),
    []
  );
});
