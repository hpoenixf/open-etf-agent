import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import {
  changeFollowUp,
  listFollowUps,
  readDueFollowUps
} from '../src/research-project/follow-ups.mts';
import {
  createResearchProject,
  inspectResearchProject,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  GO_DEEPSEEK_MODEL,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { postgresOwnerScope } from '../src/postgres/owner-scope.mts';

const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const isolated = {
  skip: !url && 'requires disposable restricted native PostgreSQL',
  timeout: 75000
};
const OLD_BODY = 'PARTICULAR OLD REPORT TEXT MUST NOT BE IMPORTED';
const OLD_SOURCE = 'PRIVATE SYNTHETIC SOURCE TEXT MUST NOT BE IMPORTED';
const OLD_QUESTION = 'PREVIOUS PRIVATE SYNTHETIC QUESTION';
const ownerLabel = 'PRIVATE OWNER LABEL NOT SCHEDULE CONTEXT';
const asOf = '2030-01-03T00:00:00.000Z';
const requestDetails = (daily = true) => ({ title: ownerLabel, dueAt: asOf, daily });
const confirm = (operationId, reference, details = requestDetails()) => ({
  operation: 'confirm',
  operationId,
  details,
  link: reference
});
const mockMessage = (message, finish_reason = 'stop') =>
  Response.json({
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }
  });
const requestTool = (id, name, args) =>
  mockMessage(
    {
      content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
    },
    'tool_calls'
  );
const pgEnv = () => ({
  ...process.env,
  OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
  OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: url
});
const cli = resolve('src/research-cli.mjs');
function cold(binding, action, rest) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        cli,
        'follow-up',
        action,
        '--project',
        binding.projectDir,
        '--project-id',
        binding.projectId,
        ...rest
      ],
      { encoding: 'utf8', env: pgEnv(), stdio: ['ignore', 'pipe', 'pipe'] }
    )
  );
}
async function work(t) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname));
  const prev = new Map(
    ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].map((k) => [
      k,
      process.env[k]
    ])
  );
  process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
  process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = url;
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/follow-ups-'));
  t.after(async () => {
    for (const [k, v] of prev)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}
async function project(root, name) {
  const projectDir = join(root, name);
  const p = await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'local' },
      capabilities: ['report']
    }
  });
  return { projectDir, projectId: p.projectId };
}
async function published(binding, runId, mode = 'fixture') {
  const { projectDir } = binding,
    file = join(projectDir, runId + '-selected.txt');
  await writeFile(file, OLD_SOURCE);
  const { manifestSha256, catalog } = await importProjectSources({ projectDir, files: [file] });
  const selection = { projectDir, runId, sourceManifestSha256: manifestSha256 };
  await submitResearchTask({
    ...selection,
    question: OLD_QUESTION,
    ...(mode === 'live'
      ? { authorization: { providerApproved: true, dataApproved: true, costApproved: true } }
      : {})
  });
  const args = { documentId: catalog.documents[0].id, page: 1 };
  let calls = 0;
  const result = await workResearchTask({
    ...selection,
    ...(mode === 'fixture'
      ? {
          gateway: {
            mode: 'fixture',
            next({ messages }) {
              calls++;
              const items = messages.filter((m) => m.role === 'tool');
              if (!items.length)
                return {
                  kind: 'calls',
                  calls: [{ id: 'read', name: 'read_page', arguments: args }]
                };
              if (items.length === 1)
                return {
                  kind: 'calls',
                  calls: [
                    {
                      id: 'save',
                      name: 'save_report',
                      arguments: {
                        text: OLD_BODY + ' [1]',
                        sourceIds: [items[0].result.value.sourceId]
                      }
                    }
                  ]
                };
              return { kind: 'final', text: 'Completed synthetic public fixture.' };
            }
          }
        }
      : {
          apiKey: 'synthetic-key-never-sent',
          async fetchImpl(target, options) {
            calls++;
            assert.equal(target.href, OPENCODE_GO_CURRENT_ENDPOINT);
            const items = JSON.parse(options.body).messages.filter((m) => m.role === 'tool');
            if (!items.length) return requestTool('read', 'read_page', args);
            if (items.length === 1)
              return requestTool('save', 'save_report', {
                text: OLD_BODY + ' [1]',
                sourceIds: [JSON.parse(items[0].content).value.sourceId]
              });
            return mockMessage({ content: 'Completed synthetic artifact report.' });
          }
        })
  });
  assert.equal(result.run.status, 'completed', result.run.snapshot.code);
  const saved = await readResearchOutput(selection);
  assert.equal(saved.kind, 'report');
  assert.equal(saved.publicationStatus, 'published');
  assert.equal(calls, 3);
  return {
    runId,
    reportRevision: saved.revision.revisionId,
    reportSha256: saved.report.sha256,
    sourceId: saved.revision.sources[0].sourceId,
    sourceSha256: saved.revision.sources[0].sha256
  };
}

