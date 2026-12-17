import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { openNativePostgresSession } from '../src/session/owner.mts';
import { inspectResearchRecovery } from '../src/research-project/recovery.mts';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import {
  createConversation,
  submitConversationMessage,
  workConversationMessage
} from '../src/conversation/service.mts';
import { createLocalGuiWorkspace, startLocalGui } from '../src/gui-host/server.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { inspectResearchProject, inspectResearchTask } from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';

const postgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const playwright = process.env.GUI_PDF_PLAYWRIGHT;
const origin = 'https://owner-timeline.example.test';
const timelinePath = '/api/owner-timeline';
const scopeHeader = 'x-owner-timeline-workspace';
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
          const raw = Buffer.concat(chunks);
          const body =
            raw.length && res.headers['content-type']?.startsWith('application/json')
              ? JSON.parse(raw.toString('utf8'))
              : null;
          accept({ status: res.statusCode, headers: res.headers, body, raw });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error('synthetic HTTP fixture timed out')));
    req.on('error', (error) => {
      if (error.code !== 'ECONNREFUSED') return reject(error);
      const labelled = new Error('account HTTP fixture refused the connection', { cause: error });
      labelled.code = 'FIXTURE_ACCOUNT_HTTP_ECONNREFUSED';
      reject(labelled);
    });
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

function options(projectDir, model = 1) {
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
      limits: { model }
    }
  };
}

