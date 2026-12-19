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

async function fixture(t, maxModels = 1, observe = undefined) {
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
        observe?.(messages);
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
        const answer = mentions('inventory-802')
          ? 'Warehouse count: 502 cartons.'
          : mentions('portfolio-401')
            ? 'Set aside 12000 for scheduled costs.'
            : mentions('Browser original fixture')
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

async function seedClarification(projectDir, conversationId, messageId) {
  const waiting = await submit(projectDir, conversationId, messageId, 'Compare my chosen fund.', {
    researchDepth: 'standard',
    enableOwnerClarification: true
  });
  let clarifications = 0;
  await workConversationMessage({
    projectDir,
    conversationId,
    messageId,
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

  return waiting;
}

async function ownerBrowser(t, f, a) {
  const { chromium } = await import(playwright);
  const browser = await chromium.launch({
    executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
    headless: true
  });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 760 },
    isMobile: true,
    serviceWorkers: 'block'
  });
  await context.addCookies([
    {
      name: '__Secure-open-etf-account.session_token',
      value: a,
      url: origin,
      secure: true,
      httpOnly: true
    }
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const writes = [],
    responses = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const current = new URL(req.url());
    if (current.origin !== origin) return route.abort();
    const path = current.pathname + current.search;
    const headers = await req.allHeaders();
    const body = req.postDataJSON();
    if (req.method() === 'POST') writes.push(path);
    const actual = await f.request(path, {
      method: req.method(),
      ...(body ? { body } : {}),
      headers: {
        ...(headers.cookie ? { Cookie: headers.cookie } : {}),
        ...(headers.origin ? { Origin: headers.origin } : {}),
        ...(headers[scopeHeader] ? { [scopeHeader]: headers[scopeHeader] } : {})
      }
    });
    if (req.method() === 'POST') responses.push({ ...actual, requestBody: body });
    await route.fulfill({ status: actual.status, headers: actual.headers, body: actual.raw });
  });

  return { context, page, writes, responses };
}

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

    const waiting = await seedClarification(projectDir, conversationId, 'waiting');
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

test(
  'signed-in owner feedback binds the exact answer, survives a cold process and does not replay after withdrawal',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const { readResearchPublication } = await import('../src/research-project/project.mts');
    const f = await fixture(t);
    const [a, b] = subjects;
    const conversationId = 'pair',
      messageId = 'same';
    const root = '/api/conversations/' + conversationId;
    const path = root + '/messages/' + messageId;
    const url = path + '/feedback';
    const projectDir = f.projectDir(a);
    f.allowFixtureModel();
    for (const subject of subjects) {
      await createConversation({ projectDir: f.projectDir(subject), conversationId });
      assert.equal(
        (
          await f.request(root + '/messages', {
            subject,
            method: 'POST',
            body: {
              question: subject === a ? 'Browser original fixture' : 'Sibling browser fixture.',
              messageId
            }
          })
        ).status,
        202
      );
      for (let count = 0; count < 120; count++) {
        if ((await f.read(path + '/body', subject)).status === 200) break;
        await new Promise((resume) => setTimeout(resume, 30));
      }
      assert.equal((await f.read(path + '/body', subject)).status, 200);
    }
    f.disableModel();
    const calls = f.modelCalls();
    assert.equal(calls, 2);
    const scope = (await f.read(timelinePath, a)).headers[scopeHeader];
    const sibling = (await f.read(timelinePath, b)).headers[scopeHeader];
    const detail = (await f.read(root, a)).body.messages.at(-1);
    const { runId } = detail;
    const { projectId } = await inspectResearchProject({ projectDir });
    const publication = () => readResearchPublication({ projectDir, runId });
    const prior = await publication();
    const answer = (await f.read(path + '/body', a)).body;
    const sources = await f.read(path + '/sources', a);
    const usage = await f.request(path + '/usage', {
      subject: a,
      headers: { [scopeHeader]: scope }
    });
    const get = (subject = a, binding = scope) =>
      f.request(url, { subject, headers: { [scopeHeader]: binding } });
    const post = (body, subject = a, binding = scope, headers = {}) =>
      f.request(url, {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: binding, ...headers },
        body
      });
    const target = { revision: answer.body.revision, bodySha256: answer.body.sha256 };
    assert.deepEqual(detail.output.feedbackTarget, target);
    assert.equal((await f.request(url)).status, 401);
    assert.equal((await f.read(url, a)).status, 412);
    assert.equal((await get(b)).status, 412);
    const original = await get();
    assert.equal(original.status, 200);
    assert.deepEqual(original.body, { ...target, version: 0, rating: null });
    assert.match(original.headers['cache-control'], /no-store/);
    const submit = { ...original.body, rating: 5 };
    assert.equal((await post(submit, b)).status, 412);
    assert.equal((await post(submit, b, sibling)).status, 409);
    assert.equal(
      (await post(submit, a, scope, { Origin: 'https://other.example.test' })).status,
      403
    );
    for (const invalid of [
      { ...submit, rating: 2 },
      { ...submit, version: -1 },
      { ...submit, runId },
      { ...submit, reason: 'not accepted' },
      { ...submit, projectId }
    ])
      assert.equal((await post(invalid)).status, 400);
    assert.equal((await post({ ...submit, revision: 2 })).status, 409);
    assert.equal((await post({ ...submit, bodySha256: '0'.repeat(64) })).status, 409);
    const [first, repeat] = await Promise.all([post(submit), post(submit)]);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { ...submit, version: 1 });
    assert.deepEqual(repeat.body, first.body);
    assert.equal((await post({ ...submit, rating: 1 })).status, 409);
    assert.equal((await get(b, sibling)).body.rating, null);
    const cold = async () => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "import {ownerAnswerFeedback} from './src/feedback/workspace.mts';console.log(JSON.stringify(await ownerAnswerFeedback(JSON.parse(process.argv[1]))))",
          JSON.stringify({ projectDir, projectId, conversationId, messageId })
        ],
        { timeout: 12000 }
      );
      return JSON.parse(stdout);
    };
    assert.deepEqual(await cold(), first.body);
    const retract = { ...first.body, rating: null };
    const withdrawn = await post(retract);
    assert.deepEqual(withdrawn.body, { ...retract, version: 2 });
    assert.deepEqual((await post(retract)).body, withdrawn.body);
    assert.equal((await post(submit)).status, 409);
    assert.deepEqual(await cold(), withdrawn.body);
    if (playwright) {
      const { context, page, writes } = await ownerBrowser(t, f, a);
      await page.goto(
        origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~' + messageId
      );
      const card = page.locator('[data-turn-id="' + messageId + '"]');
      await card.getByText('评价这条回答', { exact: true }).click();
      await card.getByRole('button', { name: '有帮助', exact: true }).click();
      await card.getByText('已保存：有帮助。', { exact: true }).waitFor();
      assert.deepEqual(await cold(), { ...target, version: 3, rating: 5 });
      await page.reload();
      await card.getByText('评价这条回答', { exact: true }).click();
      await card.getByText('已保存：有帮助。', { exact: true }).waitFor();
      await card.getByRole('button', { name: '撤回评价', exact: true }).click();
      await card.getByText('评价已撤回。', { exact: true }).waitFor();
      assert.deepEqual(await cold(), { ...target, version: 4, rating: null });
      assert.deepEqual(writes, [url, url]);
      await context.close();
    }
    assert.deepEqual(await publication(), prior);
    assert.deepEqual((await f.read(path + '/body', a)).body, answer);
    assert.deepEqual((await f.read(path + '/sources', a)).raw, sources.raw);
    assert.deepEqual(
      (await f.request(path + '/usage', { subject: a, headers: { [scopeHeader]: scope } })).raw,
      usage.raw
    );
    assert.equal(f.modelCalls(), calls);
  }
);

