import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createResearchProject, readResearchReport } from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  confirmScheduledTask,
  listScheduledTasks,
  inspectScheduledTask,
  cancelScheduledTask,
  runDueScheduledTasks
} from '../src/schedule/tasks.mts';
async function setup() {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/scheduled-host-'));
  await createResearchProject({
    directory: root,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report', 'schedule']
    }
  });
  const file = join(root, 'source.md');
  await writeFile(file, 'SYNTHETIC service supports CSV.');
  const source = await importProjectSources({ projectDir: root, files: [file] });
  return { root, source, close: () => rm(root, { recursive: true, force: true }) };
}
function input(f, runId, delay = 600) {
  return {
    projectDir: f.root,
    runId,
    question: 'Read the synthetic source and save a cited report.',
    sourceManifestSha256: f.source.manifestSha256,
    confirmOnce: true,
    schedule: {
      scheduleId: 'once-' + runId,
      definitionRevision: 1,
      scheduledInstant: new Date(Date.now() + delay).toISOString(),
      timeZone: 'UTC',
      maxLatenessMs: 10000
    }
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('once registry uses original persisted occurrence and repeated wake never redispatches', async () => {
  const f = await setup();
  let calls = 0;
  try {
    const request = input(f, 'first');
    await confirmScheduledTask(request);
    assert.equal(calls, 0);
    assert.equal((await listScheduledTasks({ projectDir: f.root })).items.length, 1);
    const gateway = {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (!results.length)
          return {
            kind: 'calls',
            calls: [
              {
                id: 'read',
                name: 'read_page',
                arguments: { documentId: f.source.catalog.documents[0].id, page: 1 }
              }
            ],
            usage: null
          };
        if (!results.some((r) => r.path === 'report.md'))
          return {
            kind: 'calls',
            calls: [
              {
                id: 'save',
                name: 'save_report',
                arguments: { text: '# Synthetic\nCSV supported.', sourceIds: [results[0].sourceId] }
              }
            ],
            usage: null
          };
        return { kind: 'final', text: 'Saved.', usage: null };
      }
    };
    assert.equal((await runDueScheduledTasks({ projectDir: f.root, gateway })).attempted, 0);
    await sleep(Math.max(0, Date.parse(request.schedule.scheduledInstant) - Date.now() + 10));
    const first = await runDueScheduledTasks({ projectDir: f.root, gateway });
    assert.equal(first.attempted, 1);
    assert.equal(calls, 3);
    const cold = await inspectScheduledTask({ projectDir: f.root, runId: 'first' });
    assert.equal(cold.run.status, 'completed');
    assert.equal(cold.schedule.state, 'materialized');
    assert.match(
      (await readResearchReport({ projectDir: f.root, runId: 'first' })).report.text,
      /CSV/
    );
    assert.equal((await runDueScheduledTasks({ projectDir: f.root, gateway })).attempted, 0);
    assert.equal(calls, 3);
  } finally {
    await f.close();
  }
});
test('explicit confirmation, cancellation and Host abort remain zero dispatch', async () => {
  const f = await setup();
  try {
    const request = input(f, 'cancel');
    await assert.rejects(confirmScheduledTask({ ...request, confirmOnce: false }), {
      code: 'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED'
    });
    await confirmScheduledTask(request);
    await cancelScheduledTask({ projectDir: f.root, runId: 'cancel' });
    const host = new AbortController();
    host.abort();
    const result = await runDueScheduledTasks({ projectDir: f.root, hostSignal: host.signal });
    assert.equal(result.attempted, 0);
    assert.equal(
      (await inspectScheduledTask({ projectDir: f.root, runId: 'cancel' })).schedule.state,
      'cancelled'
    );
    await assert.rejects(runDueScheduledTasks({ projectDir: f.root, limit: 0 }), {
      code: 'SCHEDULE_INVALID_LIMIT'
    });
  } finally {
    await f.close();
  }
});
test('latest cancellation after async control resolution prevents materialization', async () => {
  const f = await setup();
  try {
    const request = input(f, 'race', 350);
    await confirmScheduledTask(request);
    await sleep(Math.max(0, Date.parse(request.schedule.scheduledInstant) - Date.now() + 10));
    let resolutions = 0;
    const result = await runDueScheduledTasks({
      projectDir: f.root,
      resolveControls: async () => {
        resolutions++;
        await cancelScheduledTask({ projectDir: f.root, runId: 'race' });
        return {
          gateway: {
            mode: 'fixture',
            next() {
              assert.fail('cancelled occurrence dispatched');
            }
          }
        };
      }
    });
    assert.equal(resolutions, 1);
    assert.equal(result.attempted, 0);
    assert.equal((await inspectScheduledTask({ projectDir: f.root, runId: 'race' })).run, null);
  } finally {
    await f.close();
  }
});
test('late wake and lateness during async preparation are decided by original Runtime without dispatch', async () => {
  const f = await setup();
  try {
    const request = input(f, 'late', 350);
    request.schedule.maxLatenessMs = 100;
    await confirmScheduledTask(request);
    await sleep(Math.max(0, Date.parse(request.schedule.scheduledInstant) - Date.now() + 5));
    const result = await runDueScheduledTasks({
      projectDir: f.root,
      resolveControls: async () => {
        await sleep(120);
        return {
          gateway: {
            mode: 'fixture',
            next() {
              assert.fail('expired occurrence dispatched');
            }
          }
        };
      }
    });
    assert.equal(result.attempted, 0);
    assert.equal(
      (await inspectScheduledTask({ projectDir: f.root, runId: 'late' })).schedule.state,
      'missed'
    );
    assert.equal((await runDueScheduledTasks({ projectDir: f.root })).attempted, 0);
  } finally {
    await f.close();
  }
});
test('duplicate confirmation preserves identity and rejects changed definition', async () => {
  const f = await setup();
  try {
    const request = input(f, 'identity', 1000);
    const a = await confirmScheduledTask(request),
      b = await confirmScheduledTask(request);
    assert.deepEqual(a.schedule.reference, b.schedule.reference);
    await assert.rejects(confirmScheduledTask({ ...request, question: 'Different question' }), {
      code: 'PROJECT_TASK_ALREADY_DEFINED'
    });
    assert.equal((await listScheduledTasks({ projectDir: f.root })).items.length, 1);
  } finally {
    await f.close();
  }
});