async function fixture(t, maxModels = 1) {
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
      ...options(projectDir, maxModels),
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
        const mentions = (text) =>
          messages.some((m) => typeof m.content === 'string' && m.content.includes(text));
        const answer = mentions('Browser original fixture')
          ? 'Canonical **answer** for the browser fixture.'
          : mentions('Sibling browser fixture.')
            ? 'Sibling canonical answer.'
            : 'Original answer fixture.';
        return Response.json({
          usage: { prompt_tokens: 17, completion_tokens: 8, total_tokens: 25 },
          choices: [
            {
              message: { role: 'assistant', content: answer },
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
    for (const path of ['/timeline', '/owner-timeline.css', '/owner-timeline.mjs']) {
      assert.equal((await f.request(path)).status, 401);
      assert.equal((await f.read(path, a)).status, 200);
    }
    const workspace = await f.read('/api/workspace', a);
    assert.ok(workspace.body.capabilities.includes('owner-timeline'));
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
    assert.equal(empty.headers.vary, 'Cookie, X-Owner-Timeline-Workspace');
    const aScope = empty.headers[scopeHeader];
    const bScope = (await f.read(timelinePath, b)).headers[scopeHeader];
    assert.match(aScope, /^[a-f0-9]{64}$/);
    assert.match(bScope, /^[a-f0-9]{64}$/);
    assert.notEqual(aScope, bScope);
    const conversationId = 'ordinal-fixture';
    await createConversation({ projectDir, conversationId });
    await submit(projectDir, conversationId, 'one', 'First plain input.');
    await submit(projectDir, conversationId, 'two', 'Second plain input.');
    const before = await readFile(messagePath(projectDir, conversationId, 'two'));
    const { body } = await f.read(timelinePath + '?limit=1');
    assert.ok(body.nextCursor);
    assert.equal((await f.read(timelinePath + '?cursor=' + body.nextCursor, b)).status, 404);
    const bound = await f.request(timelinePath + '?cursor=' + body.nextCursor, {
      subject: a,
      headers: { [scopeHeader]: aScope }
    });
    assert.equal(bound.status, 200);
    assert.equal(bound.headers[scopeHeader], aScope);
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
      // A stale view must be blocked by the server-resolved new account
      // before attempting to read even an unavailable database or original.
      for (const deniedPath of [
        timelinePath + '?cursor=' + body.nextCursor,
        '/api/conversations/' + conversationId + '/messages/two/body'
      ]) {
        const denied = await f.request(deniedPath, {
          subject: b,
          headers: { [scopeHeader]: aScope }
        });
        assert.deepEqual(
          [denied.status, denied.body, denied.headers[scopeHeader]],
          [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, undefined]
        );
      }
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

test(
  'signed-in Owner timeline is paged and lazily reads the canonical pair in mobile and desktop Chromium',
  {
    skip: (!postgres || !playwright) && 'requires disposable PostgreSQL and Chromium/Playwright',
    timeout: 90_000
  },
  async (t) => {
    const f = await fixture(t);
    const [owner, sibling] = subjects;
    const ownerDir = f.projectDir(owner);
    const first = 'browsertimeline-a';
    const second = 'browsertimeline-z';
    const sameMessage = 'same-id';
    const bodyPath = (c, m) => '/api/conversations/' + c + '/messages/' + m + '/body';
    const tieTime = new Date('2026-02-04T08:00:00.000Z');
    const question = 'Browser original fixture: <img src="https://untrusted.example.test/a"> 🧪';
    await createConversation({ projectDir: ownerDir, conversationId: first });
    await createConversation({ projectDir: ownerDir, conversationId: second });
    await createConversation({ projectDir: f.projectDir(sibling), conversationId: first });
    f.allowFixtureModel();
    const createSibling = await f.request('/api/conversations/' + first + '/messages', {
      subject: sibling,
      method: 'POST',
      body: { question: 'Sibling browser fixture.', messageId: sameMessage }
    });
    assert.equal(createSibling.status, 202);
    const createOriginal = await f.request('/api/conversations/' + first + '/messages', {
      subject: owner,
      method: 'POST',
      body: { question, messageId: sameMessage }
    });
    assert.equal(createOriginal.status, 202);
    let published;
    for (let attempt = 0; attempt < 120; attempt++) {
      const result = await f.read(bodyPath(first, sameMessage));
      if (result.status === 200) {
        published = result.body;
        break;
      }
      await new Promise((resume) => setTimeout(resume, 25));
    }
    assert.equal(published?.body.text, 'Canonical **answer** for the browser fixture.');
    let siblingPublished;
    for (let attempt = 0; attempt < 120; attempt++) {
      const result = await f.read(bodyPath(first, sameMessage), sibling);
      if (result.status === 200) {
        siblingPublished = result.body;
        break;
      }
      await new Promise((resume) => setTimeout(resume, 25));
    }
    assert.equal(siblingPublished?.body.text, 'Sibling canonical answer.');
    assert.equal(siblingPublished.conversationId, published.conversationId);
    assert.equal(siblingPublished.messageId, published.messageId);
    const ownerBinding = (await f.read(timelinePath)).headers[scopeHeader];
    const siblingBinding = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const usagePath = bodyPath(first, sameMessage).replace(/body$/, 'usage');
    const readUsage = (subject, scope) =>
      f.request(usagePath, {
        subject,
        headers: { [scopeHeader]: scope }
      });
    assert.equal((await f.request(usagePath)).status, 401);
    assert.equal((await f.read(usagePath, owner)).status, 412);
    assert.equal((await readUsage(sibling, ownerBinding)).status, 412);
    const receipt = await readUsage(owner, ownerBinding);
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers['cache-control'], /no-store/);
    assert.deepEqual(receipt.body.rows, [
      { ordinal: 1, state: 'reported', group: 1, tokens: { input: 17, output: 8, total: 25 } }
    ]);
    assert.doesNotMatch(receipt.raw.toString(), /ticketId|modelKey|reservationId|Browser original/);
    const originalDocument = '/?timelineOriginal=' + ownerBinding;
    const originalHref = originalDocument + '#' + first + '~' + sameMessage;
    const detailPath = '/api/conversations/' + first + '?turns=50&through=' + sameMessage;
    const reportPath =
      '/api/conversations/' +
      first +
      '/messages/' +
      sameMessage +
      '/report.md?timelineOriginal=' +
      ownerBinding;
    assert.equal((await f.read(originalDocument)).status, 200);
    assert.equal((await f.read(originalDocument, sibling)).status, 412);
    assert.equal((await f.request(originalDocument)).status, 401);
    assert.equal((await f.read('/', sibling)).status, 200, 'legacy document unchanged');
    const siblingDetail = await f.read(detailPath, sibling);
    assert.equal(siblingDetail.status, 200);
    assert.equal(siblingDetail.body.messages.at(-1).question, 'Sibling browser fixture.');
    const staleDetail = await f.request(detailPath, {
      subject: sibling,
      headers: { [scopeHeader]: ownerBinding }
    });
    assert.deepEqual(
      [staleDetail.status, staleDetail.body],
      [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }]
    );
    assert.equal((await f.read(reportPath, sibling)).status, 412);

    for (const [subject, scope, expected] of [
      [owner, ownerBinding, published.body.text],
      [sibling, siblingBinding, siblingPublished.body.text]
    ]) {
      const bound = await f.request(bodyPath(first, sameMessage), {
        subject,
        headers: { [scopeHeader]: scope }
      });
      assert.equal(bound.status, 200);
      assert.equal(bound.headers[scopeHeader], scope);
      assert.equal(bound.body.body.text, expected);
    }
    const cross = await f.request(bodyPath(first, sameMessage), {
      subject: sibling,
      headers: { [scopeHeader]: ownerBinding }
    });
    assert.deepEqual(
      [cross.status, cross.body, cross.headers[scopeHeader]],
      [412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, undefined]
    );
    assert.doesNotMatch(
      cross.raw.toString('utf8'),
      /Sibling canonical answer|Browser original fixture/
    );
    f.disableModel();
    assert.equal(f.modelCalls(), 2);
    await submit(ownerDir, second, sameMessage, 'Other conversation, same turn identifier.');
    await Promise.all(
      [first, second].map((c) => utimes(messagePath(ownerDir, c, sameMessage), tieTime, tieTime))
    );
    for (let n = 1; n <= 19; n++) {
      const id = 'filler-' + String(n).padStart(2, '0');
      await submit(ownerDir, second, id, 'Plain fixture ' + n + '.');
      const when = new Date(tieTime.valueOf() + n * 60000);
      await utimes(messagePath(ownerDir, second, id), when, when);
    }
    for (const c of [first, second])
      await utimes(join(ownerDir, 'conversations', c, 'messages'), new Date(), new Date());
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());

    // The synthetic HTTPS origin is fulfilled by the actual loopback HTTP
    // AccountSite. Chromium supplies the cookie; all application routes,
    // status, bytes, headers and PG reads are real. No outbound requests.
    for (const width of [390, 1280]) {
      const browserContext = await browser.newContext({
        viewport: { width, height: 680 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      try {
        const switchAccount = (value) =>
          browserContext.addCookies([
            {
              name: '__Secure-open-etf-account.session_token',
              value,
              url: origin,
              secure: true,
              httpOnly: true
            }
          ]);
        await switchAccount(owner);
        const page = await browserContext.newPage();
        page.setDefaultTimeout(6500);
        const requests = [];
        const external = [];
        const errors = [];
        let switchAfterDocument = false;
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/*', async (route) => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin !== origin) {
            external.push(url.origin);
            return route.abort();
          }
          const path = url.pathname + url.search;
          const forwarded = await req.allHeaders();
          const recorded = { path, method: req.method(), binding: forwarded[scopeHeader] };
          requests.push(recorded);
          const headers = {};
          if (forwarded.cookie) headers.Cookie = forwarded.cookie;
          if (forwarded.origin) headers.Origin = forwarded.origin;
          if (forwarded[scopeHeader]) headers[scopeHeader] = forwarded[scopeHeader];
          const real = await f.request(path, { method: req.method(), headers });
          recorded.status = real.status;
          if (real.status === 412 && real.body?.error) recorded.error = real.body.error;
          if (switchAfterDocument && path === originalDocument && real.status === 200) {
            switchAfterDocument = false;
            await switchAccount(sibling);
          }
          return route.fulfill({ status: real.status, headers: real.headers, body: real.raw });
        });

        await page.goto(origin + '/');
        // Wait for the authenticated capability before opening mobile history.
        // Initial conversation selection closes it during the first load.
        await page.locator('#owner-timeline-link:not([hidden])').waitFor({ state: 'attached' });
        if (width === 390 && !(await page.locator('#owner-timeline-link').isVisible()))
          await page.locator('#history-toggle').click();
        await page.locator('#owner-timeline-link').click();
        await page.waitForURL(origin + '/timeline');
        await page.locator('#timeline-items > li').nth(19).waitFor();
        const calls = () => requests.filter((req) => req.path.startsWith('/api/owner-timeline'));
        const bodyCalls = () =>
          requests.filter((req) => req.path.endsWith('/body')).map((req) => req.path);
        assert.equal(calls().length, 1, 'one initial list');
        assert.equal(calls()[0].binding, undefined, 'the initial marker is server-issued');
        assert.deepEqual(bodyCalls(), [], 'no eager body reads');
        assert.equal(await page.locator('#timeline-items > li').count(), 20);
        assert.equal(await page.getByText('Sibling browser fixture.', { exact: true }).count(), 0);
        assert.match(
          await page.locator('#timeline-items > li').last().innerText(),
          /Other conversation/
        );

        const active = page.locator('#timeline-items > li').last();
        await active.locator('summary').click();
        await active.getByText('原回答尚未发布。', { exact: true }).waitFor();
        assert.deepEqual(bodyCalls(), [bodyPath(second, sameMessage)]);
        await active.locator('summary').click();

        await page.getByRole('button', { name: '加载更早的对话' }).click();
        const original = page
          .locator('#timeline-items > li')
          .filter({ hasText: 'Browser original fixture:' });
        await original.waitFor();
        assert.equal(await page.locator('#timeline-items > li').count(), 21);
        assert.equal(calls().length, 2);
        assert.equal(calls()[1].binding, ownerBinding);
        assert.match(calls()[1].path, /^\/api\/owner-timeline\?limit=20&cursor=/);
        assert.equal(await original.locator('.timeline-question').textContent(), question);
        assert.equal(await original.locator('img').count(), 0);
        assert.equal(
          await original.getByRole('link', { name: '打开原会话' }).getAttribute('href'),
          originalHref
        );
        await original.locator('summary').click();
        await original
          .locator('.markdown-body strong')
          .getByText('answer', { exact: true })
          .waitFor();
        assert.deepEqual(bodyCalls(), [
          bodyPath(second, sameMessage),
          bodyPath(first, sameMessage)
        ]);
        assert.equal(
          await original.locator('.markdown-body').innerText(),
          'Canonical answer for the browser fixture.'
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true
        );
        assert.equal(requests.filter((req) => req.path.includes('?turns=50&through=')).length, 0);

        const pinned = original.getByRole('link', { name: '打开原会话' });
        await pinned.click();
        await page.waitForURL(origin + originalHref);
        const originalTurn = page.locator('[data-turn-id="' + sameMessage + '"]');
        await originalTurn.waitFor();
        await originalTurn.getByText('Browser original fixture:', { exact: false }).waitFor();
        assert.equal(requests.filter((req) => req.path === usagePath).length, 0);
        await originalTurn.getByText('模型用量', { exact: true }).click();
        await originalTurn
          .getByText('请求 1 · 第 1 组 · 输入 17 · 输出 8 · 合计 25', { exact: true })
          .waitFor();
        assert.ok(
          requests.some(
            (req) =>
              req.path === usagePath &&
              req.method === 'GET' &&
              req.status === 200 &&
              req.binding === ownerBinding
          )
        );
        assert.equal(
          await page.locator('#composer').count(),
          1,
          'same Owner gets original controls'
        );
        assert.ok(
          requests.some(
            (req) => req.path === detailPath && req.binding === ownerBinding && req.status === 200
          )
        );
        assert.equal(await page.getByText('Sibling browser fixture.', { exact: true }).count(), 0);

        if (width === 1280) {
          const switchNotice = page.getByText('工作台已切换，原时间线已清除。', { exact: true });
          const reset = page.getByRole('button', { name: '刷新到最新', exact: true });
          const older = page.getByRole('button', { name: '加载更早的对话' });

          await page.goto(origin + '/timeline');
          await older.click();
          await pinned.waitFor();
          await switchAccount(sibling);
          const staleStart = requests.length;
          await pinned.click();
          await page.getByRole('heading', { name: '工作台已切换，未打开原会话。' }).waitFor();
          assert.equal(await page.locator('#composer').count(), 0, 'no controls from sibling');
          assert.equal(
            await page.getByText('Sibling browser fixture.', { exact: true }).count(),
            0
          );
          assert.ok(
            requests
              .slice(staleStart)
              .some((req) => req.path === originalDocument && req.status === 412)
          );
          assert.equal(
            requests.slice(staleStart).some((req) => req.path === detailPath),
            false
          );

          // Also change the active account after A’s shell is authorized but
          // before its first JS read. The binding survives into that read.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await older.click();
          await pinned.waitFor();
          const bootstrapStart = requests.length;
          switchAfterDocument = true;
          await pinned.click();
          await page.waitForURL(origin + '/timeline#workspace-changed');
          await switchNotice.waitFor();
          assert.equal(await page.locator('#composer').count(), 0);
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.ok(
            requests
              .slice(bootstrapStart)
              .some(
                (req) =>
                  req.path === '/api/workspace' &&
                  req.binding === ownerBinding &&
                  req.status === 412
              )
          );
          assert.equal(
            requests.slice(bootstrapStart).some((req) => req.path === detailPath),
            false
          );

          // An account change in another tab updates the shared HttpOnly cookie
          // while this tab still holds A's original question and address.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await page.getByRole('button', { name: '加载更早的对话' }).click();
          await original.waitFor();
          await switchAccount(sibling);
          await original.locator('summary').click();
          await switchNotice.waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.equal(
            await page.getByText('Sibling canonical answer.', { exact: true }).count(),
            0
          );
          assert.deepEqual(requests.at(-1), {
            path: bodyPath(first, sameMessage),
            method: 'GET',
            binding: ownerBinding,
            status: 412,
            error: 'OWNER_TIMELINE_WORKSPACE_CHANGED'
          });
          await reset.click();
          const newOwner = page
            .locator('#timeline-items > li')
            .filter({ hasText: 'Sibling browser fixture.' });
          await newOwner.locator('summary').click();
          await newOwner.getByText('Sibling canonical answer.', { exact: true }).waitFor();
          assert.equal(requests.at(-1).binding, siblingBinding);

          // The same switch while paging must also clear A rather than retain
          // the old rows as it would for an ordinary, same-scope stale cursor.
          await switchAccount(owner);
          await page.goto(origin + '/timeline');
          await older.waitFor();
          await switchAccount(sibling);
          await older.click();
          await switchNotice.waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
          assert.equal(calls().at(-1).status, 412);
          assert.equal(calls().at(-1).binding, ownerBinding);

          await switchAccount(owner);
          const directory = join(ownerDir, 'conversations', first, 'messages');
          await rename(directory, directory + '-unavailable');
          try {
            await page.goto(origin + '/timeline');
            await page.getByText('暂时无法读取对话，已有内容不受影响。', { exact: true }).waitFor();
            assert.equal(await page.getByText('还没有普通对话。', { exact: true }).count(), 0);
          } finally {
            await rename(directory + '-unavailable', directory);
          }
          await page.getByRole('button', { name: '重试读取', exact: true }).click();
          await page.locator('#timeline-items > li').nth(19).waitFor();
          await browserContext.clearCookies();
          await page.getByRole('button', { name: '加载更早的对话' }).click();
          await page.getByText('请返回工作台登录后查看。', { exact: true }).waitFor();
          assert.equal(await page.locator('#timeline-items > li').count(), 0);
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        assert.deepEqual(
          requests.filter((req) => !['GET', 'HEAD'].includes(req.method)),
          []
        );
      } finally {
        await browserContext.close();
      }
    }
    assert.equal(f.modelCalls(), 2, 'reads never reran either seeded provider fixture');
  }
);

test(
  'Workspace recovery follows CLI checkpoints, rejects stale authority and never replays an effect',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 60_000 },
  async (t) => {
    const f = await fixture(t, 4);
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const { projectId } = await inspectResearchProject({ projectDir });
    const conversationId = 'recovery';
    const path = '/api/conversations/' + conversationId;
    for (const dir of [projectDir, f.projectDir(sibling)])
      await createConversation({ projectDir: dir, conversationId });
    const post = (messageId, action, body, subject = owner, headers) =>
      f.request(path + '/messages/' + messageId + '/' + action, {
        subject,
        method: 'POST',
        body,
        headers
      });
    const detail = async (id) => {
      const reply = await f.read(path + '?turns=50&through=' + id);
      assert.equal(reply.status, 200);
      return reply.body.messages.at(-1);
    };
    const seed = async (id) => {
      const { runId } = await submit(projectDir, conversationId, id, 'Original question ' + id);
      const store = await openNativePostgresSession({
        directory: join(projectDir, 'sessions', runId),
        existingOnly: true,
        postgres: { connectionString: postgres, namespace: runId, workspace: projectId },
        leaseMs: 30000
      });
      t.after(() => store.close());
      const claim = await store.claimAsync(runId, 'independent-worker');
      const before = await store.inspectAsync(runId);
      return { runId, claim, before, store };
    };
    const check = async (id, runId, reason, expected) => {
      const { recovery } = await inspectResearchRecovery({ projectDir, runId });
      assert.equal(
        recovery.reason,
        reason,
        id + ':' + recovery.status + ':' + recovery.code + ':' + recovery.reason
      );
      assert.equal(recovery.canResume, expected !== undefined);
      const turn = await detail(id);
      assert.equal(turn.runId, runId);
      assert.equal(turn.recoveryAction, expected);
      const progress = await f.read(path + '/messages/' + id + '/progress/events');
      assert.equal(progress.status, 200);
      assert.equal(
        progress.body.snapshot.execution,
        {
          'original-checkpoint-safe': 'recoverable',
          'original-lease-active': 'active',
          'original-question-pending': 'awaiting-response',
          'model-outcome-unknown': 'interrupted',
          'tool-outcome-unknown': 'interrupted',
          'user-cancelled': 'cancelled',
          'already-terminal': 'completed'
        }[reason],
        id
      );
      if (!expected) {
        assert.equal((await post(id, 'work', { expectedRunId: runId })).status, 409);
        assert.deepEqual((await inspectResearchRecovery({ projectDir, runId })).recovery, recovery);
      }
    };
    const first = await submit(
      projectDir,
      conversationId,
      'interrupted',
      'Original interrupted question'
    );
    const binding = { expectedRunId: first.runId };
    const stop = new AbortController();
    let completedCalls = 0;
    const paused = await workConversationMessage({
      projectDir,
      conversationId,
      messageId: 'interrupted',
      apiKey: 'fixture-local-key',
      hostSignal: stop.signal,
      onCheckpoint({ phase }) {
        if (phase === 'proposal-sealed') stop.abort();
      },
      async fetchImpl() {
        completedCalls++;
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Sealed before interruption.' },
              finish_reason: 'stop'
            }
          ]
        });
      }
    });
    assert.equal(paused.workerStatus, 'interrupted');
    assert.equal(paused.run.snapshot.phase, 'proposal-sealed');
    assert.equal(completedCalls, 1);
    await check('interrupted', first.runId, 'original-checkpoint-safe', 'resume');
    const other = await submit(
      f.projectDir(sibling),
      conversationId,
      'interrupted',
      'Other account.'
    );
    assert.notEqual(other.runId, first.runId);
    const scope = (await f.read(timelinePath)).headers[scopeHeader];
    assert.equal(
      (await post('interrupted', 'work', binding, sibling, { [scopeHeader]: scope })).status,
      412
    );
    assert.equal((await post('interrupted', 'work', binding, sibling)).status, 412);
    assert.equal((await post('interrupted', 'work', {})).status, 400);
    assert.equal((await post('interrupted', 'work', { runId: first.runId })).status, 400);

    const waiting = await submit(projectDir, conversationId, 'waiting', 'Compare my chosen fund.', {
      researchDepth: 'standard',
      enableOwnerClarification: true
    });
    let clarifications = 0;
    await workConversationMessage({
      projectDir,
      conversationId,
      messageId: 'waiting',
      apiKey: 'fixture-local-key',
      async fetchImpl() {
        clarifications++;
        return Response.json({
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    type: 'function',
                    id: 'ask',
                    function: { name: 'ask_response', arguments: '{"question":"Which fund?"}' }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        });
      }
    });
    assert.equal(clarifications, 1);
    await check('waiting', waiting.runId, 'original-question-pending');
    const unknown = await seed('unknown');
    await unknown.claim.reserveAsync('model', {
      ...unknown.before.snapshot,
      phase: 'model-reserved',
      rounds: 1
    });
    await unknown.claim.releaseAsync();
    await check('unknown', unknown.runId, 'model-outcome-unknown');
    const tool = await seed('tool');
    await tool.claim.reserveAsync('tool', {
      ...tool.before.snapshot,
      phase: 'tool-dispatched',
      proposal: {
        kind: 'calls',
        calls: [{ name: 'public_web_read', id: 'pending', arguments: {} }]
      },
      cursor: 0
    });
    await tool.claim.releaseAsync();
    await check('tool', tool.runId, 'tool-outcome-unknown');
    const cancelled = await seed('cancelled');
    await cancelled.claim.releaseAsync();
    assert.equal((await post('cancelled', 'cancel', {})).status, 200);
    await check('cancelled', cancelled.runId, 'user-cancelled');
    // A once-valid action is stale after a different process acquires a lease.
    const busy = await seed('lease');
    await busy.claim.releaseAsync();
    await check('lease', busy.runId, 'original-checkpoint-safe', 'resume');
    const lease = await busy.store.claimAsync(busy.runId, 'other-worker');
    await check('lease', busy.runId, 'original-lease-active');
    assert.equal(f.modelCalls(), 0);
    f.allowFixtureModel();
    if (playwright) {
      const { chromium } = await import(playwright);
      const browser = await chromium.launch({
        executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium'
      });
      let closing = false;
      const pendingRoutes = new Set();
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
        page.setDefaultTimeout(8000);
        await page.route('**/*', (route) => {
          if (closing) return route.abort().catch(() => {});
          const forward = (async () => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin) return route.abort();
            const headers = await request.allHeaders();
            if (closing) return;
            const result = await f.request(url.pathname + url.search, {
              subject: owner,
              method: request.method(),
              ...(headers[scopeHeader] ? { headers: { [scopeHeader]: headers[scopeHeader] } } : {}),
              ...(request.postData() ? { body: request.postDataJSON() } : {})
            });
            if (!closing) {
              try {
                await route.fulfill({
                  status: result.status,
                  headers: result.headers,
                  body: result.raw
                });
              } catch (error) {
                if (!closing) throw error;
              }
            }
          })();
          pendingRoutes.add(forward);
          return forward.finally(() => pendingRoutes.delete(forward));
        });
        await page.goto(
          origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~cancelled'
        );
        await page.locator('[data-turn-id="cancelled"]').waitFor();
        const button = page.getByRole('button', { name: '继续原任务', exact: true });
        assert.equal(await button.count(), 1);
        assert.equal(
          await page
            .locator('[data-turn-id="interrupted"]')
            .getByRole('button', { name: '继续原任务' })
            .count(),
          1
        );
        const acknowledged = page.waitForResponse((response) =>
          response.url().endsWith('/interrupted/work')
        );
        await button.click();
        assert.equal((await acknowledged).status(), 202);
      } finally {
        // Stop Playwright polling and drain callbacks while the account HTTP fixture is alive.
        closing = true;
        const inFlight = [...pendingRoutes];
        try {
          await browser.close();
        } finally {
          await Promise.allSettled(inFlight);
        }
      }
    } else {
      assert.equal((await post('interrupted', 'work', binding)).status, 202);
    }
    const output = path + '/messages/interrupted/body';
    // A durable publication can precede final lease settlement.
    let published = await f.read(output);
    for (let i = 0; i < 100 && published.body?.status !== 'completed'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      published = await f.read(output);
    }
    assert.equal(published.status, 200);
    assert.equal(published.body.status, 'completed');
    assert.equal(published.body.body.text, 'Sealed before interruption.');
    await check('interrupted', first.runId, 'already-terminal');
    assert.deepEqual((await f.read(output)).body, published.body);
    assert.equal(
      f.modelCalls(),
      0,
      'completion uses the original sealed result without another dispatch'
    );
    const finished = await inspectResearchTask({ projectDir, runId: first.runId });
    assert.deepEqual(finished.run.rootUsage, paused.run.rootUsage);
    await lease.releaseAsync();
  }
);
