import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { importUploadedPdf, loadProjectSources } from '../src/research-project/sources.mts';
import {
  createResearchProject,
  inspectResearchCapacity,
  inspectResearchProject,
  inspectResearchRequests,
  inspectResearchTask,
  readResearchOutput,
  submitResearchTask,
  updateResearchProject,
  workResearchTask
} from '../src/research-project/project.mts';

const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const exec = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const question = '核对合成 PDF 的物理第 3 页，只依据原文出一份报告。';
const authorization = { providerApproved: true, dataApproved: true, costApproved: true };
const chat = {
  mode: 'live',
  provider: 'synthetic-chat-completions',
  protocol: 'chat-completions',
  endpoint: 'https://research-adapter.invalid/v1/chat/completions',
  model: 'synthetic-chat-model',
  apiKeyEnv: 'OPEN_ETF_ADAPTER_FIXTURE_CHAT'
};
const responses = {
  mode: 'live',
  provider: 'openai-direct',
  protocol: 'responses',
  endpoint: 'https://api.openai.com/v1/responses',
  model: 'gpt-6.1-terra',
  apiKeyEnv: 'ETF_OPENAI_API_KEY',
  maxOutputTokens: 1024
};
const key = (gateway) => 'synthetic-credential-' + gateway.protocol;
const usage = { prompt_tokens: 41, completion_tokens: 9, total_tokens: 50 };
const fixture = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url)));
const document = fixture.documents.text;
const pdf = Buffer.from(document.base64, 'base64');
const providerGuard =
  'data:text/javascript,' +
  encodeURIComponent('globalThis.fetch=()=>process.exit(92);Atomics.wait=()=>process.exit(91)');

function answer(gateway, action) {
  if (gateway.protocol === 'responses') {
    return Response.json({
      object: 'response',
      model: gateway.model,
      status: 'completed',
      output:
        typeof action === 'string'
          ? [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: action }]
              }
            ]
          : [
              {
                type: 'function_call',
                call_id: 'call_' + action.name,
                name: action.name,
                arguments: JSON.stringify(action.args),
                status: 'completed'
              }
            ],
      usage: {
        input_tokens: usage.prompt_tokens,
        output_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens
      }
    });
  }
  return Response.json({
    choices: [
      typeof action === 'string'
        ? { finish_reason: 'stop', message: { role: 'assistant', content: action } }
        : {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  id: 'call_' + action.name,
                  type: 'function',
                  function: { name: action.name, arguments: JSON.stringify(action.args) }
                }
              ]
            }
          }
    ],
    usage
  });
}

