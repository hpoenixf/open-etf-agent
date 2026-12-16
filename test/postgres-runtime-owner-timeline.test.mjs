import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import { createConversation, submitConversationMessage } from '../src/conversation/service.mts';
import { createLocalGuiWorkspace, startLocalGui } from '../src/gui-host/server.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { inspectResearchProject, inspectResearchTask } from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';

const postgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const origin = 'https://owner-timeline.example.test';
const timelinePath = '/api/owner-timeline';
const cookie = (subject) => '__Secure-open-etf-account.session_token=' + subject;
const subjects = ['fixture-owner-a', 'fixture-owner-b'];
const approval = { providerApproved: true, dataApproved: true, costApproved: true };

function http(app, path, { subject, method = 'GET', body, headers = {} } = {}) {
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((accept, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: app.port,
        path,
        method,
        headers: {
          Host: new URL(origin).host,
          ...(subject ? { Cookie: cookie(subject) } : {}),
          ...(method === 'POST' ? { Origin: origin } : {}),
          ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (part) => chunks.push(part));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          accept({ status: res.statusCode, headers: res.headers, body: text && JSON.parse(text) });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error('synthetic HTTP fixture timed out')));
    req.on('error', reject);
    req.end(bytes);
  });
}

async function requireRestrictedFixture() {
  const url = new URL(postgres);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  const client = new pg.Client({ connectionString: postgres, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const { rows } = await client.query(`
      SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR has_database_privilege(current_user,current_database(),'CREATE') AS privileged
      FROM pg_roles WHERE rolname=current_user`);
    assert.equal(rows[0].privileged, false);
  } finally {
    await client.end();
  }
}

function options(projectDir) {
  return {
    projectDir,
    processRole: 'web',
    origin,
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-placeholder' },
    liveConfig: {
      gateway: {
        provider: OPENCODE_GO_OWNER_PROVIDER,
        endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
        model: 'fixture-timeline',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 1 }
    }
  };
}

async function fixture(t) {
  await requireRestrictedFixture();
  const names = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env[names[0]] = 'postgres';
  process.env[names[1]] = postgres;
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/owner-timeline-'));
  let app,
    wire = 0,
    booted = false;
  const mounts = [];
  const bindings = new Map();
  t.after(async () => {
    try {
      await app?.close();
      for (const mount of mounts) await mount.close();
    } finally {
      for (const name of names) {
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
      await rm(root, { recursive: true, force: true });
    }
  });
  const preparedWorkspaces = new Map();
  for (const subject of subjects) {
    const slug = accountProjectBasename(subject);
    const projectDir = join(root, slug);
    const cfg = {
      ...options(projectDir),
      async fetchImpl(url, { body }) {
        assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
        assert.ok(booted, 'no provider calls on mount or timeline read');
        wire++;
        const messages = JSON.parse(body).messages;
        if (
          messages.some(
            (m) => typeof m.content === 'string' && m.content.includes('Failure fixture')
          )
        )
          return Response.json(
            { error: { message: 'Synthetic transport rejection' } },
            { status: 400 }
          );
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Original answer fixture.' },
              finish_reason: 'stop'
            }
          ]
        });
      }
    };
    const bootstrap = await createLocalGuiWorkspace(cfg);
    await bootstrap.close();
    const { projectId } = await inspectResearchProject({ projectDir });
    bindings.set(subject, projectDir);
    const mounted = await createLocalGuiWorkspace({ ...cfg, expectedExistingProjectId: projectId });
    preparedWorkspaces.set(slug, mounted);
    mounts.push(mounted);
  }
  app = await startAccountSite({
    origin,
    preparedWorkspaces,
    auth: {
      async handler() {
        assert.fail('timeline does not send sign-in or change a session');
      },
      async getSession(headers) {
        const owner = subjects.find((id) => headers.get('cookie') === cookie(id));
        return owner ? { user: { id: owner } } : null;
      }
    }
  });
  return {
    root,
    projectDir: (subject) => bindings.get(subject),
    read: (path, subject = subjects[0]) => http(app, path, { subject }),
    request: (path, options) => http(app, path, options),
    allowFixtureModel: () => {
      booted = true;
    },
    disableModel: () => {
      booted = false;
    },
    modelCalls: () => wire
  };
}
const messagePath = (projectDir, conversationId, messageId) =>
  join(projectDir, 'conversations', conversationId, 'messages', messageId + '.json');
async function submit(projectDir, conversationId, messageId, text, extra = {}) {
  return submitConversationMessage({
    projectDir,
    conversationId,
    messageId,
    text,
    sourceManifestSha256: null,
    authorization: approval,
    ...extra
  });
}

