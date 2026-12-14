import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createResearchProject,
  readResearchReport,
  inspectResearchScheduledTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { createNativeScheduledGenerator } from '../src/schedule-delivery/native.mjs';
import { databaseReady, fixture, create, confirm } from './fixtures/schedule-delivery-harness.mjs';
// The queue suites use randomized schemas; the Project uses the independently
// provisioned restricted runtime connection from the PostgreSQL harness.
const postgresReady = Boolean(databaseReady && process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL);
function usePG(t) {
  const existing = process.env.OPEN_ETF_AGENT_RUNTIME_STORE;
  process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
  t.after(() => {
    if (existing === undefined) delete process.env.OPEN_ETF_AGENT_RUNTIME_STORE;
    else process.env.OPEN_ETF_AGENT_RUNTIME_STORE = existing;
  });
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  'confirmed schedule generates through original Research Project and worker, then sends the exact persisted report',
  { skip: !postgresReady },
  async (t) => {
    usePG(t);
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'native-project');
    const endpoint = 'https://native-repeat.invalid/v1/chat/completions';
    const project = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'live',
          provider: 'synthetic',
          endpoint,
          apiKeyEnv: 'UNIT_TEST_SCHEDULED_DELIVERY_KEY',
          protocol: 'chat-completions',
          model: 'synthetic'
        },
        capabilities: ['report', 'schedule']
      }
    });
    const file = join(projectDir, 'source.md');
    await writeFile(
      file,
      'SYNTHETIC disclosure: the example fund holds 12 units. This fixture is not market data.'
    );
    const source = await importProjectSources({ projectDir, files: [file] });
    let calls = 0;
    const tool = (id, name, args) =>
      Response.json({
        choices: [
          {
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  id,
                  type: 'function',
                  function: {
                    name,
                    arguments: JSON.stringify(args)
                  }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ]
      });
    const controls = {
      apiKey: 'synthetic-only',
      async fetchImpl(url, request) {
        assert.equal(String(url), endpoint);
        assert.equal(request.method, 'POST');
        const { messages, model } = JSON.parse(request.body);
        assert.equal(model, 'synthetic');
        calls++;
        const results = messages
          .filter((m) => m.role === 'tool')
          .map((m) => JSON.parse(m.content).value);
        const evidence = results.find((result) => result.sourceId);
        if (!evidence)
          return tool('read-source', 'read_page', {
            documentId: source.catalog.documents[0].id,
            page: 1
          });
        if (!results.some((result) => result.path === 'report.md'))
          return tool('save-report', 'save_report', {
            text: '# Synthetic full report\n\nThe example fund holds 12 units.\n\nThis is a synthetic acceptance report.',
            sourceIds: [evidence.sourceId]
          });
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'The complete report is saved.' },
              finish_reason: 'stop'
            }
          ]
        });
      }
    };
    const native = createNativeScheduledGenerator({
      project: { workspaceId: f.workspaceId, projectDir, projectId: project.projectId },
      resolveProject: async () => ({
        sourceManifestSha256: source.manifestSha256,
        expectedConfigSha256: project.configSha256,
        authorization: { providerApproved: true, dataApproved: true, costApproved: true }
      }),
      resolveControls: async () => controls
    });
    const s = f.service({ generator: native });
    const due = Date.now() + 2000;
    await create(s, 'native', {
      timing: { kind: 'once', at: new Date(due).toISOString() },
      maxLatenessMs: 10_000,
      emailEnabled: true
    });
    assert.equal((await s.tick()).generated.length, 0);
    assert.equal(calls, 0);
    await delay(Math.max(0, due - Date.now() + 5));
    const result = await s.tick();
    assert.equal(result.generated[0].status, 'generated');
    assert.equal(calls, 3);
    const [occurrence] = (await s.history('native')).occurrences;
    const nativeReport = await readResearchReport({ projectDir, runId: occurrence.runId });
    assert.equal(occurrence.report.text, nativeReport.report.text);
    assert.equal(occurrence.report.sha256, nativeReport.report.sha256);
    assert.equal(f.mail.length, 1);
    assert.equal(f.mail[0].text, nativeReport.report.text);
    assert.equal(
      (await inspectResearchScheduledTask({ projectDir, runId: occurrence.runId })).run.status,
      'completed'
    );
    assert.deepEqual(
      (await native.inspect({ ...occurrence, workspaceId: f.workspaceId })).report,
      occurrence.report
    );
    await f.service({ generator: native }).tick();
    assert.equal(calls, 3);
    assert.equal(f.mail.length, 1);
    const repeatDue = Date.now() + 1000;
    await create(s, 'repeat', {
      timing: { kind: 'interval', everyMinutes: 1, firstAt: new Date(repeatDue).toISOString() },
      maxLatenessMs: 10_000
    });
    const [prepared] = (await s.history('repeat')).occurrences;
    assert.equal(prepared.status, 'scheduled');
    assert.equal(prepared.preparation.status, 'prepared');
    assert.equal(
      (await inspectResearchScheduledTask({ projectDir, runId: prepared.runId })).schedule.state,
      'confirmed'
    );
    await delay(Math.max(0, repeatDue - Date.now() + 5));
    await s.tick();
    assert.equal(calls, 6);
    const repeatHistory = (await s.history('repeat')).occurrences;
    assert.deepEqual(
      repeatHistory.map((x) => x.status),
      ['generated', 'scheduled']
    );
    assert.equal(repeatHistory[1].due, repeatDue + 60_000);
    assert.equal(repeatHistory[1].preparation.status, 'prepared');
    assert.equal(
      (await inspectResearchScheduledTask({ projectDir, runId: repeatHistory[1].runId })).schedule
        .state,
      'confirmed'
    );
    assert.equal(f.mail.length, 1);
  }
);

