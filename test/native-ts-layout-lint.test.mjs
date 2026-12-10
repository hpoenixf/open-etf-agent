import assert from 'node:assert/strict';
import test from 'node:test';
import { ESLint } from 'eslint';

const movedModules = [
  ['runtime-proposal.mts', 'runtime/proposal.mts'],
  ['runtime-observation.mts', 'runtime/observation.mts'],
  ['runtime-checkpoint-effects.mts', 'runtime/checkpoint-effects.mts'],
  ['session-row-effects.mts', 'session/row-effects.mts'],
  ['session-row-view.mts', 'session/row-view.mts'],
  ['session-response-rows.mts', 'session/response-rows.mts']
];

test('previously shipped typed entry paths resolve to the same implementation', async () => {
  for (const [oldPath, currentPath] of movedModules) {
    const older = await import('../src/' + oldPath);
    const current = await import('../src/' + currentPath);
    const names = Object.keys(current);
    assert.ok(names.length, currentPath);
    assert.deepEqual(Object.keys(older), names, oldPath);
    for (const name of names) assert.strictEqual(older[name], current[name], oldPath + ': ' + name);
  }
});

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
