import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import ts from 'typescript';
import { version } from './version.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
mkdirSync('dist', { recursive: true });
const out = mkdtempSync(resolve('dist/cli-'));
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const seen = new Set();

// Node cannot strip TypeScript from installed packages. Follow literal imports
// (including lazy ones) and worker URLs, preserving their relative layout.
function emit(file) {
  if (seen.has(file)) return;
  if (!/^(src\/|packages\/(cli|data-bridge)\/)[\w./-]+\.m[jt]s$/.test(file)) throw Error(file);
  seen.add(file);
  const raw = readFileSync(file, 'utf8');
  const code = file.endsWith('.mts') ? stripTypeScriptTypes(raw) : raw;
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const edits = [];
  function visit(node) {
    if (ts.isStringLiteral(node) && /^\.\.?\/.*\.m[jt]s$/.test(node.text)) {
      emit(relative(root, resolve(dirname(file), node.text)));
      if (node.text.endsWith('.mts')) edits.push(node.end - 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  let output = code;
  for (const index of edits.reverse())
    output = output.slice(0, index) + '.js' + output.slice(index);
  const dest = join(out, file.replace(/\.mts$/, '.mts.js'));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, output, { flag: 'wx', mode: file === entry ? 0o755 : 0o644 });
}
const entry = 'packages/cli/fundlix.mjs';
emit(entry);
for (const file of [
  'LICENSE',
  'scripts/local-embedding-worker.py',
  ...[
    'daily-watch-brief',
    'financial-chart',
    'long-horizon-analysis',
    'market-hotspot-analysis'
  ].map((name) => 'src/owner-skills/' + name + '/SKILL.md'),
  ...['events.md', 'reporting-date.md', 'linked-evidence.md', 'controlled-chart-compute.py'].map(
    (name) => 'src/owner-skills/financial-chart/' + name
  ),
  'fixtures/cases.json',
  'fixtures/documents.json',
  'fixtures/fund-observations.v1.json',
  'fixtures/comparison-table.json',
  'fixtures/local-pdf.json',
  'fixtures/skills/compare/SKILL.md',
  'fixtures/skills/compare/checklist.txt',
  'fixtures/research-cli-live-public-model.json'
]) {
  mkdirSync(dirname(join(out, file)), { recursive: true });
  copyFileSync(file, join(out, file));
}
copyFileSync('packages/cli/README.md', join(out, 'README.md'));
const { engines, dependencies, optionalDependencies, license } = manifest;
writeFileSync(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name: '@fundlix/cli',
      version,
      description:
        'Run Fundlix research, inspect local observations and export saved answers for Eval',
      repository: {
        type: 'git',
        url: 'git+https://github.com/hpoenixf/fundlix.git',
        directory: 'packages/cli'
      },
      bugs: { url: 'https://github.com/hpoenixf/fundlix/issues' },
      publishConfig: { access: 'public', tag: 'next' },
      type: 'module',
      license,
      bin: { fundlix: entry },
      engines,
      dependencies,
      optionalDependencies
    },
    null,
    2
  )
);
console.log(out);