test(
  'native PostgreSQL Owner confirms against immutable original, CAS-updates, closes and revokes without resurrection',
  isolated,
  async (t) => {
    const root = await work(t),
      a = await project(root, 'owner-a'),
      b = await project(root, 'owner-b');
    const reference = await published(a, 'original-a');
    const operations = confirm('create-a', reference),
      file = join(root, 'confirm.json');
    await writeFile(file, JSON.stringify(operations));
    const change = ['--request', file, '--confirm-owner'];
    const created = cold(a, 'change', change);
    assert.equal(created.item.state, 'open');
    assert.deepEqual(created.item.link, reference);
    assert.equal(created.item.revision, 1);
    assert.deepEqual(cold(a, 'change', change), { replayed: true, item: created.item });
    const id = created.item.id;
    await assert.rejects(changeFollowUp(a, operations, false), {
      code: 'FOLLOW_UP_OWNER_CONFIRM_REQUIRED'
    });
    await assert.rejects(changeFollowUp(b, operations, true));
    await assert.rejects(listFollowUps({ ...a, projectId: b.projectId }), {
      code: 'PROJECT_POSTGRES_BINDING_MISMATCH'
    });
    assert.deepEqual(cold(b, 'list', []), { items: [] });
    await assert.rejects(listFollowUps(b, id), { code: 'FOLLOW_UP_NOT_FOUND' });
    await assert.rejects(
      changeFollowUp(
        a,
        confirm('fake-source', { ...reference, sourceSha256: '0'.repeat(64) }),
        true
      ),
      { code: 'FOLLOW_UP_REPORT_IDENTITY_REQUIRED' }
    );
    assert.deepEqual(cold(a, 'due', ['--as-of', asOf, '--approve-due-read']), {
      items: [{ id, revision: 1, dueAt: asOf }]
    });
    await assert.rejects(readDueFollowUps(a, asOf, false), {
      code: 'FOLLOW_UP_OWNER_CONFIRM_REQUIRED'
    });
    const update = (operationId, title) => ({
      operation: 'update',
      operationId,
      id,
      expectedRevision: 1,
      details: { ...requestDetails(), title }
    });
    const candidates = [update('update-1', 'One'), update('update-2', 'Two')];
    const inputFiles = await Promise.all(
      candidates.map(async (request, index) => {
        const path = join(root, 'candidate-' + index + '.json');
        await writeFile(path, JSON.stringify(request));
        return path;
      })
    );
    const spawn = promisify(execFile);
    const simultaneous = await Promise.allSettled(
      inputFiles.map((path) =>
        spawn(
          process.execPath,
          [
            cli,
            'follow-up',
            'change',
            '--project',
            a.projectDir,
            '--project-id',
            a.projectId,
            '--request',
            path,
            '--confirm-owner'
          ],
          {
            env: pgEnv(),
            encoding: 'utf8'
          }
        )
      )
    );
    assert.equal(simultaneous.filter((r) => r.status === 'fulfilled').length, 1);
    const conflicted = simultaneous.find((r) => r.status === 'rejected');
    assert.match(conflicted.reason.stderr, /FOLLOW_UP_REVISION_CONFLICT/);
    const changeWinner = (await listFollowUps(a, id)).item;
    assert.equal(changeWinner.revision, 2);
    assert.deepEqual(changeWinner.link, reference);
    const acceptedChange = candidates[simultaneous.findIndex((r) => r.status === 'fulfilled')];
    assert.deepEqual(await changeFollowUp(a, acceptedChange, true), {
      replayed: true,
      item: changeWinner
    });
    await assert.rejects(
      changeFollowUp(
        a,
        { ...operations, details: { ...requestDetails(), title: 'different' } },
        true
      ),
      { code: 'FOLLOW_UP_OPERATION_CONFLICT' }
    );
    const close = { operation: 'close', operationId: 'close', id, expectedRevision: 2 };
    const closed = await changeFollowUp(a, close, true);
    assert.equal(closed.item.state, 'closed');
    assert.deepEqual(await changeFollowUp(a, close, true), { replayed: true, item: closed.item });
    assert.deepEqual(await readDueFollowUps(a, asOf, true), []);
    const revoke = { operation: 'revoke', operationId: 'revoke', id, expectedRevision: 3 };
    const tombstone = { id, revision: 4, state: 'revoked' };
    assert.deepEqual((await changeFollowUp(a, revoke, true)).item, tombstone);
    assert.deepEqual(await changeFollowUp(a, revoke, true), { replayed: true, item: tombstone });
    assert.deepEqual(cold(a, 'change', change), { replayed: true, item: tombstone });
    await assert.rejects(changeFollowUp(a, confirm('new-id-same-evidence', reference), true), {
      code: 'FOLLOW_UP_ID_CONFLICT'
    });
    await assert.rejects(
      changeFollowUp(a, { ...update('post-revoke', 'not allowed'), expectedRevision: 4 }, true),
      { code: 'FOLLOW_UP_REVOKED' }
    );
    assert.deepEqual(cold(a, 'list', []), { items: [] });
    assert.deepEqual(cold(a, 'list', ['--id', id]), { item: tombstone });
    assert.deepEqual(await readDueFollowUps(a, asOf, true), []);

    // Enforce two SQL scopes and append-only privileges without using admin writes.
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      const scope = (p) =>
        postgresOwnerScope({ workspace: p.projectId, namespace: 'owner' }, 'research-follow-ups');
      await client.query("SELECT set_config('open_etf_runtime.scope',$1,true)", [scope(b)]);
      assert.equal(
        (await client.query('SELECT id FROM open_etf_runtime.research_follow_up_events')).rowCount,
        0
      );
      await client.query("SELECT set_config('open_etf_runtime.scope',$1,true)", [scope(a)]);
      assert.equal(
        (await client.query('SELECT id FROM open_etf_runtime.research_follow_up_events')).rowCount,
        4
      );
      await assert.rejects(client.query('DELETE FROM open_etf_runtime.research_follow_up_events'), {
        code: '42501'
      });
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    assert.doesNotMatch(
      (await readdir(a.projectDir, { recursive: true })).join('\n'),
      /continuity\.json|continuity-lock|follow-up.*\.(?:db|sqlite)/
    );
  }
);