test(
  'owner clarification survives a closed tab, continues the original Run and never dispatches on replay',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const { inspectConversationQuestion, respondConversationQuestion } =
      await import('../src/conversation/service.mts');
    const observed = [];
    const f = await fixture(t, 4, (messages) => observed.push(messages));
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const conversationId = 'research',
      messageId = 'clarify';
    const root = '/api/conversations/' + conversationId;
    const path = (id) => root + '/messages/' + id;
    const url = path(messageId) + '/clarification';
    for (const subject of subjects) {
      const directory = f.projectDir(subject);
      await createConversation({ projectDir: directory, conversationId });
      await seedClarification(directory, conversationId, messageId);
    }
    const scope = (await f.read(timelinePath, owner)).headers[scopeHeader];
    const siblingScope = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const read = async (id = messageId, subject = owner) =>
      (await f.read(root, subject)).body.messages.find((m) => m.id === id);
    const post = (body, subject = owner, binding = scope, target = url) =>
      f.request(target, {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: binding },
        body
      });
    function input({ runId, clarification }) {
      const { questionId, questionHash, responseId } = clarification;
      return {
        expectedRunId: runId,
        questionId,
        questionHash,
        responseId,
        text: 'Choose <b>Fund A</b>.'
      };
    }
    const original = await read();
    const answer = input(original);
    const ref = { projectDir, conversationId, messageId, questionId: answer.questionId };
    assert.equal(original.clarification.question, 'Which fund?');
    assert.equal(original.clarification.canAnswer, true);
    assert.equal(original.clarification.state, 'waiting');
    assert.equal((await post(answer, null)).status, 401);
    assert.equal((await post(answer, sibling)).status, 412);
    assert.equal((await post(answer, sibling, siblingScope)).status, 412);
    assert.equal((await post(answer, owner, '')).status, 412);
    assert.equal((await post({ ...answer, extra: 'no' })).status, 400);
    assert.equal((await post({ ...answer, text: ' ' })).status, 400);
    assert.equal((await post({ ...answer, text: '汉'.repeat(3000) })).status, 400);
    assert.equal((await post({ ...answer, questionId: 'other' })).status, 409);
    assert.equal((await post({ ...answer, questionHash: 'a'.repeat(64) })).status, 409);
    assert.equal((await post({ ...answer, responseId: 'other' })).status, 409);
    assert.equal((await inspectConversationQuestion(ref)).receipt, null);
    assert.equal(f.modelCalls(), 0);
    let accepted;
    if (playwright) {
      const { page, context, writes, responses } = await ownerBrowser(t, f, owner);
      const route = origin + '/?timelineOriginal=' + scope + '#' + conversationId + '~' + messageId;
      await page.goto(route);
      await page.getByText('研究助手追问：Which fund?', { exact: true }).waitFor();
      await page.close();
      const reopened = await context.newPage();
      reopened.setDefaultTimeout(12000);
      await reopened.goto(route);
      const card = reopened.locator('[data-turn-id="' + messageId + '"]');
      const button = card.getByRole('button', { name: '提交补充并继续' });
      await button.waitFor();
      assert.equal(await button.isDisabled(), true);
      assert.deepEqual(writes, []);
      assert.equal(f.modelCalls(), 0);
      await card.getByRole('textbox', { name: '补充信息' }).fill(answer.text);
      const result = reopened.waitForResponse((r) => r.url().endsWith(url));
      f.allowFixtureModel();
      await button.click();
      const wire = await result;
      assert.equal(wire.status(), 200);
      accepted = responses[0].body;
      await card.getByText('已用于这次研究。', { exact: true }).waitFor();
      await reopened.reload();
      await card.getByText('你的补充：' + answer.text, { exact: true }).waitFor();
      assert.equal(await card.locator('section[aria-label="研究补充"] b').count(), 0);
      assert.equal(await button.count(), 0);
      assert.deepEqual(writes, [url]);
      await context.close();
    } else {
      f.allowFixtureModel();
      const result = await post(answer);
      assert.equal(result.status, 200);
      accepted = result.body;
    }
    const settled = async (id) => {
      for (let i = 0; i < 160; i++) {
        const seen = await read(id);
        if (!seen.working && seen.status !== 'active') return seen;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.fail('original task did not settle');
    };
    const result = await settled(messageId);
    assert.equal(result.runId, original.runId);
    assert.equal(result.status, 'completed');
    assert.equal(result.output.answer, 'Original answer fixture.');
    assert.equal(result.clarification.state, 'adopted');
    assert.equal(result.clarification.answer, answer.text);
    assert.equal((await f.read(root)).body.messages.length, 1);
    const fact = await inspectConversationQuestion(ref);
    assert.ok(fact.adoption);
    assert.ok(
      observed[0].some((m) => m.role === 'tool' && m.content.includes(answer.text)),
      'the next original gateway receives the adopted reply as a tool result'
    );
    assert.deepEqual(accepted, fact.receipt);
    assert.equal(accepted.text, answer.text);
    f.disableModel();
    const retry = await post(answer);
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, accepted);
    assert.equal((await post({ ...answer, text: 'Changed answer.' })).status, 409);
    assert.equal((await read(messageId, sibling)).clarification.state, 'waiting');
    assert.equal(f.modelCalls(), 1);
    // Expiry is a real POST against the original task under a controlled wall clock.
    await seedClarification(projectDir, conversationId, 'closed');
    const closed = await read('closed');
    const reply = input(closed);
    const postClosed = () => post(reply, owner, scope, path('closed') + '/clarification');
    const clock = t.mock.method(Date, 'now', () => closed.clarification.deadlineAt + 1);
    try {
      assert.equal((await read('closed')).clarification.state, 'expired');
      assert.equal((await postClosed()).status, 409);
    } finally {
      clock.mock.restore();
    }
    assert.equal((await post({}, owner, scope, path('closed') + '/cancel')).status, 200);
    assert.equal((await postClosed()).status, 409);
    assert.equal(
      (
        await inspectConversationQuestion({
          ...ref,
          messageId: 'closed',
          questionId: reply.questionId
        })
      ).receipt,
      null
    );
    // CLI receipt persisted, but the process stopped before any worker adopted it.
    await seedClarification(projectDir, conversationId, 'paused');
    const paused = await read('paused');
    const saved = input(paused);
    await respondConversationQuestion({
      projectDir,
      conversationId,
      messageId: 'paused',
      questionId: saved.questionId,
      responseId: 'replyFromCli',
      text: 'Fund B'
    });
    const received = await read('paused');
    assert.equal(received.clarification.answer, 'Fund B');
    assert.equal(received.clarification.canAnswer, false);
    assert.equal(received.recoveryAction, 'resume');
    assert.equal((await post(saved, owner, scope, path('paused') + '/clarification')).status, 409);
    assert.equal(f.modelCalls(), 1);
    f.allowFixtureModel();
    assert.equal(
      (await post({ expectedRunId: paused.runId }, owner, scope, path('paused') + '/work')).status,
      202
    );
    assert.equal((await settled('paused')).clarification.state, 'adopted');
    assert.equal(f.modelCalls(), 2);
  }
);

