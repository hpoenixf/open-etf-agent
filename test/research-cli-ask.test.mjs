import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import {
  inspectResearchRequests,
  validateResearchConfig
} from '../src/research-project/project.mts';
import { createOpenAIResponsesGateway } from '../src/providers/openai-responses.mts';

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
const publicConfigFile = 'fixtures/research-cli-live-public-model.json';
const astraConfigFile = 'fixtures/research-cli-live-astra.json';
const astraConfig = JSON.parse(await readFile(astraConfigFile, 'utf8'));
const publicConfig = JSON.parse(await readFile(publicConfigFile, 'utf8'));
const pinned = publicConfig.gateway.model;
async function fixture(t, cfg = 'fixtures/research-cli-live-text.json', runtimeEnv = safeEnv) {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/npm-research-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'project'),
    q = join(dir, 'question.txt'),
    wire = join(dir, 'wire.txt');
  await writeFile(q, 'In one sentence, distinguish a hypothesis from a conclusion.');
  const invoke = async (args, preload = noFetch, credential, input) => {
    const env = { ...runtimeEnv, ...(credential ? { ETF_OPENAI_API_KEY: credential } : {}) };
    try {
      const run = exec(process.execPath, ['--import', preload, 'src/research-cli.mjs', ...args], {
        env,
        timeout: 20000
      });
      if (input !== undefined) run.child.stdin.end(input);
      return { ...(await run), code: 0 };
    } catch (r) {
      return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.code };
    }
  };
  const init = await invoke(['project', 'init', '--project', project, '--config', cfg]);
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
  const config = JSON.parse(await readFile(cfg, 'utf8'));
  const target = config.gateway.model;
  const compare = config.openAIResponsesProfile === 'text-only-comparison@1';
  const mock = (ok = true, wireModel = target) =>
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
      assert.equal(b.model,${JSON.stringify(target)});
      assert.deepEqual(b.include,${JSON.stringify(compare || cfg === publicConfigFile || cfg === astraConfigFile ? undefined : ['reasoning.encrypted_content'])});
      assert.deepEqual(b.reasoning,${JSON.stringify(cfg === astraConfigFile ? { effort: 'low' } : undefined)});
      assert.equal(b.store,false);
      assert.deepEqual(b.tools??[],[]);
      assert.equal(b.stream,false);
      assert.equal(b.max_output_tokens,${JSON.stringify(config.gateway.maxOutputTokens)});
      if (${compare}) assert.equal('reasoning' in b,false);
      appendFileSync(${JSON.stringify(wire)},'1\\n',{mode:0o600});
      return ${
        ok
          ? `Response.json({object:'response',status:'completed',model:${JSON.stringify(wireModel)},output:[{type:'message',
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
  // Process-local directory creation can lose the race before the Run is
  // committed; after the winner commits, the duplicate is identified exactly.
  assert.match(refused.stderr, /PROJECT_RUN_ID_IN_USE|EEXIST/);
  const duplicate = await f.invoke(f.args('ask1'), f.mock(), fixtureKey);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /PROJECT_RUN_ID_IN_USE/);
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

test('ask rejects an already reserved Run before reading its unfinished legacy Session', async (t) => {
  const f = await fixture(t, undefined, { PATH: process.env.PATH });
  const session = join(f.project, 'sessions', 'starting');
  await mkdir(session, { recursive: true });
  const file = join(session, 'session.sqlite');
  // A different process has claimed the directory but has not initialized its schema.
  await writeFile(file, '');
  const result = await f.invoke(f.args('starting'), f.mock(), fixtureKey);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /PROJECT_RUN_ID_IN_USE/);
  assert.equal((await stat(file)).size, 0);
  await assert.rejects(stat(join(f.project, 'tasks', 'starting.json')), { code: 'ENOENT' });
  await assert.rejects(stat(f.wire), { code: 'ENOENT' });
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

test('pinned public Responses runs through the normal CLI and refuses a lookalike response model', async (t) => {
  const f = await fixture(t, publicConfigFile);
  const good = await f.invoke(f.args('public-first'), f.mock(), fixtureKey);
  assert.equal(good.code, 0, good.stderr || good.stdout);
  const worked = JSON.parse(good.stdout);
  assert.equal(worked.output.kind, 'published-answer');
  assert.deepEqual(worked.run.rootUsage, { model: 1, tool: 0 });
  assert.deepEqual(worked.usageDiagnostics[0].normalized, { input: 9, output: 5, total: 14 });
  const original = await f.invoke([
    'run',
    'report',
    '--project',
    f.project,
    '--run',
    'public-first'
  ]);
  assert.equal(original.code, 0, original.stderr);
  assert.equal(JSON.parse(original.stdout).answer.sha256, worked.output.answer.sha256);
  if (process.env.OPEN_ETF_AGENT_RUNTIME_STORE === 'postgres') {
    const [ticket] = await inspectResearchRequests(
      {
        projectDir: f.project,
        runId: 'public-first',
        reservations: [{ rootId: 'public-first', modelOrdinal: 1 }]
      },
      true
    );
    assert.equal(ticket.state, 'completed');
    const receipt = ticket.usageReceipt;
    assert.equal(
      receipt.modelKey,
      createHash('sha256')
        .update(JSON.stringify(['responses', undefined, pinned]))
        .digest('hex')
    );
    assert.deepEqual([receipt.input, receipt.output, receipt.total], [9, 5, 14]);
  }
  const nope = await f.invoke(f.args('public-mismatch'), f.mock(true, 'gpt-5.4-mini'), fixtureKey);
  assert.equal(nope.code, 1);
  const failed = JSON.parse(nope.stdout);
  assert.notEqual(failed.run.status, 'completed');
  assert.notEqual(failed.output.kind, 'published-answer');
  assert.deepEqual(failed.usageDiagnostics, []);
  assert.match(nope.stdout, /OPENAI_RESPONSES_MODEL_MISMATCH/);
  assert.equal(await readFile(f.wire, 'utf8'), '1\n1\n');
});

test('public checkpoint accepts only the explicit text profile, documented snapshot and fixed secure route', async () => {
  assert.equal(validateResearchConfig(publicConfig).gateway.model, pinned);
  const old = JSON.parse(await readFile('fixtures/research-cli-live-text.json', 'utf8'));
  assert.equal(validateResearchConfig(old).gateway.model, 'gpt-6.1-terra');
  for (const bad of [
    { ...publicConfig, openAIResponsesProfile: 'text-only@1' },
    { ...publicConfig, capabilities: ['report', 'pdf'] },
    { ...publicConfig, capabilities: ['report', 'working-memory'] },
    { ...publicConfig, gateway: { ...publicConfig.gateway, model: 'gpt-5.4-mini' } },
    { ...publicConfig, gateway: { ...publicConfig.gateway, model: 'gpt-6.1-terra' } },
    {
      ...publicConfig,
      gateway: { ...publicConfig.gateway, endpoint: 'https://example.invalid/v1/responses' }
    },
    { ...publicConfig, gateway: { ...publicConfig.gateway, stream: true } },
    { ...publicConfig, gateway: { ...publicConfig.gateway, apiKeyEnv: 'OTHER_SECRET' } }
  ])
    assert.throws(() => validateResearchConfig(bad));
  let posts = 0;
  const g = createOpenAIResponsesGateway({
    pinnedTextModel: pinned,
    apiKey: fixtureKey,
    authorization: { providerApproved: true, dataApproved: true, costApproved: true },
    maxOutputTokens: 256,
    async fetchImpl() {
      posts++;
      throw Error('SYNTHETIC_MUST_NOT_SEND');
    }
  });
  await assert.rejects(
    g.next({
      messages: [{ role: 'user', content: 'Fixture' }],
      tools: [{ name: 'read_page', description: 'Fixture', parameters: { type: 'object' } }]
    }),
    { code: 'OPENAI_RESPONSES_PINNED_TEXT_ONLY' }
  );
  assert.equal(posts, 0);
});

test('Astra CLI exact model: one original, bound usage, fail closed on Terra', async (t) => {
  assert.equal(validateResearchConfig(astraConfig).gateway.model, 'gpt-6.3-astra');
  for (const bad of [
    { ...astraConfig, openAIResponsesProfile: 'text-only-pinned@1' },
    { ...astraConfig, openAIResponsesProfile: 'text-only@1' },
    { ...astraConfig, capabilities: ['report', 'pdf'] },
    { ...astraConfig, gateway: { ...astraConfig.gateway, model: 'gpt-6.2-astra' } }
  ])
    assert.throws(() => validateResearchConfig(bad));
  const f = await fixture(t, astraConfigFile);
  const good = await f.invoke(f.args('public-first'), f.mock(), fixtureKey);
  assert.equal(good.code, 0, good.stderr || good.stdout);
  const worked = JSON.parse(good.stdout);
  assert.equal(worked.output.kind, 'published-answer');
  assert.deepEqual(worked.run.rootUsage, { model: 1, tool: 0 });
  assert.deepEqual(worked.usageDiagnostics[0].normalized, { input: 9, output: 5, total: 14 });
  const original = await f.invoke([
    'run',
    'report',
    '--project',
    f.project,
    '--run',
    'public-first'
  ]);
  assert.equal(original.code, 0, original.stderr);
  assert.equal(JSON.parse(original.stdout).answer.sha256, worked.output.answer.sha256);
  if (process.env.OPEN_ETF_AGENT_RUNTIME_STORE === 'postgres') {
    const [ticket] = await inspectResearchRequests(
      {
        projectDir: f.project,
        runId: 'public-first',
        reservations: [{ rootId: 'public-first', modelOrdinal: 1 }]
      },
      true
    );
    assert.equal(ticket.state, 'completed');
    const receipt = ticket.usageReceipt;
    assert.equal(
      receipt.modelKey,
      createHash('sha256')
        .update(JSON.stringify(['responses', undefined, 'gpt-6.3-astra']))
        .digest('hex')
    );
    assert.deepEqual([receipt.input, receipt.output, receipt.total], [9, 5, 14]);
  }
  const nope = await f.invoke(f.args('public-mismatch'), f.mock(true, 'gpt-6.1-terra'), fixtureKey);
  assert.equal(nope.code, 1);
  const failed = JSON.parse(nope.stdout);
  assert.notEqual(failed.run.status, 'completed');
  assert.notEqual(failed.output.kind, 'published-answer');
  assert.deepEqual(failed.usageDiagnostics, []);
  assert.match(nope.stdout, /OPENAI_RESPONSES_MODEL_MISMATCH/);
  assert.equal(await readFile(f.wire, 'utf8'), '1\n1\n');
});

test('the opt-in Eval handoff saves the pre-bound original and report replay makes no model request', async (t) => {
  const f = await fixture(t),
    batch = join(f.dir, 'eval-batch'),
    reports = join(batch, 'reports'),
    runId = 'eval-1';
  await mkdir(batch, { mode: 0o700 });
  await mkdir(reports, { mode: 0o700 });
  const manifest = {
    schema: 'fundlix-cli-report-manifest@1',
    sourceType: 'operator-capture',
    cases: [
      {
        caseId: 'fixture-a',
        caseVersion: '1',
        rubricVersion: '2',
        runId,
        promptSha256: createHash('sha256')
          .update(await readFile(f.q))
          .digest('hex'),
        report: null
      }
    ]
  };
  await writeFile(join(batch, 'manifest.json'), JSON.stringify(manifest));
  const run = await f.invoke([...f.args(runId), '--eval-batch', batch], f.mock(), fixtureKey);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stderr, '');
  const outputFile = join(reports, 'fixture-a.report.json'),
    bytes = await readFile(outputFile);
  assert.deepEqual(JSON.parse(bytes), JSON.parse(run.stdout).output);
  const read = ['run', 'report', '--project', f.project, '--run', runId, '--eval-batch', batch];
  const replay = await f.invoke(read);
  assert.equal(replay.code, 0, replay.stderr);
  assert.equal(replay.stderr, '');
  assert.deepEqual(await readFile(outputFile), bytes);
  manifest.cases[0].promptSha256 = '0'.repeat(64);
  await writeFile(join(batch, 'manifest.json'), JSON.stringify(manifest));
  const refused = await f.invoke(read);
  assert.equal(refused.code, 0);
  assert.match(refused.stderr, /CLI_EVAL_QUESTION_NOT_BOUND/);
  assert.deepEqual(await readFile(outputFile), bytes);
  assert.equal(await readFile(f.wire, 'utf8'), '1\n');
});

test('comparison profile uses one uniform request shape, reopens originals and rejects model substitution', async (t) => {
  const models = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra'];
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/comparison-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const template = JSON.parse(await readFile('fixtures/research-cli-comparison.json', 'utf8'));
  assert.equal(template.openAIResponsesProfile, 'text-only-comparison@1');
  assert.equal(template.gateway.model, models[0]);
  const digests = new Set();
  for (const [i, model] of models.entries()) {
    const config = { ...template, gateway: { ...template.gateway, model } };
    const file = join(dir, 'config-' + i + '.json');
    await writeFile(file, JSON.stringify(config));
    assert.equal(validateResearchConfig(config).gateway.model, model);
    const f = await fixture(t, file);
    const execute = async (id, mock) => {
      const submit = await f.invoke([
        'run',
        'submit',
        ...f.args(id).slice(2),
        '--manifest',
        'none'
      ]);
      assert.equal(submit.code, 0, submit.stderr);
      return f.invoke(
        ['run', 'work', '--project', f.project, '--run', id, '--usage-diagnostics'],
        mock,
        fixtureKey
      );
    };
    const ok = await execute('sample', f.mock());
    assert.equal(ok.code, 0, ok.stderr || ok.stdout);
    const result = JSON.parse(ok.stdout);
    assert.equal(result.output.kind, 'published-answer');
    const observed = result.usageDiagnostics[0].comparison;
    assert.equal(observed.model, model);
    assert.equal(observed.cachedInputTokens, null);
    assert.match(observed.requestWithoutModelSha256, /^[a-f0-9]{64}$/);
    assert.equal(observed.toolsSha256, createHash('sha256').update('[]').digest('hex'));
    assert.equal(observed.reasoningSha256, null);
    digests.add(observed.requestWithoutModelSha256);
    assert.ok(!JSON.stringify(observed).includes('hypothesis'));
    assert.deepEqual(result.run.rootUsage, { model: 1, tool: 0 });
    const report = await f.invoke(['run', 'report', '--project', f.project, '--run', 'sample']);
    assert.deepEqual(JSON.parse(report.stdout), result.output);
    const bad = await execute('mismatch', f.mock(true, models[(i + 1) % 3]));
    assert.notEqual(JSON.parse(bad.stdout).run.status, 'completed');
    assert.match(bad.stdout, /OPENAI_RESPONSES_MODEL_MISMATCH/);
    assert.notEqual(JSON.parse(bad.stdout).output.kind, 'published-answer');
    assert.equal(await readFile(f.wire, 'utf8'), '1\n1\n');
  }
  assert.equal(digests.size, 1);
  for (const config of [
    { ...template, capabilities: ['report', 'child'] },
    { ...template, openAIResponsesProfile: 'text-only@1' },
    { ...template, openAIResponsesProfile: 'text-only-astra@1' },
    { ...template, gateway: { ...template.gateway, model: 'gpt-6-luna-healthcare' } },
    { ...template, gateway: { ...template.gateway, model: pinned } },
    { ...template, gateway: { ...template.gateway, endpoint: 'https://example.invalid' } },
    { ...template, gateway: { ...template.gateway, apiKeyEnv: 'OTHER_KEY' } },
    { ...template, gateway: { ...template.gateway, maxOutputTokens: 0 } }
  ])
    assert.throws(() => validateResearchConfig(config));
});

test('comparison transport isolates the fixed models from existing routes and tools', async () => {
  const options = {
    apiKey: fixtureKey,
    authorization: { providerApproved: true, dataApproved: true, costApproved: true },
    maxOutputTokens: 256
  };
  for (const patch of [
    { comparisonTextModel: 'gpt-6-luna', pinnedTextModel: pinned },
    { comparisonTextModel: 'gpt-6-luna-healthcare' },
    { comparisonTextModel: 'gpt-6-luna', standardTier: true },
    { comparisonTextModel: 'gpt-6.1-terra', ownerRecentContext: () => undefined }
  ])
    assert.throws(() => createOpenAIResponsesGateway({ ...options, ...patch }), {
      code: 'OPENAI_RESPONSES_PINNED_MODEL_INVALID'
    });
  const requests = [];
  const g = createOpenAIResponsesGateway({
    ...options,
    comparisonTextModel: 'gpt-6.1-terra',
    async fetchImpl(url, r) {
      requests.push(r);
      throw Error('unexpected');
    }
  });
  await assert.rejects(
    g.next({
      messages: [{ role: 'user', content: 'Fixture' }],
      tools: [{ name: 'read_page', description: 'Fixture', parameters: { type: 'object' } }]
    }),
    { code: 'OPENAI_RESPONSES_PINNED_TEXT_ONLY' }
  );
  assert.equal(requests.length, 0);
});

test('text-only CLI consumes a piped user key only on explicit approval, without persisting or echoing it', async (t) => {
  const f = await fixture(t);
  const args = (run) => [...f.args(run), '--key-stdin'];
  const reject = async (run, input, code, ambient) => {
    const r = await f.invoke(args(run), noFetch, ambient, input);
    assert.equal(r.code, 1);
    assert.equal(JSON.parse(r.stderr).error, code);
    assert.ok(!JSON.stringify(r).includes(fixtureKey));
    await assert.rejects(stat(join(f.project, 'tasks', run + '.json')), { code: 'ENOENT' });
  };
  await reject('conflict', fixtureKey, 'CLI_API_KEY_SOURCE_CONFLICT', fixtureKey);
  await reject('empty-key', '', 'CLI_API_KEY_STDIN_REQUIRED');
  await reject('extra-line', fixtureKey + '\n\n', 'CLI_API_KEY_STDIN_INVALID');
  const questionPipe = args('question-pipe');
  questionPipe[questionPipe.indexOf('--question') + 1] = '-';
  const rejectedQuestion = await f.invoke(questionPipe, noFetch, undefined, fixtureKey);
  assert.equal(JSON.parse(rejectedQuestion.stderr).error, 'CLI_QUESTION_FILE_REQUIRED');
  await assert.rejects(stat(f.wire), { code: 'ENOENT' });
  const worked = await f.invoke(args('stdin-works'), f.mock(), undefined, fixtureKey + '\n');
  assert.equal(worked.code, 0, worked.stderr || worked.stdout);
  assert.equal(JSON.parse(worked.stdout).output.answer.text, publicAnswer);
  assert.equal(await readFile(f.wire, 'utf8'), '1\n');
  assert.ok(!JSON.stringify(worked).includes(fixtureKey));
  assert.ok(
    !(await readFile(join(f.project, 'tasks', 'stdin-works.json'), 'utf8')).includes(fixtureKey)
  );
});