dailyHttpCase(
  'each Daily Brief consumes due IDs only after explicit owner and workspace opt-in',
  async (t, postgres) => {
    let now = Date.parse('2030-01-03T00:59:00Z'),
      mail = 0;
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-key-not-used-externally',
      ETF_GUI_DAILY_AUTORUN: '1'
    };
    const liveConfig = {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: GO_DEEPSEEK_MODEL,
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      connectivity: { web: true },
      limits: { model: 12 }
    };
    const fixture = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres,
      prefix: 'follow-ups-daily'
    });
    const seen = [];
    const controls = {
      dailyClock: () => now,
      async onDailyCompleted() {
        mail++;
        assert.fail('unexpected email');
      },
      async fetchImpl(target, options) {
        assert.equal(target.href, OPENCODE_GO_CURRENT_ENDPOINT);
        seen.push(JSON.stringify(JSON.parse(options.body).messages));
        return mockMessage({
          content: 'New independent public fixture brief. No historical evidence used.'
        });
      }
    };
    const first = await fixture.launch(controls);
    const projectIdentity = await inspectResearchProject({ projectDir: fixture.projectDir });
    const binding = { projectDir: fixture.projectDir, projectId: projectIdentity.projectId };
    const active = (
      await changeFollowUp(
        binding,
        confirm('active', await published(binding, 'verified-a', 'live')),
        true
      )
    ).item;
    const notConsented = (
      await changeFollowUp(
        binding,
        confirm(
          'not-consented',
          await published(binding, 'verified-b', 'live'),
          requestDetails(false)
        ),
        true
      )
    ).item;
    const revoked = (
      await changeFollowUp(
        binding,
        confirm('revoked', await published(binding, 'verified-c', 'live')),
        true
      )
    ).item;
    await changeFollowUp(
      binding,
      { operation: 'revoke', operationId: 'revoke-c', id: revoked.id, expectedRevision: 1 },
      true
    );
    const future = (
      await changeFollowUp(
        binding,
        confirm('future', await published(binding, 'verified-d', 'live'), {
          ...requestDetails(),
          dueAt: '2030-01-04T01:04:00.000Z'
        }),
        true
      )
    ).item;
    assert.equal(
      (
        await first.post('/api/daily-watch', {
          question: '早报：用当天证据独立回答',
          localTime: '09:00',
          enabled: true
        })
      ).status,
      201
    );
    now += 60000;
    await first.sweepDaily();
    assert.equal(seen.length, 1);
    assert.doesNotMatch(seen[0], /due follow-up metadata/);
    const firstEntry = (await first.daily()).items[0].history[0];
    assert.equal(firstEntry.status, 'completed');
    await first.close();

    env.ETF_GUI_DAILY_FOLLOW_UPS = '1';
    const second = await fixture.launch(controls);
    // The sweep runs late. Use the scheduled instant, not the later worker wake.
    now += 86400000 + 5 * 60000;
    await second.sweepDaily();
    assert.equal(seen.length, 2);
    assert.match(seen[1], new RegExp(active.id));
    assert.match(seen[1], /agenda only/);
    for (const forbidden of [
      notConsented.id,
      revoked.id,
      future.id,
      OLD_BODY,
      OLD_SOURCE,
      OLD_QUESTION,
      ownerLabel,
      active.link.reportRevision
    ])
      assert.ok(!seen[1].includes(forbidden));
    const secondEntry = (await second.daily()).items[0].history[0];
    assert.notEqual(secondEntry.runId, firstEntry.runId);
    assert.equal(secondEntry.status, 'completed');
    assert.ok(
      (await readDueFollowUps(binding, new Date(now).toISOString(), true)).some(
        (x) => x.id === future.id
      )
    );
    await changeFollowUp(
      binding,
      { operation: 'revoke', operationId: 'revoke-future', id: future.id, expectedRevision: 1 },
      true
    );
    await changeFollowUp(
      binding,
      { operation: 'revoke', operationId: 'revoke-a', id: active.id, expectedRevision: 1 },
      true
    );
    now += 86400000;
    await second.sweepDaily();
    assert.equal(seen.length, 3);
    assert.doesNotMatch(seen[2], new RegExp(active.id + '|due follow-up metadata'));
    assert.equal(mail, 0);
  }
);
