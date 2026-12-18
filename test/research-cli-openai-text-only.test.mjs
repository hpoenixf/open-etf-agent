import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  OPENAI_RESPONSES_ENDPOINT,
  OPENAI_RESPONSES_MODEL
} from '../src/providers/openai-responses.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
import {
  inspectResearchCapacity,
  inspectResearchRequests,
  inspectResearchTask,
  validateResearchConfig,
  workResearchTask
} from '../src/research-project/project.mts';

const gateway = {
  mode: 'live',
  provider: 'openai-direct',
  protocol: 'responses',
  endpoint: OPENAI_RESPONSES_ENDPOINT,
  model: OPENAI_RESPONSES_MODEL,
  apiKeyEnv: 'ETF_OPENAI_API_KEY',
  maxOutputTokens: 256
};
const config = {
  schemaVersion: 'research-project@1',
  gateway,
  openAIResponsesProfile: 'text-only@1',
  capabilities: ['report'],
  limits: { maxRounds: 1, model: 1, maxTools: 1, tool: 1, timeoutMs: 15000 }
};
const approvals = ['--approve-provider', '--approve-data', '--approve-cost'];
const fakeKey = 'synthetic-text-only-key-not-an-openai-credential';
const question = '用一句话解释为何应区分假设和结论。';
const answer = '假设给出前提，结论说明在这些前提下能推出什么。';
const usage = { input_tokens: 9, output_tokens: 5, total_tokens: 14 };
const exec = promisify(execFile);

async function cli(args) {
  let out = '',
    err = '';
  const code = await runResearchCli(args, {
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) }
  });
  return { code, err, json: out.startsWith('{') ? JSON.parse(out) : null };
}
async function workspace(t, profile) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/native-openai-text-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const projectDir = join(directory, 'project'),
    configFile = join(directory, 'config.json'),
    questionFile = join(directory, 'question.txt');
  await writeFile(configFile, JSON.stringify(profile));
  await writeFile(questionFile, question);
  const initialized = await cli([
    'project',
    'init',
    '--project',
    projectDir,
    '--config',
    configFile
  ]);
  assert.equal(initialized.code, 0, initialized.err);
  return { projectDir, questionFile };
}
function submit({ projectDir, questionFile }, run, selection, extra = []) {
  return cli([
    'run',
    'submit',
    '--project',
    projectDir,
    '--run',
    run,
    '--question',
    questionFile,
    ...selection,
    ...extra
  ]);
}

test('native text Project is explicitly separate from PDF and the existing owner-only controls', async (t) => {
  assert.equal(validateResearchConfig(config).openAIResponsesProfile, 'text-only@1');
  for (const candidate of [
    { ...config, openAIResponsesProfile: undefined },
    { ...config, openAIResponsesProfile: 'unknown@1' },
    { ...config, capabilities: ['pdf', 'report'] },
    { ...config, capabilities: ['report', 'memory'] },
    { ...config, ownerConnectivity: { web: true } },
    { ...config, trustedPackages: [] },
    { ...config, gateway: { ...gateway, endpoint: 'https://example.invalid/v1/responses' } },
    { ...config, gateway: { ...gateway, apiKeyEnv: 'OTHER_KEY' } },
    { ...config, gateway: { ...gateway, protocol: 'chat-completions' } }
  ])
    assert.throws(() => validateResearchConfig(candidate));

  const { openAIResponsesProfile: omitted, ...legacy } = config;
  assert.equal(omitted, 'text-only@1');
  const pdf = await workspace(t, { ...legacy, capabilities: ['pdf', 'report'] });
  assert.match(
    (await submit(pdf, 'original-pdf', ['--manifest', 'none'], approvals)).err,
    /PROJECT_NO_SOURCES/
  );
  const text = await workspace(t, config);
  assert.match((await submit(text, 'missing-choice', [], approvals)).err, /CLI_REQUIRED_OPTION/);
  assert.match(
    (await submit(text, 'no-approval', ['--manifest', 'none'], approvals.slice(0, 2))).err,
    /PROJECT_LIVE_APPROVAL_REQUIRED/
  );
  for (const selection of [
    ['--manifest', 'a'.repeat(64)],
    ['--manifest', 'none', '--memory-mode', 'temporary'],
    ['--manifest', 'none', '--report-delivery', 'artifact-required@1'],
    ['--manifest', 'none', '--skill', 'user-choice']
  ])
    assert.match(
      (await submit(text, 'scope-rejected', selection, approvals)).err,
      /PROJECT_OPENAI_TEXT_ONLY_SCOPE/
    );
  assert.match(
    (await submit(text, 'fetch-rejected', ['--approve-public-fetch'], approvals)).err,
    /CLI_PUBLIC_EVIDENCE_NOT_ENABLED/
  );
});