test(
  'operator CAS switches the primary protocol for new source-bound Research runs and rolls back without moving old calls',
  { skip: !url && 'requires a disposable native PostgreSQL role', timeout: 60000 },
  async (t) => {
    const dsn = new URL(url);
    assert.ok(['postgres:', 'postgresql:'].includes(dsn.protocol));
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dsn.hostname));
    const guard = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
    await guard.connect();
    try {
      const {
        rows: [role]
      } = await guard.query(`
        SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
          OR has_database_privilege(current_user,current_database(),'CREATE')
          OR has_schema_privilege(current_user,'open_etf_runtime','CREATE') AS privileged
        FROM pg_roles WHERE rolname=current_user`);
      assert.equal(role.privileged, false);
    } finally {
      await guard.end();
    }
    const environment = {
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: url
    };
    const originalEnv = Object.fromEntries(
      Object.keys(environment).map((name) => [name, process.env[name]])
    );
    Object.assign(process.env, environment);
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/protocol-primary-swap-'));
    t.after(async () => {
      for (const [name, saved] of Object.entries(originalEnv)) {
        if (saved === undefined) delete process.env[name];
        else process.env[name] = saved;
      }
      await rm(projectDir, { recursive: true, force: true });
    });
    t.mock.method(globalThis, 'fetch', () => assert.fail('no external fetch is allowed'));
    const config = {
      schemaVersion: 'research-project@1',
      capabilities: ['pdf', 'report'],
      limits: { model: 3, tool: 2 },
      contextBytes: 64 * 1024
    };
    const configA = { ...config, gateway: chat };
    const configB = { ...config, gateway: responses };
    const project = await createResearchProject({ directory: projectDir, config: configA });
    assert.equal(project.persistence, 'postgres@1');
    const attach = await importUploadedPdf({
      projectDir,
      bytes: pdf,
      name: 'protocol-fixture.pdf'
    });
    assert.equal(attach.pages, 3);
    const sourceManifestSha256 = attach.id;
    const sourceBinding = { projectDir, manifestSha256: sourceManifestSha256 };
    const originalSource = await loadProjectSources(sourceBinding);
    assert.equal(originalSource.pdfSnapshot.originalSha256, document.sha256);
    assert.deepEqual(Buffer.from(originalSource.pdfSnapshot.originalBase64, 'base64'), pdf);
    const dispatches = [];

    async function runWith(gateway, runId, expectedConfigSha256) {
      const binding = { projectDir, runId };
      const effective = await inspectResearchProject({ projectDir });
      assert.equal(effective.configSha256, expectedConfigSha256);
      assert.deepEqual(effective.config.gateway, gateway);
      const requests = [];
      const observedUsage = [];
      await submitResearchTask({
        ...binding,
        expectedConfigSha256,
        question,
        sourceManifestSha256,
        authorization
      });
      const worked = await workResearchTask({
        ...binding,
        apiKey: key(gateway),
        observeGuiRun(fact) {
          if (fact.status === 'responded') observedUsage.push(fact.usage);
        },
        async fetchImpl(endpoint, options, reservation) {
          assert.equal(String(endpoint), gateway.endpoint);
          assert.equal(options.method, 'POST');
          assert.equal(options.headers.authorization, 'Bearer ' + key(gateway));
          const wire = JSON.parse(options.body);
          assert.equal(wire.model, gateway.model);
          const native = gateway.protocol === 'responses';
          assert.equal(Object.hasOwn(wire, 'input'), native);
          assert.equal(Object.hasOwn(wire, 'messages'), !native);
          if (native) {
            assert.equal(wire.store, false);
            assert.equal(wire.stream, false);
            assert.equal(wire.max_output_tokens, gateway.maxOutputTokens);
            assert.equal(options.redirect, 'error');
          }
          const messages = native ? wire.input : wire.messages;
          const tools = wire.tools.map((raw) => {
            const f = native ? raw : raw.function;
            return { name: f.name, description: f.description, parameters: f.parameters };
          });
          const prompts = messages
            .filter((m) => m.role === 'user' || m.role === 'system')
            .map(({ role, content }) => ({ role, content }));
          assert.ok(prompts.some(({ content }) => content.includes(question)));
          const outputs = native
            ? messages.filter((m) => m.type === 'function_call_output')
            : messages.filter((m) => m.role === 'tool');
          const values = outputs.map((m) => JSON.parse(native ? m.output : m.content).value);
          const original = values[0] ?? null;
          assert.equal(reservation.runId, runId);
          assert.equal(reservation.role, 'main');
          assert.equal(reservation.modelOrdinal, requests.length + 1);
          assert.equal(outputs.length, requests.length);
          requests.push({ tools, prompts, original, reportSha256: values[1]?.sha256 ?? null });
          dispatches.push([gateway.protocol, runId, reservation.modelOrdinal]);
          if (!values.length) return answer(gateway, { name: 'read_pdf_page', args: { page: 3 } });
          assert.equal(original.page, 3);
          assert.match(original.text, /Physical page three/);
          if (values.length === 1)
            return answer(gateway, {
              name: 'save_report',
              args: {
                text: '# 合成 PDF 核对报告\n\n' + original.text.trim() + ' [1]',
                sourceIds: [original.sourceId]
              }
            });
          return answer(gateway, '已按原文第 3 页保存报告。');
        }
      });
      assert.equal(worked.run.status, 'completed', worked.run.snapshot.code);
      assert.deepEqual(worked.run.rootUsage, { model: 3, tool: 2 });
      assert.deepEqual(observedUsage, [usage, usage, usage]);
      const task = await inspectResearchTask(binding);
      assert.equal(task.definition.question, question);
      assert.equal(task.definition.sourceManifestSha256, sourceManifestSha256);
      assert.deepEqual(task.definition.authorization, authorization);
      assert.deepEqual(task.definition.config, effective.config);
      const report = await readResearchOutput(binding);
      assert.equal(report.publicationStatus, 'published');
      assert.equal(digest(report.report.text), report.report.sha256);
      assert.equal(report.revision.sources[0].page, 3);
      assert.equal(report.revision.sources[0].pdf.originalSha256, document.sha256);
      const ledger = await inspectResearchCapacity(binding);
      assert.deepEqual(
        ledger.requests.map((r) => [r.modelOrdinal, r.state, r.fallbackModel]),
        [
          [1, 'completed', undefined],
          [2, 'completed', undefined],
          [3, 'completed', undefined]
        ]
      );
      assert.equal(new Set(ledger.requests.map((r) => r.inputHash)).size, 3);
      const receipts = await inspectResearchRequests(
        {
          ...binding,
          reservations: [1, 2, 3].map((modelOrdinal) => ({ rootId: runId, modelOrdinal }))
        },
        true
      );
      for (const { usageReceipt } of receipts) {
        assert.equal(usageReceipt.protocol, gateway.protocol);
        assert.deepEqual(
          [usageReceipt.input, usageReceipt.output, usageReceipt.total],
          [41, 9, 50]
        );
      }
      assert.ok(ledger.requests.every((r) => !('usageReceipt' in r)));
      return { binding, report, task, ledger, requests, observedUsage };
    }

    const old = await runWith(chat, 'chat-original', project.configSha256);
    // The current Responses primary is source-bound Research, not a general
    // Daily/Schedule model override. Invalid config must not move the pointer.
    await assert.rejects(
      updateResearchProject({
        projectDir,
        config: { ...configB, capabilities: ['pdf', 'report', 'schedule'] },
        expectedConfigSha256: project.configSha256
      }),
      { code: 'PROJECT_OPENAI_RESPONSES_CONFIG' }
    );
    assert.deepEqual(await inspectResearchProject({ projectDir }), project);
    const switched = await updateResearchProject({
      projectDir,
      config: configB,
      expectedConfigSha256: project.configSha256
    });
    assert.equal(switched.projectId, project.projectId);
    assert.notEqual(switched.configSha256, project.configSha256);
    await assert.rejects(
      updateResearchProject({
        projectDir,
        config: configA,
        expectedConfigSha256: project.configSha256
      }),
      { code: 'PROJECT_CONFIG_CONFLICT' }
    );
    assert.deepEqual(await inspectResearchProject({ projectDir }), switched);
    const next = await runWith(responses, 'responses-new', switched.configSha256);
    const cold = async (previous) => {
      const args = ['--no-experimental-sqlite', '--import', providerGuard, 'src/research-cli.mjs'];
      const read = async (command) => {
        const { stdout } = await exec(
          process.execPath,
          [...args, ...command, '--project', projectDir, '--run', previous.binding.runId],
          { env: environment, encoding: 'utf8', timeout: 12000 }
        );
        return JSON.parse(stdout);
      };
      assert.deepEqual(await read(['report', 'inspect']), previous.report);
      assert.deepEqual(await read(['capacity', 'inspect']), previous.ledger);
      assert.deepEqual(await inspectResearchTask(previous.binding), previous.task);
    };
    await cold(old);
    const rolledBack = await updateResearchProject({
      projectDir,
      config: configA,
      expectedConfigSha256: switched.configSha256
    });
    assert.deepEqual(rolledBack, project);
    const rerouted = await runWith(chat, 'chat-after-rollback', rolledBack.configSha256);
    await cold(old);
    await cold(next);
    for (const prior of [old, next, rerouted]) {
      const already = await workResearchTask({
        ...prior.binding,
        apiKey: key(prior.task.definition.config.gateway),
        fetchImpl: () => assert.fail('completed Run must not dispatch')
      });
      assert.equal(already.run.status, 'completed');
      assert.deepEqual(await readResearchOutput(prior.binding), prior.report);
      assert.deepEqual(await inspectResearchCapacity(prior.binding), prior.ledger);
    }
    for (const alternate of [next, rerouted]) {
      assert.deepEqual(alternate.requests, old.requests);
      assert.deepEqual(alternate.observedUsage, old.observedUsage);
      assert.deepEqual(alternate.report.report, old.report.report);
      assert.deepEqual(alternate.report.revision.sources, old.report.revision.sources);
    }
    assert.deepEqual(
      dispatches,
      [old, next, rerouted].flatMap(({ task, binding }) =>
        [1, 2, 3].map((i) => [task.definition.config.gateway.protocol, binding.runId, i])
      )
    );
    assert.deepEqual(await loadProjectSources(sourceBinding), originalSource);
    assert.deepEqual(
      (await readdir(projectDir, { recursive: true })).filter((f) =>
        /\.(?:sqlite3?|db)(?:-wal|-shm)?$/.test(f)
      ),
      []
    );
  }
);
