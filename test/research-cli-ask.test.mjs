import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const fixtureKey = 'fixture-only-value-not-a-credential';
const publicAnswer = 'Fixture answer from the Responses transport.';
const noFetch =
  'data:text/javascript,' + encodeURIComponent('globalThis.fetch=()=>process.exit(87)');
const safeEnv = {
  PATH: process.env.PATH,
  ...(process.env.OPEN_ETF_AGENT_RUNTIME_STORE
    ? { OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE }
    : {}),
  ...(process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
    ? { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL }
    : {})
};
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/npm-research-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'project'),
    q = join(dir, 'question.txt'),
    wire = join(dir, 'wire.txt');
  await writeFile(q, 'In one sentence, distinguish a hypothesis from a conclusion.');
  const invoke = async (args, preload = noFetch, credential) => {
    const env = { ...safeEnv, ...(credential ? { ETF_OPENAI_API_KEY: credential } : {}) };
    try {
      const r = await exec(
        process.execPath,
        ['--import', preload, 'src/research-cli.mjs', ...args],
        { env, timeout: 20000 }
      );
      return { ...r, code: 0 };
    } catch (r) {
      return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.code };
    }
  };
  const init = await invoke([
    'project',
    'init',
    '--project',
    project,
    '--config',
    'fixtures/research-cli-live-text.json'
  ]);
  assert.equal(init.code, 0, init.stderr);
  const args = (run) => [
    'run',
    'ask',
    '--project',
    project,
    '--run',
    run,
    '--question',
    q,
    '--approve-provider',
    '--approve-data',
    '--approve-cost'
  ];
  const mock = (ok = true) =>
    'data:text/javascript,' +
    encodeURIComponent(`
    import assert from 'node:assert/strict';
    import {appendFileSync} from 'node:fs';
    globalThis.fetch=async (u,r)=>{
      assert.equal(String(u),'https://api.openai.com/v1/responses');
      assert.equal(r.method,'POST');
      assert.equal(r.headers.authorization,'Bearer '+${JSON.stringify(fixtureKey)});
      assert.equal(r.body.includes(${JSON.stringify(fixtureKey)}),false);
      const b=JSON.parse(r.body);
      assert.deepEqual(b.tools??[],[]);
      assert.equal(b.stream,false);
      assert.equal(b.max_output_tokens,256);
      appendFileSync(${JSON.stringify(wire)},'1\\n',{mode:0o600});
      return ${
        ok
          ? `Response.json({object:'response',status:'completed',model:b.model,output:[{type:'message',
          status:'completed',role:'assistant',content:[{type:'output_text',text:${JSON.stringify(publicAnswer)}}]}],
          usage:{input_tokens:9,output_tokens:5,total_tokens:14}})`
          : `Response.json({marker:'never-print-this-body',secret:${JSON.stringify(fixtureKey)}},{status:401})`
      };
    };
  `);
  return { dir, project, q, wire, invoke, args, mock };
}

test('public run ask uses the original direct route, rules out fixture fallback and does not replay an ID', async (t) => {
  const f = await fixture(t);
  const missing = await f.invoke(f.args('missing'));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /CLI_API_KEY_ENV_REQUIRED/);
  await assert.rejects(stat(join(f.project, 'tasks', 'missing.json')), { code: 'ENOENT' });
  const denied = await f.invoke(f.args('denied').slice(0, -1), f.mock(), fixtureKey);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /CLI_REQUIRED_OPTION/);
  await assert.rejects(stat(f.wire), { code: 'ENOENT' });
  const offline = join(f.dir, 'offline-project'),
    offlineConfig = join(f.dir, 'offline.json');
  await writeFile(
    offlineConfig,
    JSON.stringify({
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' },
      capabilities: ['report']
    })
  );
  assert.equal(
    (await f.invoke(['project', 'init', '--project', offline, '--config', offlineConfig])).code,
    0
  );
  const mistaken = f.args('offline-is-not-live');
  mistaken[mistaken.indexOf('--project') + 1] = offline;
  const notLive = await f.invoke(mistaken, f.mock(), fixtureKey);
  assert.equal(notLive.code, 1);
  assert.match(notLive.stderr, /CLI_LIVE_WORK_REQUIRED/);
  await assert.rejects(stat(f.wire), { code: 'ENOENT' });

  const concurrent = await Promise.all(
    [1, 2].map(() => f.invoke(f.args('ask1'), f.mock(), fixtureKey))
  );
  const good = concurrent.find((r) => r.code === 0),
    refused = concurrent.find((r) => r.code !== 0);
  assert.ok(good, JSON.stringify(concurrent));
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /PROJECT_RUN_ID_IN_USE/);
  const w = JSON.parse(good.stdout);
  assert.deepEqual(w.run.rootUsage, { model: 1, tool: 0 });
  assert.equal(w.output.answer.text, publicAnswer);
  assert.deepEqual(w.usageDiagnostics[0].normalized, { input: 9, output: 5, total: 14 });
  const original = await f.invoke(['run', 'report', '--project', f.project, '--run', 'ask1']);
  assert.equal(original.code, 0);
  assert.equal(JSON.parse(original.stdout).answer.sha256, w.output.answer.sha256);
  assert.equal(await readFile(f.wire, 'utf8'), '1\n');
  assert.ok(!JSON.stringify(concurrent).includes(fixtureKey));
  assert.ok(!(await readFile(join(f.project, 'tasks', 'ask1.json'), 'utf8')).includes(fixtureKey));
});

test('ask rejects key echoes before admission and a provider error stays failed rather than falling back', async (t) => {
  const f = await fixture(t);
  const bait = join(f.dir, 'misplaced.txt');
  await writeFile(bait, fixtureKey);
  const args = f.args('misplaced');
  args[args.indexOf('--question') + 1] = bait;
  const refused = await f.invoke(args, f.mock(), fixtureKey);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /CLI_API_KEY_IN_QUESTION/);
  await assert.rejects(stat(join(f.project, 'tasks', 'misplaced.json')), { code: 'ENOENT' });
  await assert.rejects(stat(f.wire), { code: 'ENOENT' });
  const failed = await f.invoke(f.args('refused-original'), f.mock(false), fixtureKey);
  assert.equal(failed.code, 1);
  const status = JSON.parse(failed.stdout);
  assert.notEqual(status.run.status, 'completed');
  assert.notEqual(status.output.kind, 'published-answer');
  assert.equal(await readFile(f.wire, 'utf8'), '1\n');
  assert.ok(!JSON.stringify(failed).includes(fixtureKey));
  assert.ok(!JSON.stringify(failed).includes('never-print-this-body'));
});

test('the ordinary offline CLI still runs with fetch blocked and cannot use its old --live switch', async (t) => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/fundlix-fixture-entry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const call = (...args) =>
    exec(process.execPath, ['--import', noFetch, 'src/agent/cli.mjs', ...args], {
      env: safeEnv,
      timeout: 20000
    });
  const r = await call('--case', 'document-compare', '--output', dir);
  assert.match(r.stdout, /completed/);
  await assert.rejects(call('--live'), (e) => e.code !== 0 && e.stderr.includes('LIVE_BLOCKED'));
});