test('CLI completes an approved no-source text run with one Responses request and verified cold readback', async (t) => {
  // Refuse the real credential name even if explicitly present in the job environment.
  assert.equal(Object.hasOwn(process.env, gateway.apiKeyEnv), false);
  const f = await workspace(t, config);
  const runId = 'text-unattached';
  const binding = { projectDir: f.projectDir, runId };
  const route = ['--project', f.projectDir, '--run', runId];
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(String(endpoint), gateway.endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'Bearer ' + fakeKey);
    const wire = JSON.parse(options.body);
    assert.equal(wire.model, gateway.model);
    assert.equal(wire.store, false);
    assert.equal(wire.max_output_tokens, 256);
    assert.deepEqual(wire.tools ?? [], []);
    const prompt = wire.input.filter((v) => v.role === 'user').at(-1).content;
    assert.ok(prompt.startsWith(question));
    assert.match(prompt, /No external sources/);
    assert.ok(wire.input.every((v) => typeof v.content === 'string'));
    return Response.json({
      object: 'response',
      model: gateway.model,
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: answer }]
        }
      ],
      usage
    });
  });
  const submitted = await submit(f, runId, ['--manifest', 'none'], approvals);
  assert.equal(submitted.code, 0, submitted.err);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.match((await cli(['run', 'work', ...route])).err, /CLI_API_KEY_ENV_REQUIRED/);
  process.env[gateway.apiKeyEnv] = fakeKey;
  t.after(() => delete process.env[gateway.apiKeyEnv]);

  const worked = await cli(['run', 'work', ...route]);
  assert.equal(worked.code, 0, worked.err);
  assert.equal(worked.json.run.status, 'completed');
  assert.equal(Object.hasOwn(worked.json, 'usageDiagnostics'), false);
  assert.deepEqual(worked.json.run.rootUsage, { model: 1, tool: 0 });
  assert.equal(worked.json.output.kind, 'published-answer');
  assert.equal(worked.json.output.answer.text, answer);
  assert.equal(worked.json.output.report, null);
  assert.equal(globalThis.fetch.mock.callCount(), 1);

  const task = await inspectResearchTask(binding);
  assert.equal(task.definition.sourceManifestSha256, null);
  assert.equal(task.definition.memoryLibraryId, null);
  assert.deepEqual(task.definition.authorization, {
    providerApproved: true,
    dataApproved: true,
    costApproved: true
  });
  assert.deepEqual(
    (await inspectResearchCapacity(binding)).requests.map((r) => [
      r.modelOrdinal,
      r.state,
      r.fallbackModel
    ]),
    [[1, 'completed', undefined]]
  );
  if (process.env.OPEN_ETF_AGENT_RUNTIME_STORE === 'postgres') {
    const [receipt] = await inspectResearchRequests(
      {
        ...binding,
        reservations: [{ rootId: runId, modelOrdinal: 1 }]
      },
      true
    );
    assert.equal(receipt.usageReceipt.protocol, 'responses');
    assert.deepEqual(
      [receipt.usageReceipt.input, receipt.usageReceipt.output, receipt.usageReceipt.total],
      [9, 5, 14]
    );
  }
  const guard =
    'data:text/javascript,' + encodeURIComponent('globalThis.fetch=()=>process.exit(92)');
  const cold = await exec(
    process.execPath,
    ['--import', guard, 'src/research-cli.mjs', 'run', 'report', ...route],
    {
      env: {
        OPEN_ETF_AGENT_RUNTIME_STORE: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
      }
    }
  );
  assert.equal(JSON.parse(cold.stdout).answer.sha256, worked.json.output.answer.sha256);
  assert.equal(JSON.parse(cold.stdout).answer.text, answer);
  assert.equal((await cli(['run', 'work', ...route])).json.run.status, 'completed');
  assert.equal(globalThis.fetch.mock.callCount(), 1);

  const privateRun = 'no-owner-hooks';
  assert.equal((await submit(f, privateRun, ['--manifest', 'none'], approvals)).code, 0);
  const result = await workResearchTask({
    projectDir: f.projectDir,
    runId: privateRun,
    apiKey: fakeKey,
    ownerMemoryRecall() {
      assert.fail('Owner recall is not part of the text-only profile');
    },
    ownerRecentContext() {
      assert.fail('Owner context is not part of the text-only profile');
    }
  });
  assert.equal(result.run.status, 'completed', result.run.snapshot.code);
  assert.equal(globalThis.fetch.mock.callCount(), 2);
});

