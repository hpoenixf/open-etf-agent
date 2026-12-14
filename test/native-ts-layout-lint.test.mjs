import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { ESLint } from 'eslint';
import ts from 'typescript';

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

test('source root does not contain retired owner re-export shims', async () => {
  const root = new URL('../src/', import.meta.url);
  const aliases = [];
  for (const name of await readdir(root)) {
    if (!name.endsWith('.mjs')) continue;
    const source = ts.createSourceFile(
      name,
      await readFile(new URL(name, root), 'utf8'),
      ts.ScriptTarget.Latest
    );
    if (
      source.statements.length > 0 &&
      source.statements.every(
        (statement) => ts.isExportDeclaration(statement) && statement.moduleSpecifier
      )
    )
      aliases.push(name);
  }
  assert.deepEqual(aliases, [], 'Import the canonical owner module without a root alias.');
});
