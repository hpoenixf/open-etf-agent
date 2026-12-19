import { checkResearch } from './check-research.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  existsSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const run = (bin, ...args) => execFileSync(bin, args, { encoding: 'utf8' }).trim();
const revision = run('git', 'rev-parse', 'HEAD');
const out = run(process.execPath, 'packages/cli/build.mjs');
const preview = join(process.cwd(), 'dist', 'cli-preview');
const dir = mkdtempSync(join(tmpdir(), 'fundlix-cli-'));
console.log('Smoke artifacts', dir);
process.chdir(dir);
const [pack] = JSON.parse(run('npm', 'pack', out, '--json'));
assert(
  pack.files.every(
    ({ path }) => !/(^|\/)(\.env|runs|test|deploy|node_modules)(\/|\.|$)|\.mts$/.test(path)
  )
);
assert.equal(
  JSON.parse(run('npx', '--yes', '--package=./' + pack.filename, 'fundlix', 'doctor')).node,
  process.version
);
assert.equal(pack.name, '@fundlix/cli');
const install = ['install', '--ignore-scripts', '--no-audit', '--no-fund'];
run(
  'npm',
  ...install,
  '--global',
  '--prefix',
  join(dir, 'isolated'),
  '--omit=optional',
  './' + pack.filename
);
const standalone = join(dir, 'isolated/bin/fundlix');
assert.equal(run(standalone, '--version'), pack.version);
const optional = 'isolated/lib/node_modules/@fundlix/cli/node_modules/@fundlix/data';
if (existsSync(optional)) renameSync(optional, optional + '.held');
assert.equal(JSON.parse(run(standalone, 'doctor')).data, false);
assert.equal(spawnSync(standalone, ['data']).status, 1);
assert.equal(JSON.parse(run(standalone, 'demo', '--case', 'T1')).cases[0].status, 'completed');
const cli = 'node_modules/.bin/fundlix';
run('npm', ...install, './' + pack.filename);
const json = (...args) => JSON.parse(run(cli, ...args));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2));
const demo = json('demo');
assert.equal(demo.cases.length, 4);
for (const item of demo.cases) {
  assert.equal(item.status, 'completed');
  assert(existsSync(join(item.directory, 'report.md')));
  assert.match(
    run(cli, 'demo', '--observe', item.directory, '--summary'),
    /Recorded root outcome: completed/
  );
}
assert.match(run(cli, 'research', '--help'), /project init/);
assert.equal(spawnSync(cli, ['demo', '--live']).status, 2);
assert.equal(spawnSync(cli, ['data', 'missing.json']).status, 1);
checkResearch(cli);
const row = json('data', '--json');
assert(row.synthetic);
assert.equal(row.result.observation.source.reference, 'synthetic:unit-nav');
assert.deepEqual(json('read', row.runId), row);
const report = 'runs/' + row.runId + '/report.json';
const args = ['export', row.runId, 'nav', '1', '1'];
const answers = json(...args);
assert.equal(answers.answers[0].answer, row.answer);
save('answers.json', answers);

run('npm', ...install, '@fundlix/eval@0.4.0', '@fundlix/suite@0.1.0');
save(
  'install.json',
  JSON.parse(
    run(
      'npm',
      'ls',
      '--depth=1',
      '--json',
      '@fundlix/data',
      '@fundlix/cli',
      '@fundlix/eval',
      '@fundlix/suite'
    )
  )
);
save('cases.json', {
  schema: 'fundlix-eval-cases@1',
  cases: [
    {
      id: 'nav',
      version: '1',
      prompt: 'Return the synthetic NAV observation with its date, units and basis.',
      rubric: {
        version: '1',
        passPoints: 1,
        criteria: [
          {
            id: 'nav-line',
            label: 'Exact observation',
            points: 1,
            acceptedLines: [
              '510300 2028-02-29 unit-nav 1.2345 CNY currency-per-share per-share-unadjusted'
            ]
          }
        ],
        redLines: []
      }
    }
  ]
});
const evaluate = (path) => {
  run('node_modules/.bin/fundlix-eval', 'evaluate', 'cases.json', 'answers.json', path);
  return JSON.parse(readFileSync(path + '/result.json', 'utf8')).summary;
};
assert.equal(evaluate('scores').pass, 1);
save('research-cases.json', {
  schema: 'fundlix-eval-cases@1',
  cases: [
    {
      id: 'nav-definition',
      version: '1',
      prompt: 'What is a unit NAV? 单位净值是什么？',
      rubric: {
        version: '1',
        passPoints: 1,
        criteria: [
          {
            id: 'original',
            label: 'Exact synthetic response',
            points: 1,
            acceptedLines: ['A synthetic test answer.']
          }
        ],
        redLines: []
      }
    }
  ]
});
run(
  'node_modules/.bin/fundlix-eval',
  'evaluate',
  'research-cases.json',
  'research-answers.json',
  'research-scores'
);
assert.equal(JSON.parse(readFileSync('research-scores/result.json', 'utf8')).summary.pass, 1);
save('missing.json', { schema: answers.schema, answers: [] });
run('node_modules/.bin/fundlix-eval', 'evaluate', 'cases.json', 'missing.json', 'unscored');
assert.equal(JSON.parse(readFileSync('unscored/result.json', 'utf8')).summary.unscored, 1);
const change = 'openspec/changes/cli';
mkdirSync(change, { recursive: true });
const now = new Date().toISOString();
const artifacts = [
  'install.json',
  report,
  'answers.json',
  'scores/result.json',
  'research-answers.json',
  'research-scores/result.json'
];
writeFileSync(
  change + '/tasks.md',
  artifacts.map((file, i) => '- [x] 1.' + (i + 1) + ' [check-only] Check ' + file).join('\n')
);
writeFileSync(
  change + '/evidence.md',
  [
    '## Observation Log',
    '',
    '| Date / phase | Evidence ID | Task | Command | Actual result | Artifact | Revision | Origin |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...artifacts.map(
      (file, i) =>
        '| ' +
        now.slice(0, 10) +
        ' CHECK | EV-0' +
        (i + 1) +
        ' | 1.' +
        (i + 1) +
        ' | node packages/cli/check.mjs | passed | ' +
        file +
        ' | ' +
        revision +
        ' | observed-run |'
    )
  ].join('\n')
);
const check = ['evidence', 'lint', '--change', 'cli', '--stage', 'apply'];
const suite = 'node_modules/.bin/agent-engineering-suite';
const result = JSON.parse(run(suite, ...check));
assert.deepEqual(result.issues, []);
renameSync(report, report + '.held');
assert.notEqual(spawnSync(cli, args).status, 0);
const missing = spawnSync(suite, check, { encoding: 'utf8' });
assert.equal(missing.status, 1);
assert.deepEqual(JSON.parse(missing.stdout).issues, [
  'task 1.2: missing ordered CHECK observation with a local artifact'
]);
renameSync(report + '.held', report);
mkdirSync(preview, { recursive: true });
copyFileSync(pack.filename, join(preview, pack.filename));
console.log('Tested tarball', join(preview, pack.filename));
console.log('Passed offline CLI, Data, Eval and Suite checks', row.runId);
