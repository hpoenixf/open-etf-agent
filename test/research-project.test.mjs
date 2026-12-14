import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  readResearchReport,
  applyProjectMemoryIntent,
  validateResearchConfig
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { taskTimeMessage } from '../src/runtime/temporal.mts';
const cfg = (caps) => ({
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'public-app' },
  capabilities: ['report', ...caps]
});
const call = (id, name, args) => ({
  kind: 'calls',
  calls: [{ id, name, arguments: args }],
  usage: null
});
const done = (text) => ({ kind: 'final', text, usage: null });
async function setup(caps = []) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/public-project-'));
  await createResearchProject({ directory: root, config: cfg(caps) });
  const source = join(root, 'selected.md');
  await writeFile(source, 'SYNTHETIC original service offers CSV and Markdown export.\n');
  const bundle = await importProjectSources({ projectDir: root, files: [source] });
  return {
    root,
    bundle,
    doc: bundle.catalog.documents[0].id,
    close: () => rm(root, { recursive: true, force: true })
  };
}
test('A36 research task-time JSON survives Project definition and Worker reconstruction', async () => {
  const f = await setup(['task-time']);
  try {
    const calendar = {
      schemaVersion: 'venue-calendar-input@1',
      venue: 'SYNTH',
      timeZone: 'America/New_York',
      revision: 'project-r1',
      coverage: { from: '2026-03-09', through: '2026-03-09' },
      rows: [
        {
          date: '2026-03-09',
          status: 'open',
          open: '2026-03-09T09:30:00.000-04:00',
          close: '2026-03-09T13:00:00.000-04:00'
        }
      ]
    };
    const time = {
      anchorInstant: '2026-03-09T17:00:00.000Z',
      timeZone: 'UTC',
      marketCalendar: calendar
    };
    await submitResearchTask({
      projectDir: f.root,
      runId: 'calendar',
      question: 'Compare dates and session.',
      sourceManifestSha256: f.bundle.manifestSha256,
      taskTime: time
    });
    const saved = await inspectResearchTask({ projectDir: f.root, runId: 'calendar' });
    assert.equal(saved.definition.taskTime.tradingCalendar.sessionDate, '2026-03-09');
    let seen = false;
    const gateway = {
      mode: 'fixture',
      async next({ messages }) {
        assert.deepEqual(messages[1], taskTimeMessage(saved.definition.taskTime));
        assert.doesNotMatch(messages[1].content, /'rows'/);
        seen = true;
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (!results.some((r) => r?.sourceId))
          return call('read', 'read_page', { documentId: f.doc, page: 1 });
        if (!results.some((r) => r?.path === 'report.md'))
          return call('save', 'save_report', {
            text: '# Calendar fixture\nSynthetic report.',
            sourceIds: [results.find((r) => r?.sourceId).sourceId]
          });
        return done('Completed.');
      }
    };
    const result = await workResearchTask({ projectDir: f.root, runId: 'calendar', gateway });
    assert.equal(result.run.status, 'completed', JSON.stringify(result.run.snapshot));
    assert.equal(seen, true);
  } finally {
    await f.close();
  }
});
test('public application submit, original Worker stop/reopen, report and terminal replay', async () => {
  const f = await setup();
  let calls = 0;
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      calls++;
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
      assert.ok(results.every((r) => r.status === 'succeeded'));
      const source = results.find((r) => r.value?.sourceId);
      if (!source) return call('read', 'read_page', { documentId: f.doc, page: 1 });
      if (!results.some((r) => r.value?.path === 'report.md'))
        return call('report', 'save_report', {
          text: '# Synthetic service\nCSV and Markdown export.',
          sourceIds: [source.value.sourceId]
        });
      return done('Report saved.');
    }
  };
  try {
    const saved = await submitResearchTask({
      projectDir: f.root,
      runId: 'first',
      question: 'What formats are offered? Cite the original.',
      sourceManifestSha256: f.bundle.manifestSha256
    });
    assert.equal(saved.status, 'active');
    assert.equal(calls, 0);
    const stop = new AbortController();
    const paused = await workResearchTask({
      projectDir: f.root,
      runId: 'first',
      gateway,
      hostSignal: stop.signal,
      onCheckpoint({ phase }) {
        if (phase === 'result-consumed') stop.abort();
      }
    });
    assert.equal(paused.workerStatus, 'interrupted');
    const result = await workResearchTask({ projectDir: f.root, runId: 'first', gateway });
    assert.equal(result.run.status, 'completed', result.run.snapshot.code);
    const report = await readResearchReport({ projectDir: f.root, runId: 'first' });
    assert.match(report.report.text, /CSV and Markdown/);
    assert.equal(report.revision.sources[0].documentId, f.doc);
    const n = calls;
    await workResearchTask({ projectDir: f.root, runId: 'first', gateway });
    assert.equal(calls, n);
    const read = await inspectResearchTask({ projectDir: f.root, runId: 'first' });
    assert.equal(read.run.runId, 'first');
  } finally {
    await f.close();
  }
});
test('public app composes explicit Memory, actual Child, Worker and original report', async () => {
  const f = await setup(['memory', 'child']);
  let calls = 0;
  try {
    await applyProjectMemoryIntent({
      projectDir: f.root,
      operation: 'save',
      text: 'Prefer concise synthetic comparisons.',
      intentId: 'save-preference',
      explicit: true
    });
    await submitResearchTask({
      projectDir: f.root,
      runId: 'combined',
      question: 'Use my preference and ask a narrow specialist to check available formats.',
      sourceManifestSha256: f.bundle.manifestSha256
    });
    const gateway = {
      mode: 'fixture',
      async next({ messages, reservation }) {
        calls++;
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
        assert.ok(results.every((r) => r.status === 'succeeded'));
        if (reservation.runId !== 'combined') {
          if (!results.length)
            return call('child-read', 'read_page', { documentId: f.doc, page: 1 });
          return done('Original confirms CSV and Markdown.');
        }
        if (!results.some((r) => r.value?.kind === 'memory-search-results'))
          return call('memory', 'memory_search', { query: 'concise' });
        if (!results.some((r) => r.value?.child))
          return call('child', 'source_check', { question: 'Check the supported export formats.' });
        if (!results.some((r) => r.value?.path === 'report.md')) {
          const h = results.find((r) => r.value?.child).value;
          return call('report', 'save_report', {
            text: '# Synthetic comparison\nCSV and Markdown are supported.',
            sourceIds: h.sources.map((s) => s.sourceId)
          });
        }
        return done('Report saved.');
      }
    };
    const result = await workResearchTask({ projectDir: f.root, runId: 'combined', gateway });
    assert.equal(result.run.status, 'completed', JSON.stringify(result.run.snapshot));
    assert.ok(calls >= 5);
    assert.match(
      (await readResearchReport({ projectDir: f.root, runId: 'combined' })).report.text,
      /Markdown/
    );
  } finally {
    await f.close();
  }
});
test('explicit data approval precedes live submission and unsupported combinations fail closed', async () => {
  assert.throws(
    () => validateResearchConfig(cfg(['response', 'schedule'])),
    (e) => e.code === 'PROJECT_RESPONSE_SCHEDULE_UNSUPPORTED'
  );
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/project-grant-'));
  try {
    await createResearchProject({
      directory: root,
      config: {
        ...cfg([]),
        gateway: {
          mode: 'live',
          provider: 'example',
          protocol: 'chat-completions',
          model: 'declared',
          endpoint: 'https://example.invalid/v1/chat/completions',
          apiKeyEnv: 'RESEARCH_API_KEY'
        }
      }
    });
    await assert.rejects(
      submitResearchTask({
        projectDir: root,
        runId: 'unsafe',
        question: 'q',
        sourceManifestSha256: 'a'.repeat(64)
      }),
      (e) => e.code === 'PROJECT_LIVE_APPROVAL_REQUIRED'
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('public schedule confirmation is zero-dispatch and explicit wake uses original occurrence', async (t) => {
  const f = await setup(['schedule']);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let calls = 0;
  try {
    const schedule = {
      scheduleId: 'public-wake',
      definitionRevision: 1,
      scheduledInstant: new Date(Date.now() + 200).toISOString(),
      timeZone: 'UTC',
      maxLatenessMs: 10000
    };
    await submitResearchTask({
      projectDir: f.root,
      runId: 'wake',
      question: 'Describe the source and save a report when due.',
      sourceManifestSha256: f.bundle.manifestSha256,
      schedule
    });
    const gateway = {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        const r = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (!r.length) return call('read', 'read_page', { documentId: f.doc, page: 1 });
        if (!r.some((v) => v.path === 'report.md'))
          return call('save', 'save_report', {
            text: '# Scheduled synthetic report',
            sourceIds: [r[0].sourceId]
          });
        return done('done');
      }
    };
    const pre = await workResearchTask({ projectDir: f.root, runId: 'wake', gateway });
    assert.equal(pre.state, 'not-due');
    assert.equal(calls, 0);
    t.mock.timers.tick(230);
    const result = await workResearchTask({ projectDir: f.root, runId: 'wake', gateway });
    assert.equal(result.run.status, 'completed', JSON.stringify(result));
    assert.equal(calls, 3);
  } finally {
    await f.close();
  }
});

test('A36 scheduled research explicitly rejects calendar opt-in', async () => {
  const f = await setup(['schedule', 'task-time']);
  try {
    const calendar = {
      schemaVersion: 'venue-calendar-input@1',
      venue: 'SYNTH',
      timeZone: 'UTC',
      revision: 'r1',
      coverage: { from: '2026-03-09', through: '2026-03-09' },
      rows: []
    };
    await assert.rejects(
      submitResearchTask({
        projectDir: f.root,
        runId: 'scheduled-calendar',
        question: 'Check market session.',
        sourceManifestSha256: f.bundle.manifestSha256,
        taskTime: { timeZone: 'UTC', marketCalendar: calendar },
        schedule: {
          scheduleId: 'calendar-schedule',
          definitionRevision: 1,
          scheduledInstant: new Date(Date.now() + 60000).toISOString(),
          timeZone: 'UTC',
          maxLatenessMs: 1000
        }
      }),
      (e) => e.code === 'PROJECT_SCHEDULE_TASK_TIME_UNSUPPORTED'
    );
  } finally {
    await f.close();
  }
});

test('selected Skill reaches the model context without menu or depth substitution', async () => {
  const f = await setup();
  try {
    await submitResearchTask({
      projectDir: f.root,
      runId: 'manual-skill',
      question: 'What formats does this source offer?',
      sourceManifestSha256: f.bundle.manifestSha256,
      skillId: 'long-horizon-analysis'
    });
    const gateway = {
      mode: 'fixture',
      async next({ messages, tools }) {
        const body = messages
          .filter((x) => x.role === 'user')
          .map((x) => x.content)
          .join('\n');
        assert.match(body, /User-selected research Skill: long-horizon-analysis/);
        assert.match(body, /Portfolio resilience/);
        assert.doesNotMatch(body, /Hotspot interpretation/);
        assert.equal(
          tools.some((x) => x.name === 'read_research_skill'),
          false
        );
        const results = messages.filter((x) => x.role === 'tool').map((x) => x.result.value);
        const source = results.find((x) => x?.sourceId);
        if (!source) return call('read-skill-source', 'read_page', { documentId: f.doc, page: 1 });
        if (!results.some((x) => x?.path === 'report.md'))
          return call('publish-skill-report', 'save_report', {
            text: '# Evidence\nCSV and Markdown.',
            sourceIds: [source.sourceId]
          });
        return done('Report saved.');
      }
    };
    const out = await workResearchTask({ projectDir: f.root, runId: 'manual-skill', gateway });
    assert.equal(out.run.status, 'completed', JSON.stringify(out.run.snapshot));
    assert.match(
      (await readResearchReport({ projectDir: f.root, runId: 'manual-skill' })).report.text,
      /Markdown/
    );
  } finally {
    await f.close();
  }
});