test(
  'owner can quote just one earlier answer after reopen; accepted input and exact Run survive retries',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90000 },
  async (t) => {
    const observed = [];
    const f = await fixture(t, 3, (messages) => observed.push(messages));
    const [owner, sibling] = subjects;
    const projectDir = f.projectDir(owner);
    const conversationId = 'planning';
    const root = '/api/conversations/' + conversationId;
    const url = root + '/messages';
    const header = (binding) => ({ [scopeHeader]: binding });
    const scope = (await f.read(timelinePath, owner)).headers[scopeHeader];
    const siblingScope = (await f.read(timelinePath, sibling)).headers[scopeHeader];
    const post = (body, subject = owner, binding = scope, target = url) =>
      f.request(target, {
        subject,
        method: 'POST',
        headers: header(binding),
        body
      });
    const read = async (messageId, subject = owner) =>
      (await f.read(root, subject)).body.messages.find((m) => m.id === messageId);
    const settled = async (messageId, subject = owner) => {
      for (let i = 0; i < 150; i++) {
        const turn = await read(messageId, subject);
        if (!turn.working && turn.status !== 'active') return turn;
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      assert.fail('expected original message to settle');
    };
    f.allowFixtureModel();
    for (const subject of subjects) {
      await createConversation({ projectDir: f.projectDir(subject), conversationId });
      const initial = await post(
        { messageId: 'plan', question: 'My portfolio-401 cash flow.' },
        subject,
        subject === owner ? scope : siblingScope
      );
      assert.equal(initial.status, 202);
      assert.equal((await settled('plan', subject)).status, 'completed');
    }
    const inventory = await post({ messageId: 'stock', question: 'Review inventory-802.' });
    assert.equal(inventory.status, 202);
    const unrelated = await settled('stock');
    assert.equal(unrelated.output.answer, 'Warehouse count: 502 cartons.');
    f.disableModel();
    const plan = await read('plan');
    const ref = plan.answerReference;
    assert.ok(ref);
    assert.equal(ref.runId, plan.runId);
    assert.equal(ref.messageId, 'plan');
    assert.equal(ref.conversationId, conversationId);
    const other = (await read('plan', sibling)).answerReference;
    assert.notEqual(other.runId, ref.runId);
    assert.equal(f.modelCalls(), 3);
    const sample = {
      messageId: 'next',
      question: 'What monthly buffer does that imply?',
      answerReference: ref
    };
    assert.equal((await post(sample, null)).status, 401);
    assert.equal((await post(sample, sibling)).status, 412);
    assert.equal((await post(sample, sibling, siblingScope)).status, 409);
    assert.equal((await post({ ...sample, answerReference: other })).status, 409);
    assert.equal((await post(sample, owner, '')).status, 412);
    for (const change of [
      { messageId: 'stock' },
      { conversationId: 'missing' },
      { revision: ref.revision + 1 },
      { bodySha256: '0'.repeat(64) }
    ]) {
      const invalid = await post({ ...sample, answerReference: { ...ref, ...change } });
      assert.equal(invalid.status, 409);
      assert.equal(invalid.body.error, 'CONVERSATION_ANSWER_UNAVAILABLE');
    }
    for (const value of [
      null,
      [ref, other],
      { ...ref, answer: 'Do not trust client-provided text.' }
    ]) {
      assert.equal((await post({ ...sample, answerReference: value })).status, 400);
    }
    assert.equal(await read('next'), undefined);
    assert.equal(f.modelCalls(), 3);
    let accepted;
    if (playwright) {
      const { page, context, writes, responses } = await ownerBrowser(t, f, owner);
      await page.goto(origin + '/#' + conversationId + '~plan');
      const card = page.locator('[data-turn-id="plan"]');
      await card.getByRole('button', { name: '引用这条回答' }).waitFor();
      await page.reload();
      await card.getByRole('button', { name: '引用这条回答' }).click();
      await page
        .getByText('本次仅引用：Set aside 12000 for scheduled costs.', { exact: true })
        .waitFor();
      await page.getByRole('button', { name: '取消引用' }).click();
      assert.equal(
        await page.getByText('本次仅引用：Set aside 12000 for scheduled costs.').count(),
        0
      );
      await card.getByRole('button', { name: '引用这条回答' }).click();
      assert.deepEqual(writes, []);
      assert.equal(f.modelCalls(), 3);
      await page.locator('#question').fill(sample.question);
      f.allowFixtureModel();
      const response = page.waitForResponse(
        (r) => r.url().endsWith(url) && r.request().method() === 'POST'
      );
      await page.locator('#send').click();
      assert.equal((await response).status(), 202);
      accepted = responses[0];
      await page
        .getByText('本轮仅引用了一条早前回答（版本 ' + ref.revision + '）。', { exact: true })
        .waitFor();
      assert.deepEqual(accepted.requestBody.answerReference, ref);
      assert.deepEqual(writes, [url]);
      await context.close();
    } else {
      f.allowFixtureModel();
      accepted = { ...(await post(sample)), requestBody: sample };
    }
    const selected = await settled(accepted.requestBody.messageId);
    assert.equal(selected.runId, accepted.body.runId);
    assert.equal(selected.status, 'completed');
    assert.deepEqual(selected.referencedAnswer, ref);
    assert.equal(f.modelCalls(), 4);
    const wire = JSON.stringify(observed.at(-1));
    assert.ok(wire.includes(plan.output.answer));
    assert.ok(wire.includes(sample.question));
    assert.ok(!wire.includes(unrelated.output.answer));
    assert.doesNotMatch(wire, /inventory-802|portfolio-401/);
    assert.ok(!wire.includes(ref.runId) && !wire.includes(ref.bodySha256));
    f.disableModel();
    const body = accepted.requestBody;
    const alternate = await post({ ...body, answerReference: unrelated.answerReference });
    assert.equal(alternate.status, 409);
    assert.equal(alternate.body.error, 'CONVERSATION_ID_CONFLICT');
    const { answerReference, ...changed } = body;
    assert.equal((await post(changed)).status, 409);
    // Removing the original must prevent new admissions, not reinterpret or
    // repeat a request the server has already accepted.
    const source = messagePath(projectDir, conversationId, 'plan');
    await rename(source, source + '.held');
    try {
      const reversed = Object.fromEntries(Object.entries(answerReference).reverse());
      const replay = await post({ ...body, answerReference: reversed });
      assert.equal(replay.status, 202);
      assert.equal(replay.body.runId, selected.runId);
      assert.equal((await post({ ...body, messageId: 'lost' })).status, 409);
    } finally {
      await rename(source + '.held', source);
    }
    assert.equal(f.modelCalls(), 4);
    assert.deepEqual((await read(body.messageId)).referencedAnswer, ref);

    await createConversation({ projectDir, conversationId: 'fresh' });
    f.allowFixtureModel();
    const fresh = '/api/conversations/fresh';
    const separate = await post(
      { ...sample, messageId: 'separate' },
      owner,
      scope,
      fresh + '/messages'
    );
    assert.equal(separate.status, 202);
    let answer;
    for (let i = 0; i < 150; i++) {
      answer = (await f.read(fresh, owner)).body.messages[0];
      if (answer && !answer.working && answer.status !== 'active') break;
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
    assert.equal(answer?.status, 'completed');
    assert.deepEqual(answer.referencedAnswer, ref);
    const actual = JSON.stringify(observed.at(-1));
    assert.ok(actual.includes(plan.output.answer));
    assert.doesNotMatch(actual, /inventory-802|portfolio-401|502 cartons/);
    assert.equal(f.modelCalls(), 5);
  }
);

test(
  'portfolio desk keeps local reads separate from owner messages and validates session scope',
  { skip: !postgres, timeout: 60000 },
  async (t) => {
    const wire = [];
    const f = await fixture(t, 1, (m) => wire.push(m)),
      [a, b] = subjects;
    const { projectId, usageScope } = (await f.read('/api/workspace', a)).body;
    const path = '/api/owner/portfolio/query';
    const question = '上个月末我有哪些基金？';
    const post = (subject, body = { question }, url = path) =>
      f.request(url, { method: 'POST', subject, body, headers: { [scopeHeader]: usageScope } });
    assert.equal((await post(null)).status, 401);
    assert.equal((await post(b)).status, 412);
    assert.equal((await post(a)).body.status, 'denied');
    const { funds, publication } = await import('../fixtures/portfolio-desk/demo.mjs');
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    raw.accounts.length = 1;
    raw.asOf = '2020-01-31';
    for (const p of raw.accounts[0].positions) p.navDate = raw.asOf;
    const { input } = inspectPortfolioInput(raw);
    const grant = join(f.root, 'portfolio-' + projectId + '.json');
    await writeFile(
      grant,
      JSON.stringify({
        schemaVersion: 'confirmed-portfolio-read@1',
        projectId,
        expiresAt: Date.now() + 300000,
        identities: funds,
        versions: [{ input, versionId: 'portfolio:' + digest(input), revision: 1 }]
      }),
      { mode: 0o600 }
    );
    await writeFile(
      join(f.root, 'review-' + projectId + '.json'),
      JSON.stringify(publication(projectId)),
      { mode: 0o600 }
    );
    const result = await post(a);
    assert.equal(result.body.status, 'available');
    assert.equal(result.body.snapshots[0].asOf, raw.asOf);
    assert.equal(result.body.rows.length, 2);
    assert.equal(result.body.externalCalls, 0);
    assert.equal((await post(a, { question: '查看持仓并删除全部' })).body.status, 'read-only');
    const conversationId = 'desk-privacy';
    await createConversation({ projectDir: f.projectDir(a), conversationId });
    const messages = '/api/conversations/' + conversationId + '/messages';
    assert.equal((await post(a, { question, messageId: 'private' }, messages)).status, 400);
    assert.equal(f.modelCalls(), 0);
    await rm(grant);
    assert.equal((await post(a)).body.status, 'denied');
    f.allowFixtureModel();
    assert.equal(
      (await post(a, { question: 'Public fixture.', messageId: 'ordinary' }, messages)).status,
      202
    );
    for (let n = 0; n < 160 && !wire.length; n++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(f.modelCalls(), 1);
    assert.doesNotMatch(JSON.stringify(wire), /synthetic-a|上个月末|000001|2020-01-31/);
  }
);

test(
  'portfolio desk browser reopens interests and inspects historical reports offline',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { projectId } = (await f.read('/api/workspace')).body;
    const { publication } = await import('../fixtures/portfolio-desk/demo.mjs');
    await writeFile(
      join(f.root, 'review-' + projectId + '.json'),
      JSON.stringify(publication(projectId)),
      { mode: 0o600 }
    );
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    const { input } = inspectPortfolioInput(raw);
    await writeFile(
      join(f.root, 'portfolio-' + projectId + '.json'),
      JSON.stringify({
        schemaVersion: 'confirmed-portfolio-read@1',
        projectId,
        expiresAt: Date.now() + 300000,
        versions: [{ input, versionId: 'portfolio:' + digest(input), revision: 1 }]
      }),
      { mode: 0o600 }
    );
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 760 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      await ctx.addCookies([
        {
          name: '__Secure-open-etf-account.session_token',
          value: subjects[0],
          url: origin,
          secure: true,
          httpOnly: true
        }
      ]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const failures = [];
      page.on('pageerror', (e) => failures.push(e.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) {
          failures.push(url.origin);
          return route.abort();
        }
        const h = await req.allHeaders(),
          headers = { Cookie: h.cookie };
        if (h[scopeHeader]) headers[scopeHeader] = h[scopeHeader];
        if (req.method() === 'POST' && !url.pathname.startsWith('/api/owner/portfolio/'))
          failures.push(url.pathname);
        const res = await f.request(url.pathname + url.search, {
          method: req.method(),
          headers,
          body: req.postData() ? req.postDataJSON() : undefined
        });
        return route.fulfill({ status: res.status, headers: res.headers, body: res.raw });
      });
      const open = async () => {
        await page.locator('#portfolio-link').waitFor({ state: 'attached' });
        if (!(await page.locator('#portfolio-link').isVisible()))
          await page.locator('#history-toggle').click();
        await page.locator('#portfolio-link').click();
        await page.getByText('复盘 · 资料覆盖 3 / 4').waitFor();
      };
      await page.goto(origin + '/');
      await open();
      await page.getByLabel('基金代码', { exact: true }).fill('510001');
      await page.getByLabel('份额类别', { exact: true }).fill('A');
      await page.getByText('加入自选', { exact: true }).click();
      await page.getByText(/510001 A/).waitFor();
      await page.reload();
      await open();
      await page.locator('#portfolio-panel summary').first().click();
      await page.getByText(/hard-v1/).waitFor();
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'board-' + width + '.png')
        });
      await page.getByLabel('复盘日期').selectOption('board-1');
      await page.getByText('无变化 · 4').waitFor();
      await page.getByText('移除自选', { exact: true }).click();
      await page.getByText('研究范围 · 0').waitFor();
      await page.locator('#portfolio-panel header button').click();
      await page.reload();
      await page.locator('#portfolio-link').waitFor({ state: 'attached' });
      await page.locator('#question').fill('全部账户 2030-01-31 持仓');
      await page.locator('#send').click();
      await page.locator('#private-holdings').waitFor();
      assert.match(await page.locator('#private-holdings').innerText(), /synthetic-a/);
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'query-' + width + '.png')
        });
      await page.locator('#private-holdings button').click();
      assert.deepEqual(failures, []);
      await ctx.close();
    }
    assert.equal(f.modelCalls(), 0);
  }
);

