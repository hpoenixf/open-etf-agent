import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createResearchProject,
  readResearchReport,
  inspectResearchScheduledTask
} from '../src/research-project.mjs';
import { importProjectSources } from '../src/project-sources.mjs';
import { createNativeScheduledGenerator } from '../src/schedule-delivery/native.mjs';
import {
  databaseReady,
  fixture,
  create,
  confirm,
  definition
} from './fixtures/schedule-delivery-harness.mjs';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  'confirmed schedule generates through original Research Project and worker, then sends the exact persisted report',
  { skip: !databaseReady },
  async (t) => {
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'native-project');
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
    await writeFile(
      file,
      'SYNTHETIC disclosure: the example fund holds 12 units. This fixture is not market data.'
    );
    const source = await importProjectSources({ projectDir, files: [file] });
    let calls = 0;
    const gateway = {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        const read = results.find((r) => r.sourceId);
        if (!read)
          return {
            kind: 'calls',
            calls: [
              {
                id: 'read-source',
                name: 'read_page',
                arguments: { documentId: source.catalog.documents[0].id, page: 1 }
              }
            ],
            usage: null
          };
        if (!results.some((r) => r.path === 'report.md'))
          return {
            kind: 'calls',
            calls: [
              {
                id: 'save-report',
                name: 'save_report',
                arguments: {
                  text: '# Synthetic full report\n\nThe example fund holds 12 units.\n\nThis is a synthetic acceptance report.',
                  sourceIds: [read.sourceId]
                }
              }
            ],
            usage: null
          };
        return { kind: 'final', text: 'The complete report is saved.', usage: null };
      }
    };
    const native = createNativeScheduledGenerator({
      resolveProject: async () => ({
        projectDir,
        sourceManifestSha256: source.manifestSha256,
        expectedConfigSha256: project.configSha256
      }),
      resolveControls: async () => ({ gateway })
    });
    const s = f.service({ generator: native });
    const due = Date.now() + 800;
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
    const repeatDue = Date.now() + 400;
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
  { skip: !databaseReady },
  async (t) => {
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'cancel-native-project');
    await createResearchProject({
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
      calls = 0;
    const native = createNativeScheduledGenerator({
      resolveProject: async () => ({ projectDir, sourceManifestSha256: source.manifestSha256 }),
      resolveControls: async () => {
        await confirm(s, 'cancel-running', {
          operation: 'cancel',
          taskId: 'native-cancel',
          expectedRevision: 1
        });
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
    await create(s, 'native-cancel', {
      timing: { kind: 'once', at: new Date(due).toISOString() },
      maxLatenessMs: 10_000,
      emailEnabled: true
    });
    await delay(Math.max(0, due - Date.now() + 5));
    await s.tick();
    const [occurrence] = (await s.history('native-cancel')).occurrences;
    assert.equal(calls, 0);
    assert.equal(f.mail.length, 0);
    assert.equal(occurrence.cancelRequested, true);
    assert.equal(occurrence.generationCode, 'CANCELLED_BEFORE_GENERATION');
  }
);

test(
  'lost native preparation acknowledgement resolves by readback; cancellation retries after reopening',
  { skip: !databaseReady },
  async (t) => {
    const f = await fixture(t, { realClock: true }),
      projectDir = join(f.directory, 'native-preparation');
    await createResearchProject({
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
      resolveProject: async () => ({ projectDir, sourceManifestSha256: source.manifestSha256 })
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
