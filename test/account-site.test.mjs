import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { startPreparedAccountFixture } from './fixtures/account-site-fixture.mjs';

const origin = 'https://agent.example.test',
  host = new URL(origin).host;
const creds = [
  { email: 'operator-one@example.test', password: 'local-fixture-password-one' },
  { email: 'operator-two@example.test', password: 'local-fixture-password-two' }
];
const cookieName = '__Secure-open-etf-account.session_token';
const attrs = '; Path=/; HttpOnly; Secure; SameSite=Strict';
const tokenOf = (headers) => headers.get('cookie')?.split(';')[0].split('=')[1];
function fixtureAuth() {
  const active = new Map(),
    seen = [];
  let failure = false;
  return {
    seen,
    setUnavailable(v) {
      failure = v;
    },
    async getSession(headers) {
      if (failure) throw Error('test db unavailable');
      return active.get(tokenOf(headers)) ?? null;
    },
    async handler(req) {
      const path = new URL(req.url).pathname;
      seen.push({ path, ip: req.headers.get('x-forwarded-for') });
      if (path.endsWith('/email')) {
        const b = await req.json(),
          index = creds.findIndex((c) => c.email === b.email && c.password === b.password);
        if (index < 0) return new Response('', { status: 401 });
        const token = randomBytes(20).toString('hex');
        active.set(token, { user: { id: 'fixture-' + index } });
        return Response.json(
          { unwantedToken: token },
          { headers: { 'set-cookie': cookieName + '=' + token + attrs } }
        );
      }
      active.delete(tokenOf(req.headers));
      return Response.json({}, { headers: { 'set-cookie': cookieName + '=; Max-Age=0' + attrs } });
    }
  };
}
async function workspace(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/accounts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
function send(app, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const bytes = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: app.port,
        path,
        method,
        headers: {
          Host: host,
          ...(method === 'POST' ? { Origin: origin } : {}),
          ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          let value;
          try {
            value = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, text, value, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    req.end(bytes);
  });
}
const mutation = (app, path, body, cookie, headers) =>
  send(app, path, { method: 'POST', body, cookie, headers });
async function signIn(app, body) {
  const r = await mutation(app, '/api/auth/sign-in/email', body, undefined, {
    'x-forwarded-for': '192.0.2.44'
  });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.value, { status: 'signed-in' });
  const header = r.headers['set-cookie'][0];
  assert.match(header, /; HttpOnly/i);
  assert.match(header, /; Secure/i);
  assert.match(header, /; SameSite=Strict/i);
  assert.doesNotMatch(header, /; Domain=/i);
  return header.split(';')[0];
}
async function createSyntheticReport(app, cookie) {
  const w = await send(app, '/api/workspace', { cookie });
  assert.equal(w.status, 200);
  const c = await mutation(app, '/api/conversations', {}, cookie);
  assert.equal(c.status, 201);
  const id = c.value.id,
    messageId = 'm-synthetic' + Date.now();
  const turn = await mutation(
    app,
    '/api/conversations/' + id + '/messages',
    {
      messageId,
      question: 'fixture report for isolation',
      sourceId: w.value.sources[0].id
    },
    cookie
  );
  assert.equal(turn.status, 202, turn.text);
  const detailPath = '/api/conversations/' + id,
    reportPath = detailPath + '/messages/' + messageId + '/report.md';
  let deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await send(app, reportPath, { cookie });
    if (result.status === 200)
      return { projectId: w.value.projectId, detailPath, reportPath, sha256: sha256(result.text) };
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail('fixture report not ready');
}
test('auth is a mandatory backend boundary; only intended public paths are exposed', async (t) => {
  const auth = fixtureAuth(),
    root = await workspace(t),
    app = await startPreparedAccountFixture({
      projectRoot: root,
      origin,
      auth,
      subjects: ['fixture-0', 'fixture-1']
    });
  t.after(() => app.close());
  assert.equal((await send(app, '/')).status, 303);
  assert.equal((await send(app, '/account/login')).status, 200);
  for (const path of [
    '/api/workspace',
    '/gui.mjs',
    '/gui.css',
    '/markdown.mjs',
    '/vendor/marked-16.4.2.mjs',
    '/financial-chart-view.mjs',
    '/api/conversations/c/m/m/report.md'
  ])
    assert.equal((await send(app, path)).status, 401, path);
  assert.equal((await mutation(app, '/api/conversations', {})).status, 401);
  assert.equal((await mutation(app, '/api/auth/sign-up/email', creds[0])).status, 404);
  assert.equal(
    (await mutation(app, '/api/auth/sign-in/email', creds[0], undefined, { Origin: '' })).status,
    403
  );
  assert.equal(
    (
      await mutation(app, '/api/auth/sign-in/email', creds[0], undefined, {
        Origin: 'https://wrong.example.test'
      })
    ).status,
    403
  );
  assert.equal(
    (
      await send(app, '/api/workspace', {
        headers: { Host: 'forwarded.example.test', 'X-Forwarded-Host': host }
      })
    ).status,
    403
  );
  assert.equal((await send(app, '/api/workspace?userId=someone')).status, 400);
  assert.equal(
    (await send(app, '/api/workspace', { headers: { 'X-Agent-User-Id': 'someone' } })).status,
    400
  );
  assert.equal((await send(app, '/api/%61uth/sign-up/email')).status, 400);
  assert.equal(auth.seen.length, 0);
  auth.setUnavailable(true);
  assert.equal((await send(app, '/api/workspace')).status, 503);
});
test('an account listener never starts without a fixed set of prepared Workspaces', async () => {
  const auth = fixtureAuth();
  await assert.rejects(startAccountSite({ origin, auth }), { code: 'ACCOUNT_SITE_CONFIG' });
  await assert.rejects(startAccountSite({ origin, auth, preparedWorkspaces: new Map() }), {
    code: 'ACCOUNT_SITE_CONFIG'
  });
  // Mutating the caller's map after listener creation cannot add a subject.
  const binding = {
    handle: async (_req, res) => {
      res.end('original-workspace');
    },
    close: async () => {}
  };
  const initial = new Map([[accountProjectBasename('fixture-0'), binding]]);
  const app = await startAccountSite({ origin, auth, preparedWorkspaces: initial });
  try {
    initial.clear();
    initial.set(accountProjectBasename('fixture-1'), binding);
    const one = await signIn(app, creds[0]);
    assert.equal((await send(app, '/api/workspace', { cookie: one })).text, 'original-workspace');
    const other = await mutation(app, '/api/auth/sign-in/email', creds[1]);
    assert.equal(other.status, 401);
    assert.equal(other.headers['set-cookie'], undefined);
  } finally {
    await app.close();
  }
});
test('two accounts have distinct durable Projects and old cookies cannot replay after logout', async (t) => {
  const root = await workspace(t),
    auth = fixtureAuth(),
    app = await startPreparedAccountFixture({
      projectRoot: root,
      origin,
      auth,
      subjects: ['fixture-0', 'fixture-1']
    });
  t.after(() => app.close());
  const a = await signIn(app, creds[0]),
    b = await signIn(app, creds[1]);
  for (const path of [
    '/markdown.mjs',
    '/vendor/marked-16.4.2.mjs',
    '/financial-chart-view.mjs',
    '/owner-memory.mjs',
    '/home-recommendations.mjs',
    '/schedule-management-page.mjs'
  ]) {
    const asset = await send(app, path, { cookie: a });
    assert.equal(asset.status, 200, path);
    assert.match(asset.headers['content-type'], /^text\/javascript/);
  }
  const html = (await send(app, '/', { cookie: a })).text;
  assert.match(html, /<div id="daily-watch" hidden>/);
  assert.match(html, /<button id="schedule-management-link"[^>]* hidden>/);
  assert.match(html, /<button id="owner-memory-link"[^>]* hidden>/);
  assert.match(html, /<section id="schedule-management-page"[^>]* hidden>/);
  const scheduleCss = await send(app, '/schedule-management-page.css', { cookie: a });
  assert.equal(scheduleCss.status, 200);
  assert.match(scheduleCss.headers['content-type'], /^text\/css/);
  assert.match(html, /<details id="chart-skill-picker" class="composer-option" hidden>/);
  assert.match(html, /<details id="pdf-picker" class="composer-option" hidden>/);
  const caps = (await send(app, '/api/workspace', { cookie: a })).value.capabilities;
  for (const cap of [
    'financial-chart-skill',
    'financial-chart-auto',
    'daily-watch',
    'schedule-management',
    'owner-memory',
    'home-recommendations',
    'home-recommendations-schedule',
    'pdf-attachment'
  ])
    assert.equal(caps.includes(cap), false, cap);
  assert.ok(auth.seen.every((x) => x.ip === null));
  const report = await createSyntheticReport(app, a);
  const own = await send(app, report.reportPath, { cookie: a });
  assert.equal(sha256(own.text), report.sha256);
  const sibling = await send(app, '/api/workspace', { cookie: b });
  assert.notEqual(report.projectId, sibling.value.projectId);
  assert.deepEqual(sibling.value.conversations, []);
  assert.equal((await send(app, report.detailPath, { cookie: b })).status, 404);
  assert.equal((await send(app, report.reportPath, { cookie: b })).status, 404);
  assert.equal((await mutation(app, '/api/auth/sign-out', {}, a)).status, 200);
  assert.equal((await send(app, report.reportPath, { cookie: a })).status, 401);
  assert.equal((await send(app, '/api/workspace', { cookie: b })).status, 200);
  const again = await signIn(app, creds[0]);
  await app.close();
  const reopen = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['fixture-0', 'fixture-1']
  });
  t.after(() => reopen.close());
  assert.equal(
    sha256((await send(reopen, report.reportPath, { cookie: again })).text),
    report.sha256
  );
});
test('operator cookie policy fails closed and unsafe subject cannot become a filesystem path', async (t) => {
  const root = await workspace(t);
  const auth = {
    getSession: async () => ({ user: { id: '../escape' } }),
    handler: async () => new Response('', { headers: { 'set-cookie': 'sid=weak; SameSite=Lax' } })
  };
  const app = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['present']
  });
  t.after(() => app.close());
  assert.equal((await mutation(app, '/api/auth/sign-in/email', creds[0])).status, 503);
  assert.equal((await send(app, '/api/workspace')).status, 503);
  assert.throws(() => accountProjectBasename('../escape'), { code: 'ACCOUNT_SUBJECT_UNAVAILABLE' });
  await assert.rejects(
    startAccountSite({
      origin: 'https://unsafe.example.test/path',
      auth,
      preparedWorkspaces: new Map()
    }),
    { code: 'ACCOUNT_ORIGIN_CONFIG' }
  );
});
test('canonical account commands reject SQLite configuration without creating a listener or state', async (t) => {
  const root = await workspace(t);
  const config = join(root, 'config.json');
  const common = { origin, secretFile: join(root, 'secret'), stateDir: join(root, 'legacy') };
  const actionConfigs = [
    [
      'serve',
      { ...common, projectRoot: join(root, 'projects'), port: 0 },
      'ACCOUNT_PG_SITE_CONFIG'
    ],
    ['migrate', common, 'ACCOUNT_PG_CLI_CONFIG'],
    [
      'provision',
      { ...common, name: 'One', email: 'one@example.test', passwordFile: join(root, 'password') },
      'ACCOUNT_PG_CLI_CONFIG'
    ]
  ];
  for (const [action, data, expected] of actionConfigs) {
    await writeFile(config, JSON.stringify(data), { mode: 0o600 });
    const r = spawnSync(process.execPath, ['src/account-cli.mjs', action, '--config', config], {
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'C.UTF-8' },
      encoding: 'utf8',
      timeout: 8000
    });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim(), expected);
    assert.deepEqual(await readdir(root), ['config.json']);
  }
});
test('logout does not claim revocation if a previously issued cookie still resolves', async (t) => {
  const root = await workspace(t);
  const auth = {
    getSession: async (headers) => (headers.has('cookie') ? { user: { id: 'present' } } : null),
    handler: async () =>
      new Response(null, { headers: { 'set-cookie': cookieName + '=; Max-Age=0' + attrs } })
  };
  const app = await startPreparedAccountFixture({
    projectRoot: root,
    origin,
    auth,
    subjects: ['present']
  });
  t.after(() => app.close());
  const r = await mutation(app, '/api/auth/sign-out', {}, cookieName + '=stale');
  assert.equal(r.status, 503);
  assert.equal(r.value.error, 'ACCOUNT_REVOCATION_UNVERIFIED');
  assert.equal(r.headers['set-cookie'], undefined);
});
