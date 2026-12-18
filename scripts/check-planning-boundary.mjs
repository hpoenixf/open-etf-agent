import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, posix, resolve } from 'node:path';
import ts from 'typescript';

const extension = /\.(?:mjs|mts|js|ts|cjs|cts)$/;
const foundations = [
  'src/agent',
  'src/core',
  'src/admission',
  'src/postgres',
  'src/runtime',
  'src/session',
  'src/storage',
  'src/composition/runtime.mts',
  'src/research-project/project.mts'
];
const planning = ['src/finance/planning', 'src/life-planning'];
const inside = (path, prefix) => path === prefix || path.startsWith(prefix + '/');

async function sourceFiles(root, directory = 'src') {
  const result = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) result.push(...(await sourceFiles(root, path)));
    else if (entry.isFile() && extension.test(path)) result.push(path);
  }
  return result.sort();
}

function relativeDependencies(path, content) {
  const result = new Set();
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  function record(node) {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
      if (node.text.startsWith('./') || node.text.startsWith('../')) {
        result.add(posix.normalize(posix.join(posix.dirname(path), node.text)));
      }
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) record(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      record(node.moduleReference.expression);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      record(node.arguments[0]);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      record(node.argument.literal);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...result].sort();
}

async function check(root) {
  const all = await sourceFiles(root);
  const files = new Set(all);
  const queue = all.filter((path) => foundations.some((prefix) => inside(path, prefix)));
  if (!queue.length) throw new Error('No foundational source files found under src/');
  const originalCount = queue.length;
  const previous = new Map(queue.map((path) => [path, null]));
  for (const path of queue) {
    const dependencies = relativeDependencies(path, await readFile(join(root, path), 'utf8'));
    for (const candidate of dependencies) {
      const target = [
        candidate,
        candidate.replace(
          /\.(?:mjs|js|cjs)$/,
          (suffix) => ({ '.mjs': '.mts', '.js': '.ts', '.cjs': '.cts' })[suffix]
        ),
        ...['.mts', '.mjs', '.ts', '.js'].flatMap((suffix) => [
          candidate + suffix,
          posix.join(candidate, 'index' + suffix)
        ])
      ].find((name) => files.has(name));
      const forbidden = [candidate, target].find(
        (name) => name && planning.some((prefix) => inside(name, prefix))
      );
      if (forbidden) {
        const chain = [forbidden];
        for (let current = path; current; current = previous.get(current)) chain.push(current);
        throw new Error('PLANNING_DEPENDENCY_DIRECTION: ' + chain.reverse().join(' -> '));
      }
      if (target && !previous.has(target)) {
        previous.set(target, path);
        queue.push(target);
      }
    }
  }
  console.log(
    'Planning boundary: OK (' +
      originalCount +
      ' foundational files; ' +
      queue.length +
      ' reachable files)'
  );
}

async function main(args) {
  if (args.length === 0) return check(resolve(import.meta.dirname, '..'));
  if (args.length === 2 && args[0] === '--root' && args[1]) return check(resolve(args[1]));
  throw new Error('Usage: node scripts/check-planning-boundary.mjs [--root DIR]');
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