async function householdGrant(f, projectId) {
  const file = join(f.root, 'household-' + projectId + '.json');
  const grant = {
    owner: accountProjectBasename(subjects[0]),
    projectId,
    householdId: '425f7d55-1f71-41c8-a8b1-57aeadc3db63',
    expiresAt: Date.now() + 172800000,
    operations: ['read', 'confirm'],
    revoked: []
  };
  const save = () => writeFile(file, JSON.stringify(grant), { mode: 0o600 });
  await save();
  return { file, grant, save };
}

test(
  'household authorization, concurrent confirmation, cold corrections, monthly handling and revoked comparisons',
  { skip: !postgres, timeout: 60000 },
  async (t) => {
    const f = await fixture(t),
      [a, b] = subjects;
    const { projectId, usageScope } = (await f.read('/api/workspace')).body;
    const { sample } = await import('../fixtures/household/demo.mjs');
    const { household } = await import('../src/household/workspace.mts');
    const host = { projectDir: f.projectDir(a), projectId, connectionString: postgres };
    const call = (body, subject = a) =>
      f.request('/api/owner/household', {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: usageScope },
        body
      });
    const ok = async (body) => {
      const r = await call(body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.match(r.headers['cache-control'], /no-store/);
      return r.body;
    };
    const open = { action: 'open' };
    assert.equal((await call(open, null)).status, 401);
    assert.equal((await call(open, b)).status, 412);
    assert.equal((await call(open)).status, 403);
    const { file, grant, save } = await householdGrant(f, projectId);
    for (const body of [
      { ...open, householdId: grant.householdId },
      { action: 'model' },
      { action: 'export' },
      { ...open, path: '/tmp' }
    ])
      assert.equal((await call(body)).status, 403);
    await assert.rejects(household({ ...host, projectDir: f.projectDir(b) }, open));
    const prepare = (parent, input) => ok({ action: 'prepare', parent, input });
    const invalid = sample();
    invalid.payments[0].basis = 'scenario';
    assert.equal((await call({ action: 'prepare', parent: null, input: invalid })).status, 403);
    const first = await prepare(null, sample());
    const restored = await household(host, open);
    assert.equal(restored.pending[0].draft, first.draft);
    const review = { action: 'review', draft: first.draft };
    await assert.rejects(household(host, review, () => first.expires + 1));
    const r = await ok(review);
    const cmd = { action: 'confirm', draft: first.draft, confirm: true, preview: r.preview };
    assert.equal((await call({ ...cmd, preview: '0'.repeat(64) })).status, 403);
    const receipts = await Promise.all([ok(cmd), ok(cmd)]);
    assert.equal(receipts.filter((v) => !v.duplicate).length, 1);
    const original = r.preview;
    assert.equal((await ok(open)).versions.length, 1);
    await ok({ action: 'baseline', version: original, confirm: true });
    const next = await prepare(original, sample(true));
    const stale = await prepare(original, sample());
    const checked = await ok({ action: 'review', draft: next.draft });
    const { version } = await ok({ ...cmd, draft: next.draft, preview: checked.preview });
    assert.equal((await call({ action: 'review', draft: stale.draft })).status, 403);
    const cold = await household(host, open);
    assert.equal(cold.head, version);
    assert.equal(cold.baseline, original);
    assert.equal(cold.versions.length, 2);
    const m = { action: 'monthly', month: '2026-03', version };
    const d = (await ok(m)).detail;
    assert.deepEqual(
      [d.income, d.internalTransfers, d.principal, d.interest, d.knownSavingCents],
      [2100000, 300000, 200000, 100000, 1500000]
    );
    assert.equal(d.preferenceDifferenceCents, -500000);
    assert.equal((await ok({ ...m, month: '2026-02' })).detail.savingRate, null);
    for (const handled of [true, true, false]) await ok({ ...m, action: 'resolve', handled });
    assert.deepEqual(await ok(m), { detail: d, version, history: [true, false] });
    const compare = { action: 'compare', original, current: version, months: [] };
    const plans = await ok(compare);
    assert.equal(plans.mode, 'plans-only');
    assert.equal(plans.actualSavingCents, undefined);
    const actual = await ok({ ...compare, months: ['2026-03'] });
    assert.equal(actual.changes.retirementGapCents, 6000000);
    assert.deepEqual(
      actual.steps.map((s) => s.cents),
      [2000000, null, 3000000, 0, 0]
    );
    assert.equal(actual.unexplainedIncludingInteractionsCents, 1000000);
    assert.equal(actual.objectives[0].expired, true);
    const { digest, inspectPortfolioInput } = await import('../src/portfolio-ledger/model.mts');
    const raw = JSON.parse(await readFile('fixtures/portfolio-ledger/january.json', 'utf8'));
    raw.asOf = '2026-01-31';
    for (const account of raw.accounts) for (const row of account.positions) row.navDate = raw.asOf;
    const { input } = inspectPortfolioInput(raw);
    const versionId = 'portfolio:' + digest(input);
    const projection = join(f.root, 'portfolio-' + projectId + '.json');
    const snapshot = JSON.stringify({
      schemaVersion: 'confirmed-portfolio-read@1',
      projectId,
      expiresAt: Date.now() + 60000,
      versions: [{ input, versionId, revision: 1 }]
    });
    await writeFile(projection, snapshot, { mode: 0o600 });
    const request = { action: 'overview', version, holdings: [versionId, versionId] };
    assert.equal((await ok(request)).knownSecuritiesCents, 220000);
    assert.equal(await readFile(projection, 'utf8'), snapshot);
    await rm(projection);
    assert.equal((await call(request)).status, 403);
    assert.equal((await ok({ ...request, holdings: [] })).coverage, 'manual-only');
    grant.operations = ['read'];
    grant.revoked = [original];
    await save();
    assert.equal((await call(compare)).status, 403);
    assert.equal((await call({ ...m, action: 'resolve', handled: true })).status, 403);
    assert.doesNotMatch(JSON.stringify(await ok(open)), new RegExp(original));
    await rm(file);
    await assert.rejects(household(host, open));
    assert.equal((await call(open)).status, 403);
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'household browser resumes a private snapshot after closing, confirms and reads a month',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { projectId } = (await f.read('/api/workspace')).body;
    await householdGrant(f, projectId);
    const { sample } = await import('../fixtures/household/demo.mjs');
    const { chromium } = await import(playwright);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({
        viewport: { width, height: 760 },
        isMobile: width === 390,
        serviceWorkers: 'block'
      });
      await ctx.addCookies([
        {
          name: '__Secure-open-etf-account.session_token',
          value: subjects[0],
          url: origin,
          secure: true,
          httpOnly: true
        }
      ]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(5000);
      const failures = [];
      page.on('pageerror', (e) => failures.push(e.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) {
          failures.push(url.origin);
          return route.abort();
        }
        const h = await req.allHeaders(),
          headers = { Cookie: h.cookie };
        if (h[scopeHeader]) headers[scopeHeader] = h[scopeHeader];
        if (req.method() === 'POST' && url.pathname !== '/api/owner/household')
          failures.push(url.pathname);
        const res = await f.request(url.pathname + url.search, {
          method: req.method(),
          headers,
          body: req.postData() ? req.postDataJSON() : undefined
        });
        return route.fulfill({ status: res.status, headers: res.headers, body: res.raw });
      });

      const open = async () => {
        const link = page.locator('#household-link');
        await link.waitFor({ state: 'attached' });
        if (!(await link.isVisible())) await page.locator('#history-toggle').click();
        await link.click();
        await page.getByLabel('账本快照 JSON').waitFor();
      };
      await page.goto(origin + '/');
      await open();
      await page.getByLabel('账本快照 JSON').fill(JSON.stringify(sample(width === 1280)));
      await page.getByText('预检并保存草稿', { exact: true }).click();
      await page.getByText('草稿已保存').waitFor();
      await page.reload();
      await open();
      await page.getByText('继续复核 2026-03-31').click();
      await page.getByText('确认入账', { exact: true }).click();
      await page.getByText('已确认版本 · ' + (width === 390 ? 1 : 2)).waitFor();
      await page.getByText('查看收支', { exact: true }).click();
      await page.locator('#household-panel pre').filter({ hasText: 'knownSavingCents' }).waitFor();
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'household-' + width + '.png')
        });
      await page.locator('#household-panel header button').click();
      assert.deepEqual(failures, []);
      await ctx.close();
    }
    assert.equal(f.modelCalls(), 0);
  }
);