test('CLI diagnoses upstream usage without changing the answers, replaying work, or copying the wire', async (t) => {
  assert.equal(Object.hasOwn(process.env, gateway.apiKeyEnv), false);
  const f = await workspace(t, config);
  let wireUsage;
  let posts = 0;
  const ignored = 'unrecognized-provider-payload-NEVER-EMIT';
  const fields = { input: 'missing', output: 'missing', total: 'missing' };
  const unknown = { input: null, output: null, total: null };
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(String(endpoint), gateway.endpoint);
    assert.equal(options.headers.authorization, 'Bearer ' + fakeKey);
    assert.equal(JSON.parse(options.body).stream, false);
    posts++;
    return Response.json({
      object: 'response',
      model: gateway.model,
      status: 'completed',
      unknown_root: ignored,
      output: [
        {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: answer }]
        }
      ],
      ...(wireUsage === undefined ? {} : { usage: wireUsage })
    });
  });
  process.env[gateway.apiKeyEnv] = fakeKey;
  t.after(() => delete process.env[gateway.apiKeyEnv]);

  const cases = [
    ['missing', undefined, fields, unknown],
    ['null', null, fields, unknown],
    ['non-object', [ignored], fields, unknown],
    [
      'object',
      { input_tokens: '9', output_tokens: null, total_tokens: 0, nested_unknown: ignored },
      { input: 'invalid', output: 'null', total: 'valid' },
      { ...unknown, total: 0 }
    ],
    [
      'object',
      { ...usage, output_tokens_details: { reasoning_tokens: 3 }, nested_unknown: ignored },
      { input: 'valid', output: 'valid', total: 'valid' },
      { input: 9, output: 5, total: 14 }
    ]
  ];
  for (const [index, [container, value, states, normalized]] of cases.entries()) {
    wireUsage = value;
    const runId = 'diagnose-usage-' + index;
    const submitted = await submit(f, runId, ['--manifest', 'none'], approvals);
    assert.equal(submitted.code, 0, submitted.err);
    const args = ['run', 'work', '--project', f.projectDir, '--run', runId, '--usage-diagnostics'];
    const worked = await cli(args);
    assert.equal(worked.code, 0, worked.err);
    assert.deepEqual(worked.json.usageDiagnostics, [
      {
        protocol: 'responses',
        stream: false,
        ordinal: 1,
        wire: { container, ...states },
        normalized
      }
    ]);
    assert.equal(worked.json.output.answer.text, answer);
    const raw = JSON.stringify(worked.json.usageDiagnostics);
    for (const forbidden of [ignored, fakeKey, answer, question])
      assert.ok(!raw.includes(forbidden));
    assert.equal(posts, index + 1);
    if (index === 0) {
      const reopened = await cli(args);
      assert.equal(reopened.code, 0, reopened.err);
      assert.deepEqual(reopened.json.usageDiagnostics, []);
      assert.equal(posts, 1);
    }
  }
});
