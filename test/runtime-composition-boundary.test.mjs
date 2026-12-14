import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const sourceRoot = new URL('../src/', import.meta.url);
const runtimeRoot = new URL('runtime/', sourceRoot);
const forbidden = new Set(
  [
    'research-control-policy.mjs',
    'research-project/control-policy.mts',
    'research-project/budget-policy.mts',
    'filing-answer-finalizer.mjs',
    'research-project/filing-answer-finalizer.mts'
  ].map((path) => new URL(path, sourceRoot).pathname)
);

// Guard the exact dependency retired by the #214 cut. TS parses type-only
// and lazy edges too, which are invisible to a successful no-key run.
function violations(sourceText, importer) {
  const ast = ts.createSourceFile(
    fileURLToPath(importer),
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const found = [];
  const add = (node, detail) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    found.push({ file: importer.pathname, line: line + 1, dependency: detail });
  };
  function visit(node) {
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal;
    } else if (ts.isExternalModuleReference(node)) {
      specifier = node.expression;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      specifier = node.arguments[0];
      if (!specifier || !ts.isStringLiteralLike(specifier)) {
        add(node, '<computed import: choose an implementation at composition>');
      }
    }
    if (specifier && ts.isStringLiteralLike(specifier)) {
      if (forbidden.has(new URL(specifier.text, importer).pathname)) add(node, specifier.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}

async function runtimeModules(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map(async (entry) => {
        const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
        if (entry.isDirectory()) return runtimeModules(path);
        return /\.(?:mts|mjs)$/.test(entry.name) ? [path] : [];
      })
    )
  ).flat();
}

test('Runtime does not reacquire concrete metered policy or filing finalization', async () => {
  const modules = await runtimeModules(runtimeRoot);
  assert.ok(modules.some((file) => file.pathname.endsWith('/driver.mts')));
  assert.deepEqual(
    (
      await Promise.all(modules.map(async (file) => violations(await readFile(file, 'utf8'), file)))
    ).flat(),
    [],
    'Keep concrete policy selection in the Runtime composition entry, outside src/runtime/'
  );
});

test('the guard catches ordinary, type-only, re-exported, lazy and computed edges', () => {
  const file = new URL('synthetic.mts', runtimeRoot);
  const invalid = [
    "import { dailyBriefTurn } from '../research-control-policy.mjs';",
    "type Policy = typeof import('../research-project/control-policy.mts');",
    "export * from '../research-project/budget-policy.mts';",
    "import finalizer = require('../filing-answer-finalizer.mjs');",
    "const pending = () => import('../research-project/filing-answer-finalizer.mts');",
    'const chosen = () => import(selectAdapter());'
  ].join('\n');
  assert.equal(violations(invalid, file).length, 6);
  assert.deepEqual(
    violations(
      `// A historical remark: import('../research-control-policy.mjs');
       import type { MeteredPolicy } from './contracts.mts';
       const load = () => import('../financial-chart-input.mjs');
      `,
      file
    ),
    []
  );
});