test(
  'native host control resolution observes cancellation before the original worker is dispatched',
  { skip: !postgresReady },
  async (t) => {
    usePG(t);
    // Freeze just the wall clock: the real Project must confirm before its
    // deadline, even when PostgreSQL takes more than the chosen test interval.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'cancel-native-project');
    const project = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'fixture',
          provider: 'synthetic',
          protocol: 'fixture@1',
          model: 'synthetic'
        },
        capabilities: ['report', 'schedule']
      }
    });
    const file = join(projectDir, 'source.md');
    await writeFile(file, 'SYNTHETIC cancellation input.');
    const source = await importProjectSources({ projectDir, files: [file] });
    let s,
      controlsEntered = 0,
      calls = 0;
    const native = createNativeScheduledGenerator({
      project: { workspaceId: f.workspaceId, projectDir, projectId: project.projectId },
      resolveProject: async () => ({ sourceManifestSha256: source.manifestSha256 }),
      resolveControls: async () => {
        controlsEntered++;
        const cancelled = await confirm(s, 'cancel-running', {
          operation: 'cancel',
          taskId: 'native-cancel',
          expectedRevision: 1
        });
        assert.equal(cancelled.result.state, 'executed');
        return {
          gateway: {
            mode: 'fixture',
            async next() {
              calls++;
              assert.fail('Cancelled native generation dispatched');
            }
          }
        };
      }
    });
    s = f.service({ generator: native });
    const due = Date.now() + 400;
    const created = await create(s, 'native-cancel', {
      timing: { kind: 'once', at: new Date(due).toISOString() },
      maxLatenessMs: 10_000,
      emailEnabled: true
    });
    assert.equal(created.result.state, 'executed');
    const [prepared] = (await s.history('native-cancel')).occurrences;
    assert.equal(prepared.preparation.status, 'prepared', prepared.preparation.code);
    assert.equal(prepared.due, due);
    t.mock.timers.setTime(due + 5);
    await s.tick();
    const [occurrence] = (await s.history('native-cancel')).occurrences;
    assert.equal(controlsEntered, 1);
    assert.equal(occurrence.runId, prepared.runId);
    assert.equal(calls, 0);
    assert.equal(f.mail.length, 0);
    assert.equal(occurrence.cancelRequested, true);
    assert.equal(occurrence.generationCode, 'CANCELLED_BEFORE_GENERATION');
    const original = await inspectResearchScheduledTask({ projectDir, runId: occurrence.runId });
    assert.equal(original.schedule.state, 'cancelled');
  }
);

test(
  'lost native preparation acknowledgement resolves by readback; cancellation retries after reopening',
  { skip: !postgresReady },
  async (t) => {
    usePG(t);
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'native-preparation');
    const project = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'fixture',
          provider: 'synthetic',
          protocol: 'fixture@1',
          model: 'synthetic'
        },
        capabilities: ['report', 'schedule']
      }
    });
    const file = join(projectDir, 'source.md');
    await writeFile(file, 'SYNTHETIC native preparation recovery.');
    const source = await importProjectSources({ projectDir, files: [file] });
    const native = createNativeScheduledGenerator({
      project: { workspaceId: f.workspaceId, projectDir, projectId: project.projectId },
      resolveProject: async () => ({ sourceManifestSha256: source.manifestSha256 })
    });
    let preparations = 0,
      cancellations = 0;
    const flaky = {
      ...native,
      async prepare(item) {
        preparations++;
        await native.prepare(item);
        throw new Error('lost local native acknowledgement');
      },
      async cancel(item) {
        cancellations++;
        if (cancellations === 1)
          throw new Error('native cancellation store temporarily unavailable');
        return native.cancel(item);
      }
    };
    const s = f.service({ generator: flaky });
    await create(s, 'native-future', { timing: { kind: 'relative', amount: 30, unit: 'minute' } });
    let [occurrence] = (await s.history('native-future')).occurrences;
    assert.equal(occurrence.preparation.status, 'unknown');
    await f.service({ generator: flaky }).tick();
    [occurrence] = (await s.history('native-future')).occurrences;
    assert.equal(occurrence.preparation.status, 'prepared');
    assert.equal(preparations, 1);
    await confirm(s, 'cancel-native-future', {
      operation: 'cancel',
      taskId: 'native-future',
      expectedRevision: 1
    });
    assert.equal(
      (await inspectResearchScheduledTask({ projectDir, runId: occurrence.runId })).schedule.state,
      'confirmed'
    );
    assert.equal(
      (await s.history('native-future')).occurrences[0].preparation.cancelStatus,
      'unknown'
    );
    await f.service({ generator: flaky }).tick();
    assert.equal(
      (await inspectResearchScheduledTask({ projectDir, runId: occurrence.runId })).schedule.state,
      'cancelled'
    );
    assert.equal(
      (await s.history('native-future')).occurrences[0].preparation.cancelStatus,
      'cancelled'
    );
    assert.equal(preparations, 1);
    assert.equal(cancellations, 2);
    assert.equal(f.mail.length, 0);
  }
);
