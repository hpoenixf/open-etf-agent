import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createResearchProject,
  materializeResearchScheduledTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  confirmScheduledTask,
  inspectScheduledTask,
  runDueScheduledTasks
} from '../src/schedule/tasks.mts';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fixture(ids = ['once']) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/fresh-wake-'));
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report', 'schedule']
    }
  });
  const file = join(projectDir, 'source.md');
  await writeFile(file, 'SYNTHETIC original.');
  const source = await importProjectSources({ projectDir, files: [file] });
  const due = Date.now() + 500;
  for (const runId of ids)
    await confirmScheduledTask({
      projectDir,
      runId,
      question: 'Read and save.',
      sourceManifestSha256: source.manifestSha256,
      confirmOnce: true,
      schedule: {
        scheduleId: 'once-' + runId,
        definitionRevision: 1,
        scheduledInstant: new Date(due).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 10000
      }
    });
  await sleep(Math.max(0, due - Date.now() + 5));
  return { projectDir, close: () => rm(projectDir, { recursive: true, force: true }) };
}
test('fresh-only Worker entry cannot resume a Run materialized by a competing wake', async () => {
  const f = await fixture();
  let calls = 0;
  try {
    const original = await materializeResearchScheduledTask({
      projectDir: f.projectDir,
      runId: 'once'
    });
    assert.equal(original.state, 'materialized');
    await workResearchTask({
      projectDir: f.projectDir,
      runId: 'once',
      requireFreshSchedule: true,
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          return { kind: 'final', text: 'No new dispatch allowed.', usage: null };
        }
      }
    });
    assert.equal(calls, 0);
    assert.equal(
      (await inspectScheduledTask({ projectDir: f.projectDir, runId: 'once' })).run.snapshot.phase,
      'ready'
    );
  } finally {
    await f.close();
  }
});
test('interrupted model reservation stays unknown across cold wake without redispatch', async () => {
  const f = await fixture();
  const stop = new AbortController();
  let calls = 0;
  try {
    const result = await runDueScheduledTasks({
      projectDir: f.projectDir,
      hostSignal: stop.signal,
      gateway: {
        mode: 'fixture',
        async next({ signal }) {
          calls++;
          stop.abort();
          if (signal.aborted) throw signal.reason;
          await new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          );
        }
      }
    });
    assert.equal(result.interrupted, true);
    const before = await inspectScheduledTask({ projectDir: f.projectDir, runId: 'once' });
    assert.equal(before.run.snapshot.phase, 'model-reserved');
    assert.equal(before.run.rootUsage.model, 1);
    assert.equal(calls, 1);
    assert.equal(
      (
        await runDueScheduledTasks({
          projectDir: f.projectDir,
          gateway: {
            mode: 'fixture',
            next() {
              assert.fail('unknown cold wake dispatched');
            }
          }
        })
      ).attempted,
      0
    );
    const after = await inspectScheduledTask({ projectDir: f.projectDir, runId: 'once' });
    assert.equal(after.run.runId, before.run.runId);
    assert.deepEqual(after.run.rootUsage, before.run.rootUsage);
    const settled = await workResearchTask({
      projectDir: f.projectDir,
      runId: 'once',
      gateway: {
        mode: 'fixture',
        next() {
          assert.fail('unknown explicit resume dispatched');
        }
      }
    });
    assert.equal(settled.run.snapshot.code, 'MODEL_OUTCOME_UNKNOWN');
    assert.equal(settled.run.rootUsage.model, 1);
  } finally {
    await f.close();
  }
});
test('serial sweep limit leaves another confirmed task unmaterialized', async () => {
  const f = await fixture(['a', 'b']);
  let calls = 0;
  try {
    const result = await runDueScheduledTasks({
      projectDir: f.projectDir,
      limit: 1,
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          return { kind: 'final', text: 'Synthetic incomplete report.', usage: null };
        }
      }
    });
    assert.equal(result.attempted, 1);
    assert.equal(calls, 1);
    assert.equal(
      (await inspectScheduledTask({ projectDir: f.projectDir, runId: 'b' })).schedule.state,
      'confirmed'
    );
  } finally {
    await f.close();
  }
});
test('concurrent original materializations report freshness only to the inserting transaction', async () => {
  const { openSession } = await import('../src/session/owner.mts');
  const { confirmScheduledRun, materializeScheduledRun } =
    await import('../src/composition/runtime.mts');
  const { scheduleDemoOptions } = await import('../src/schedule-demo.mjs');
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/fresh-atomic-'));
  const due = Date.now();
  let now = due - 100;
  const store = await openSession({
    directory,
    profile: 'schedule-occurrence@1',
    clock: () => now
  });
  try {
    const options = await scheduleDemoOptions(store);
    const reference = (
      await confirmScheduledRun(options, {
        scheduleId: 'atomic-once',
        definitionRevision: 1,
        scheduledInstant: new Date(due).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 10000
      })
    ).reference;
    now = due;
    const results = await Promise.all([
      materializeScheduledRun(options, reference, { reportFresh: true }),
      materializeScheduledRun(options, reference, { reportFresh: true })
    ]);
    assert.equal(results.filter((r) => r.materializedNow === true).length, 1);
    assert.equal(results[0].runId, results[1].runId);
    const old = await materializeScheduledRun(options, reference);
    assert.equal(Object.hasOwn(old, 'materializedNow'), false);
    assert.equal(old.run.snapshot.phase, 'ready');
    assert.deepEqual(old.run.rootUsage, { model: 0, tool: 0 });
    assert.throws(() => materializeScheduledRun(options, reference, { reportFresh: 'yes' }), {
      code: 'INVALID_SCHEDULE_OBSERVATION'
    });
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});