test(
  'owner timeline preserves tied pairs, original status and routes across pages without dispatch',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75_000
  },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects,
      projectDir = f.projectDir(a);
    const one = 'conversation-a',
      two = 'conversation-z',
      id = 'same-message';
    for (const conversationId of [one, two, 'attached-input'])
      await createConversation({ projectDir, conversationId });
    await createConversation({ projectDir: f.projectDir(b), conversationId: one });

    f.allowFixtureModel();
    async function sendAndSettle(conversationId, question, status) {
      const route = '/api/conversations/' + conversationId;
      const response = await f.request(route + '/messages', {
        subject: a,
        method: 'POST',
        body: { question, messageId: id }
      });
      assert.equal(response.status, 202, JSON.stringify(response.body));
      for (let attempt = 0; attempt < 160; attempt++) {
        const detail = await f.read(route + '?turns=50&through=' + id);
        assert.equal(detail.status, 200, JSON.stringify(detail.body));
        const row = detail.body.messages.find((m) => m.id === id);
        if (row?.status === status && row.working === false) return row;
        await new Promise((next) => setTimeout(next, 25));
      }
      assert.fail('synthetic original did not settle');
    }
    const completed = await sendAndSettle(one, '比较两种虚构方案 🧪', 'completed');
    const failed = await sendAndSettle(two, 'Failure fixture', 'failed');
    f.disableModel();
    assert.equal(f.modelCalls(), 2);
    const utc = new Date('2026-02-04T08:00:00.000Z');
    await Promise.all([
      utimes(messagePath(projectDir, one, id), utc, utc),
      utimes(messagePath(projectDir, two, id), utc, utc)
    ]);
    const old = await submit(projectDir, one, 'older', 'An older, independent turn.');
    const older = new Date('2026-02-03T08:00:00.000Z');
    await utimes(messagePath(projectDir, one, 'older'), older, older);
    const sibling = await submit(f.projectDir(b), one, id, 'Sibling owner fixture.');
    await utimes(messagePath(f.projectDir(b), one, id), utc, utc);

    const material = join(projectDir, 'fixture.md');
    await writeFile(material, 'Synthetic file evidence.');
    const manifest = await importProjectSources({ projectDir, files: [material] });
    await submit(projectDir, 'attached-input', 'attachment', 'Attached content must not appear.', {
      sourceManifestSha256: manifest.manifestSha256
    });
    const date = '2026-02-04',
      watchId = 'w' + '1'.repeat(24);
    const daily = 'daily-' + watchId + '-2026';
    await createConversation({ projectDir, conversationId: daily });
    await submit(projectDir, daily, 'day-' + date, 'Scheduled input must not appear.', {
      dailyResearch: { date, watchId, revision: 1, baseline: null }
    });

    // The synthetic test changed immutable intent mtimes after original detail
    // reads. Notify the same directory stamp a real immutable write changes.
    for (const conversationId of [one, two]) {
      const messages = join(projectDir, 'conversations', conversationId, 'messages');
      await utimes(messages, new Date(), new Date());
    }

    const step = (cursor) =>
      f.read(timelinePath + '?limit=1' + (cursor ? '&cursor=' + cursor : ''));
    const first = await step();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.items, [
      {
        conversationId: two,
        messageId: id,
        submittedAt: utc.toISOString(),
        question: 'Failure fixture',
        status: 'failed',
        working: false,
        detailHref: '/api/conversations/' + two + '?turns=50&through=' + id,
        answerHref: '/api/conversations/' + two + '/messages/' + id + '/body'
      }
    ]);
    assert.ok(first.body.nextCursor);
    const latest = await submit(projectDir, two, 'newer', 'Inserted after the first page.');
    const second = await step(first.body.nextCursor);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const [turn] = second.body.items;
    assert.deepEqual(
      [turn.conversationId, turn.messageId, turn.question, turn.status],
      [one, id, '比较两种虚构方案 🧪', 'completed']
    );
    const originalDetail = await f.read(turn.detailHref);
    assert.equal(originalDetail.status, 200, JSON.stringify(originalDetail.body));
    assert.equal(originalDetail.body.messages.at(-1).runId, completed.runId);
    const originalAnswer = await f.read(turn.answerHref);
    assert.equal(originalAnswer.status, 200, JSON.stringify(originalAnswer.body));
    assert.equal(originalAnswer.body.body.text, 'Original answer fixture.');
    const originalFailed = await f.read(first.body.items[0].detailHref);
    assert.equal(originalFailed.status, 200, JSON.stringify(originalFailed.body));
    assert.equal(originalFailed.body.messages.at(-1).runId, failed.runId);
    const third = await step(second.body.nextCursor);
    assert.equal(third.status, 200);
    assert.deepEqual(
      third.body.items.map((m) => [m.conversationId, m.messageId, m.status]),
      [[one, 'older', 'active']]
    );
    assert.equal(third.body.nextCursor, null);
    assert.equal((await step()).body.items[0].messageId, 'newer');

    const ownPage = await f.read(timelinePath + '?limit=50');
    assert.deepEqual(
      ownPage.body.items.map((m) => m.messageId),
      ['newer', id, id, 'older']
    );
    assert.doesNotMatch(
      JSON.stringify(ownPage.body),
      /Attached content|Scheduled input|Original answer fixture|Sibling owner fixture|sourceManifest|previousReport|privateStore/
    );
    const siblingPage = await f.read(timelinePath, b);
    assert.deepEqual(
      siblingPage.body.items.map((m) => m.question),
      ['Sibling owner fixture.']
    );
    for (const [runId, expect] of [
      [completed.runId, 'completed'],
      [failed.runId, 'failed'],
      [old.runId, 'active'],
      [latest.runId, 'active']
    ])
      assert.equal((await inspectResearchTask({ projectDir, runId })).run.status, expect);
    assert.equal(
      (await inspectResearchTask({ projectDir: f.projectDir(b), runId: sibling.runId })).run.status,
      'active'
    );
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'owner timeline refuses unavailable storage, malformed/foreign cursors, unauthorized origins and writes',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 75_000
  },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects,
      projectDir = f.projectDir(a);
    const guest = await f.request(timelinePath, { subject: 'unbound-visitor' });
    assert.equal(guest.status, 401);
    const forged = await f.request(timelinePath, { headers: { 'X-Owner': a } });
    assert.equal(forged.status, 401);
    const loopback = await startLocalGui({
      ...options(join(f.root, 'loopback')),
      origin: undefined
    });
    t.after(() => loopback.close());
    assert.equal((await fetch(loopback.origin + timelinePath)).status, 404);

    const empty = await f.read(timelinePath);
    assert.deepEqual(empty.body, { items: [], nextCursor: null });
    assert.equal(empty.status, 200);
    assert.equal(empty.headers['cache-control'], 'private, no-store');
    assert.equal(empty.headers.vary, 'Cookie');
    const conversationId = 'ordinal-fixture';
    await createConversation({ projectDir, conversationId });
    await submit(projectDir, conversationId, 'one', 'First plain input.');
    await submit(projectDir, conversationId, 'two', 'Second plain input.');
    const before = await readFile(messagePath(projectDir, conversationId, 'two'));
    const { body } = await f.read(timelinePath + '?limit=1');
    assert.ok(body.nextCursor);
    assert.equal((await f.read(timelinePath + '?cursor=' + body.nextCursor, b)).status, 404);
    const malformed = await f.read(timelinePath + '?cursor=' + body.nextCursor + '?invalid');
    assert.deepEqual(
      [malformed.status, malformed.body.error],
      [400, 'OWNER_TIMELINE_CURSOR_INVALID']
    );
    const badQuery = await f.read(timelinePath + '?workspace=foreign');
    assert.deepEqual([badQuery.status, badQuery.body.error], [400, 'OWNER_TIMELINE_QUERY_INVALID']);
    for (const suffix of ['?limit=51', '?limit=01', '?limit=1&limit=2', '?cursor=']) {
      const bad = await f.read(timelinePath + suffix);
      assert.equal(bad.status, 400);
    }
    assert.equal(
      (await f.request(timelinePath, { subject: a, method: 'POST', body: {} })).status,
      405
    );
    const sameOrigin = await f.request(timelinePath, {
      subject: a,
      headers: { Origin: 'https://elsewhere.example.test' }
    });
    assert.equal(sameOrigin.status, 403);
    const databaseEnv = 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL';
    const unknownDatabase = new URL(postgres);
    unknownDatabase.pathname = '/missing_owner_timeline_fixture';
    process.env[databaseEnv] = unknownDatabase.toString();
    try {
      const unavailable = await f.read(timelinePath);
      assert.deepEqual(
        [unavailable.status, unavailable.body],
        [503, { error: 'OWNER_TIMELINE_UNAVAILABLE' }]
      );
    } finally {
      process.env[databaseEnv] = postgres;
    }
    const onDisk = join(projectDir, 'conversations', conversationId, 'messages');
    await rename(onDisk, onDisk + '-unavailable');
    try {
      const unavailable = await f.read(timelinePath);
      assert.deepEqual(
        [unavailable.status, unavailable.body],
        [503, { error: 'OWNER_TIMELINE_UNAVAILABLE' }]
      );
    } finally {
      await rename(onDisk + '-unavailable', onDisk);
    }
    await rename(
      messagePath(projectDir, conversationId, body.items[0].messageId),
      join(onDisk, '.removed')
    );
    try {
      assert.equal((await f.read(timelinePath + '?cursor=' + body.nextCursor)).status, 404);
    } finally {
      await rename(
        join(onDisk, '.removed'),
        messagePath(projectDir, conversationId, body.items[0].messageId)
      );
    }
    assert.deepEqual(await readFile(messagePath(projectDir, conversationId, 'two')), before);
    assert.equal(f.modelCalls(), 0);
  }
);