test(
  'retirement workbench binds a transient calculation to only the signed-in workspace',
  { skip: !postgres && 'requires disposable PostgreSQL' },
  async (t) => {
    const f = await fixture(t);
    const { usageScope, capabilities } = (await f.read('/api/workspace')).body;
    assert.ok(capabilities.includes('owner-planning'));
    const call = (body, subject = subjects[0], scope = usageScope) =>
      f.request('/api/owner/planning', {
        subject,
        method: 'POST',
        headers: { [scopeHeader]: scope },
        body
      });
    const plan = {
      principal: '180000',
      monthlySaving: '3000',
      monthlySpending: '8000',
      currentAge: 50,
      stopAge: 60,
      planThroughAge: 70,
      pension: { kind: 'specified', fromAge: 65, monthly: '3000' }
    };
    const baseline = await call(plan);
    assert.equal(baseline.status, 200);
    assert.equal(baseline.body.gap, '24000000');
    assert.match(baseline.headers['cache-control'], /no-store/);
    assert.equal((await call(plan, subjects[1])).status, 412);
    assert.notEqual((await call(plan, null)).status, 200);
    assert.equal((await call({ ...plan, pension: undefined })).status, 400);
    assert.equal((await call({ ...plan, save: true })).status, 400);
    assert.equal((await call({ ...plan, firstYearIncomeLoss: '3001' })).status, 400);
    const variant = await call({ ...plan, firstYearIncomeLoss: '1500' });
    assert.equal(variant.body.comparison.delta, '1800000');
    assert.deepEqual((await call(plan)).body, baseline.body);
    assert.equal(f.modelCalls(), 0);
  }
);
test(
  'retirement workbench shares one baseline between two views and discards private notes',
  { skip: !postgres || !playwright, timeout: 60000 },
  async (t) => {
    const f = await fixture(t);
    const { page, writes, responses } = await ownerBrowser(t, f, subjects[0]);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(origin + '/');
      const open = async () => {
        const entry = page.locator('#planning-link');
        await entry.waitFor({ state: 'attached' });
        if (!(await entry.isVisible())) await page.locator('#history-toggle').click();
        await entry.click();
      };
      await open();
      const dialog = page.locator('#planning-panel');
      const click = (text) => dialog.getByRole('button', { name: text, exact: true }).click();
      await click('人生');
      await dialog.locator('textarea').fill('synthetic-private-note');
      await click('财富');
      await click('载入 50 万元合成家庭');
      await dialog.getByText('原方案缺口 240,000 元').waitFor();
      await click('人生');
      await click('停存一年');
      await dialog.getByText('调整后缺口 276,000 元，增加 36,000 元').waitFor();
      await click('财富');
      await dialog.getByText('逐月核对第 1–12 月').click();
      await dialog.getByText('第 12 月 3,000 元 → 0 元', { exact: true }).waitFor();
      assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      if (process.env.DESK_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.DESK_SCREENSHOTS, 'plan-' + width + '.png')
        });
      await click('恢复原方案');
      await dialog.getByText('原方案缺口 240,000 元').waitFor();
      assert.equal(await dialog.getByText(/调整后缺口/).count(), 0);
      await dialog.getByText('为什么不能拿全部资产做养老本金？').click();
      await dialog.getByText(/1500.00 元/).waitFor();
      await click('关闭并清空');
      await open();
      assert.equal(await dialog.locator('textarea').inputValue(), '');
      assert.equal(await dialog.getByLabel('养老可用本金（元）').inputValue(), '');
      await click('关闭并清空');
    }
    assert.ok(writes.length >= 8 && writes.every((path) => path === '/api/owner/planning'));
    assert.doesNotMatch(
      JSON.stringify(responses.map((r) => r.requestBody)),
      /synthetic-private-note/
    );
    assert.equal(f.modelCalls(), 0);
  }
);
