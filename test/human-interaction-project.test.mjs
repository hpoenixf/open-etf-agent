import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  respondResearchTask,
  listResearchInteractions,
  inspectResearchInteraction,
  readResearchReport,
  updateResearchProject
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
const config = {
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'interaction' },
  capabilities: ['report', 'response'],
  interaction: { schemaVersion: 'human-interaction@1' }
};
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
async function setup(c = config) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/interaction-project-'));
  const project = await createResearchProject({ directory: root, config: c });
  const source = join(root, 'selected.md');
  await writeFile(
    source,
    'SYNTHETIC basic plan costs 12 credits. Premium costs 24 credits. Both permit cancellation.'
  );
  const imported = await importProjectSources({ projectDir: root, files: [source] });
  return { root, project, imported, close: () => rm(root, { recursive: true, force: true }) };
}
test('public project asks twice, yields, lists exact inbox, adopts replies, saves and cold reads report', async () => {
  const f = await setup();
  let calls = 0;
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      calls++;
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
      const replies = results.filter((v) => v.kind === 'human-interaction@1');
      if (replies.length < 2)
        return call('ask-' + replies.length, 'ask_response', {
          question: replies.length
            ? 'Do you need cancellation flexibility?'
            : 'Which plan should be compared?'
        });
      const source = results.find((v) => v.sourceId);
      if (!source)
        return call('read', 'read_page', {
          documentId: f.imported.catalog.documents[0].id,
          page: 1
        });
      if (!results.some((v) => v.path === 'report.md'))
        return call('save', 'save_report', {
          text:
            '# Synthetic choice\nBasic costs 12 credits and permits cancellation. Requested: ' +
            replies.map((v) => v.text).join('; '),
          sourceIds: [source.sourceId]
        });
      return { kind: 'final', text: 'Saved the requested comparison.' };
    }
  };
  try {
    assert.equal(f.project.config.interaction.maxQuestions, 3);
    await submitResearchTask({
      projectDir: f.root,
      runId: 'choice',
      question: 'Help choose the relevant plan, ask for missing preferences and save a report.',
      sourceManifestSha256: f.imported.manifestSha256
    });
    for (const text of ['basic', 'yes']) {
      const result = await workResearchTask({ projectDir: f.root, runId: 'choice', gateway });
      assert.equal(result.run.snapshot.phase, 'awaiting-response', result.run.snapshot.code);
      const inbox = await listResearchInteractions({ projectDir: f.root });
      const pending = inbox.items.find((r) => r.state === 'awaiting-response');
      assert.ok(pending);
      const detail = await inspectResearchInteraction({
        projectDir: f.root,
        runId: 'choice',
        questionId: pending.questionId
      });
      assert.equal(detail.receipt, null);
      const before = calls;
      let printed = '';
      assert.equal(
        await runResearchCli(['interaction', 'list', '--project', f.root], {
          stdout: {
            write: (t) => {
              printed += t;
            }
          },
          stderr: { write() {} }
        }),
        0
      );
      assert.ok(JSON.parse(printed).items.some((x) => x.questionId === pending.questionId));
      assert.equal(calls, before);
      await respondResearchTask({
        projectDir: f.root,
        runId: 'choice',
        questionId: pending.questionId,
        responseId: 'answer-' + text,
        text
      });
    }
    const done = await workResearchTask({ projectDir: f.root, runId: 'choice', gateway });
    assert.equal(done.run.status, 'completed', done.run.snapshot.code);
    const history = await listResearchInteractions({ projectDir: f.root, limit: 1 });
    assert.equal(history.items.length, 1);
    assert.ok(history.nextAfter);
    const second = await listResearchInteractions({
      projectDir: f.root,
      limit: 1,
      after: history.nextAfter
    });
    assert.equal(second.items.length, 1);
    assert.notEqual(second.items[0].key, history.items[0].key);
    assert.equal(second.nextAfter, null);
    assert.ok([...history.items, ...second.items].every((x) => x.state === 'adopted'));
    const report = await readResearchReport({ projectDir: f.root, runId: 'choice' });
    assert.match(report.report.text, /basic; yes/);
    assert.equal(calls, 5);
  } finally {
    await f.close();
  }
});
test('explicit project update opts future tasks into schema6 and leaves old task config untouched', async () => {
  const old = { ...config };
  delete old.interaction;
  const f = await setup(old);
  try {
    await submitResearchTask({
      projectDir: f.root,
      runId: 'legacy',
      question: 'Old question.',
      sourceManifestSha256: f.imported.manifestSha256
    });
    const before = await inspectResearchTask({ projectDir: f.root, runId: 'legacy' });
    assert.equal(before.definition.config.interaction, undefined);
    await updateResearchProject({
      projectDir: f.root,
      config,
      expectedConfigSha256: f.project.configSha256
    });
    await submitResearchTask({
      projectDir: f.root,
      runId: 'new',
      question: 'New question.',
      sourceManifestSha256: f.imported.manifestSha256
    });
    assert.deepEqual(
      (await inspectResearchTask({ projectDir: f.root, runId: 'legacy' })).definition,
      before.definition
    );
    assert.equal(
      (await inspectResearchTask({ projectDir: f.root, runId: 'new' })).definition.config
        .interaction.maxQuestions,
      3
    );
  } finally {
    await f.close();
  }
});
test('one unmaterialized admitted task is reported without hiding other pending questions', async () => {
  const f = await setup();
  try {
    const { readFile } = await import('node:fs/promises'),
      { createHash } = await import('node:crypto'),
      { openSession } = await import('../src/session/owner.mts');
    await submitResearchTask({
      projectDir: f.root,
      runId: 'ready',
      question: 'Ask for the missing preference.',
      sourceManifestSha256: f.imported.manifestSha256
    });
    await workResearchTask({
      projectDir: f.root,
      runId: 'ready',
      gateway: {
        mode: 'fixture',
        async next() {
          return call('ask', 'ask_response', { question: 'Which plan?' });
        }
      }
    });
    // Reproduce the persisted boundary after task publication but before Session create.
    const record = JSON.parse(await readFile(join(f.root, 'tasks', 'ready.json'), 'utf8'));
    record.definition.runId = 'unfinished';
    const canonical = (v) =>
      JSON.stringify(v, (_, x) =>
        x && typeof x === 'object' && !Array.isArray(x)
          ? Object.fromEntries(
              Object.keys(x)
                .sort()
                .map((k) => [k, x[k]])
            )
          : x
      );
    record.definitionSha256 = createHash('sha256')
      .update(canonical(record.definition))
      .digest('hex');
    const empty = await openSession({
      directory: join(f.root, 'sessions', 'unfinished'),
      profile: 'human-interaction@1'
    });
    empty.close();
    await writeFile(join(f.root, 'tasks', 'unfinished.json'), canonical(record) + '\n');
    const inbox = await listResearchInteractions({ projectDir: f.root });
    assert.equal(inbox.items.length, 1);
    assert.equal(inbox.items[0].runId, 'ready');
    assert.equal(inbox.items[0].state, 'awaiting-response');
    assert.deepEqual(inbox.warnings, [
      { runId: 'unfinished', code: 'INTERACTION_RUN_NOT_MATERIALIZED' }
    ]);
    await assert.rejects(
      inspectResearchInteraction({ projectDir: f.root, runId: 'unfinished', questionId: 'none' }),
      (e) => e.code === 'UNKNOWN_RUN'
    );
    // A malformed admitted record is not mistaken for the specific empty-Session case.
    record.definitionSha256 = '0'.repeat(64);
    await writeFile(join(f.root, 'tasks', 'unfinished.json'), canonical(record) + '\n');
    await assert.rejects(
      listResearchInteractions({ projectDir: f.root }),
      (e) => e.code === 'PROJECT_TASK_CHANGED'
    );
  } finally {
    await f.close();
  }
});
