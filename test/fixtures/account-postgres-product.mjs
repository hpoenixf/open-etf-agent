import assert from 'node:assert/strict';
import * as family from '../../fixtures/family-review/demo.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { startLocalGui } from '../../src/gui-host/server.mts';
import { accountProjectBasename } from '../../src/account/site.mts';
import { startPostgresAccountSite } from '../../src/account/postgres-workspace.mts';

const sha = (text) => createHash('sha256').update(text).digest('hex');

function call(site, path, options = {}) {
  const { body, cookie, headers = {} } = options;
  const bytes = body === undefined ? undefined : JSON.stringify(body);
  const method = bytes === undefined ? 'GET' : 'POST';
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: site.port,
        path,
        method,
        headers: {
          host: new URL(site.origin).host,
          ...(bytes === undefined
            ? {}
            : {
                origin: site.origin,
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(bytes)
              }),
          ...(cookie ? { cookie } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            cookies: res.headers['set-cookie'],
            text,
            data: res.headers['content-type']?.includes('application/json')
              ? JSON.parse(text)
              : null
          });
        });
      }
    );
    req.setTimeout(5000, () => req.destroy(new Error('synthetic request deadline')));
    req.on('error', reject);
    req.end(bytes);
  });
}

async function signIn(site, { email, password }) {
  const r = await call(site, '/api/auth/sign-in/email', { body: { email, password } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.data, { status: 'signed-in' });
  const cookie = r.cookies.find((x) => x.startsWith('__Secure-open-etf-account.session_token='));
  assert.ok(cookie);
  return cookie.split(';')[0];
}

async function report(site, workspace, cookie) {
  const c = await call(site, '/api/conversations', { body: {}, cookie });
  assert.equal(c.status, 201);
  const messageId = 'synthetic-' + randomUUID();
  const submitted = await call(site, '/api/conversations/' + c.data.id + '/messages', {
    body: {
      messageId,
      question: 'Use this synthetic page for the scoped PostgreSQL account receipt.',
      sourceId: workspace.sources[0].id
    },
    cookie
  });
  assert.equal(submitted.status, 202, submitted.text);
  const path = '/api/conversations/' + c.data.id + '/messages/' + messageId + '/report.md';
  for (let i = 0; i < 120; i++) {
    const reply = await call(site, path, { cookie });
    if (reply.status === 200) return { path, hash: sha(reply.text) };
    await delay(40);
  }
  assert.fail('original report not readable');
}

async function launch(configPath) {
  const child = spawn(process.execPath, ['src/account-cli.mjs', 'serve', '--config', configPath], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const output = createInterface({ input: child.stdout });
  const exit = once(child, 'exit');
  const stop = async () => {
    child.kill('SIGTERM');
    await exit;
  };
  try {
    const [line] = await Promise.race([
      once(output, 'line', { signal: AbortSignal.timeout(12000) }),
      exit.then(() => {
        throw new Error('account Postgres CLI did not become ready');
      })
    ]);
    const r = JSON.parse(line);
    assert.equal(r.mode, 'postgres-fixture-accounts');
    assert.ok(Number.isInteger(r.loopbackPort));
    return { port: r.loopbackPort, origin: r.origin, close: stop, exit };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    output.close();
  }
}

async function refuse(at, config, code) {
  const configPath = join(at, 'refuse-' + randomUUID() + '.json');
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
  const result = spawnSync(
    process.execPath,
    ['src/account-cli.mjs', 'serve', '--config', configPath],
    {
      encoding: 'utf8',
      timeout: 10000
    }
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), code);
}

export async function exercisePostgresAccountProduct({
  admin,
  port,
  at,
  getRuntimeOptions,
  users,
  subjects
}) {
  // The parent fixture has only a disposable placeholder workspace schema.
  // Use the checked-in, unchanged v1 runtime schema rather than a fake.
  // Age the previous subtest's fixture-only throttle entries so the next
  // independent scenario starts in a fresh window without weakening policy.
  await admin.query('UPDATE open_etf_account."rateLimit" SET "lastRequest" = 1');
  const password = randomBytes(32).toString('base64url');
  await admin.query('ALTER SCHEMA open_etf_runtime RENAME TO placeholder_runtime');
  await admin.query("CREATE ROLE fixture_project_runtime LOGIN PASSWORD '" + password + "'");
  const migration = await readFile('scripts/deploy/postgres-runtime.sql', 'utf8');
  assert.deepEqual(
    migration.split('\n').filter((s) => s.startsWith('\\')),
    ['\\set ON_ERROR_STOP on']
  );
  await admin.query(
    migration
      .replace('\\set ON_ERROR_STOP on\n', '')
      .replaceAll(':"runtime_role"', '"fixture_project_runtime"')
  );
  const household = await readFile('scripts/deploy/postgres-household.sql', 'utf8');
  await admin.query(
    household
      .replace('\\set ON_ERROR_STOP on\n', '')
      .replaceAll(':"runtime_role"', '"fixture_project_runtime"')
  );
  const runtimeUrl =
    'postgresql://fixture_project_runtime:' + password + '@127.0.0.1:' + port + '/postgres';
  const envNames = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const saved = envNames.map((name) => process.env[name]);
  const restore = () =>
    envNames.forEach((name, i) =>
      saved[i] === undefined ? delete process.env[name] : (process.env[name] = saved[i])
    );
  let app;
  const projectRoot = join(at, 'projects');
  await mkdir(projectRoot, { mode: 0o700 });
  const config = {
    ...getRuntimeOptions(),
    projectRoot,
    port: 0,
    owners: subjects.map((subject) => ({ subject, projectId: randomUUID() }))
  };
  try {
    delete process.env[envNames[0]];
    delete process.env[envNames[1]];
    await refuse(at, config, 'ACCOUNT_PG_RUNTIME_REQUIRED');
    process.env[envNames[0]] = 'postgres';
    await refuse(at, config, 'PROJECT_POSTGRES_URL_REQUIRED');
    process.env[envNames[1]] = runtimeUrl;
    await assert.rejects(
      startPostgresAccountSite({
        ...config,
        owners: [{ subject: 'not-actually-provisioned', projectId: randomUUID() }]
      }),
      { code: 'ACCOUNT_PG_SUBJECTS_REQUIRED' }
    );
    await refuse(
      at,
      { ...config, databaseUrlFile: join(at, 'not-present.url') },
      'ACCOUNT_PG_UNAVAILABLE'
    );
    await assert.rejects(startPostgresAccountSite(config), { code: 'ENOENT' });
    assert.deepEqual(await readdir(projectRoot), []);
    // A separate explicit operator bootstrap before the account service opens.
    for (const pin of config.owners) {
      const projectDir = join(projectRoot, accountProjectBasename(pin.subject));
      const boot = await startLocalGui({ projectDir, env: Object.freeze({}) });
      try {
        const r = await call(
          { origin: boot.origin, port: Number(new URL(boot.origin).port) },
          '/api/workspace'
        );
        assert.equal(r.status, 200);
        pin.projectId = r.data.projectId;
      } finally {
        await boot.close();
      }
    }
    const firstPath = join(projectRoot, accountProjectBasename(subjects[0]));
    const recordPath = join(firstPath, 'project.json');
    const before = await readFile(recordPath);
    await refuse(
      at,
      { ...config, owners: [{ ...config.owners[0], projectId: randomUUID() }] },
      'GUI_EXISTING_PROJECT_BINDING'
    );
    await refuse(at, { ...config, storeId: randomUUID() }, 'ACCOUNT_PG_STORE_MISMATCH');
    app = await startPostgresAccountSite(config);
    const a = await signIn(app, users[0]),
      b = await signIn(app, users[1]);
    const guestAttempt = await call(app, '/api/workspace', {
      headers: { 'x-etf-guest-session': 'synthetic-guest' }
    });
    assert.equal(guestAttempt.status, 401);
    const wa = await call(app, '/api/workspace', { cookie: a });
    const wb = await call(app, '/api/workspace', { cookie: b });
    assert.equal(wa.data.projectId, config.owners[0].projectId);
    assert.equal(wb.data.projectId, config.owners[1].projectId);
    assert.notEqual(wa.data.projectId, wb.data.projectId);
    // Exercise the account server's actual authenticated composition and a cold CLI restart.
    const projectId = wa.data.projectId;
    const familyCall = (cookie, request) =>
      call(app, '/api/account/family-review', { cookie, body: { projectId, request } });
    assert.equal((await familyCall(a, { action: 'index' })).status, 403);
    const now = Date.now();
    await writeFile(
      join(projectRoot, 'household-' + projectId + '.json'),
      JSON.stringify({
        owner: accountProjectBasename(subjects[0]),
        projectId,
        householdId: randomUUID(),
        expiresAt: now + 3600000,
        revoked: [],
        operations: ['read', 'confirm'],
        reviewAccounts: []
      }),
      { mode: 0o600, flag: 'wx' }
    );
    const approve = async (value) => {
      const draft = await familyCall(a, { action: 'preview', value, parent: null });
      assert.equal(draft.status, 200, draft.text);
      const version = draft.data.draft.version;
      assert.equal((await familyCall(a, { action: 'review', version })).status, 200);
      assert.equal(
        (await familyCall(a, { action: 'confirm', version, confirm: true })).status,
        200
      );
      return version;
    };
    const ledger = await approve(family.ledger());
    const grant = await approve({
      ...family.grant(ledger),
      recipient: accountProjectBasename(subjects[1]),
      startsAt: now,
      expiresAt: now + 600000
    });
    const access = { action: 'shared', grant, purpose: 'asset-review', operation: 'read' };
    assert.deepEqual((await familyCall(b, access)).data.summary, [
      { id: 'treasury', cents: 100000000 }
    ]);
    assert.equal((await familyCall(b, { action: 'read', version: ledger })).status, 403);
    const original = await report(app, wa.data, a);
    assert.equal((await call(app, original.path, { cookie: b })).status, 404);
    const out = await call(app, '/api/auth/sign-out', { body: {}, cookie: a });
    assert.equal(out.status, 200);
    const active = await signIn(app, users[0]);
    await app.close();
    app = undefined;

    const configPath = join(at, 'product-fixture.json');
    await writeFile(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
    app = await launch(configPath);
    assert.equal((await familyCall(a, { action: 'index' })).status, 401);
    assert.equal((await familyCall(b, access)).status, 200);
    assert.equal(
      (await familyCall(active, { action: 'revoke', version: grant, confirm: true })).status,
      200
    );
    assert.equal((await familyCall(b, access)).status, 403);
    const cold = await call(app, original.path, { cookie: active });
    assert.equal(cold.status, 200);
    assert.equal(sha(cold.text), original.hash);
    assert.equal((await call(app, original.path, { cookie: a })).status, 401);
    assert.equal((await call(app, original.path, { cookie: b })).status, 404);
    assert.deepEqual(await readFile(recordPath), before);
    assert.equal((await lstat(recordPath)).isFile(), true);
    const names = await readdir(projectRoot, { recursive: true });
    assert.ok(
      !names.some((name) => /\.sqlite(?:[-.]|$)/.test(name)),
      'no SQLite in either product Workspace'
    );
    await app.close();
    assert.deepEqual(await app.exit, [0, null]);
    app = undefined;

    // An already-existing, valid auth session cannot claim an unbound slug.
    app = await startPostgresAccountSite({ ...config, owners: [config.owners[0]] });
    assert.equal((await call(app, '/api/workspace', { cookie: b })).status, 401);
    assert.deepEqual((await call(app, '/api/account/status', { cookie: b })).data, {
      authenticated: false
    });
    assert.equal((await call(app, original.path, { cookie: active })).status, 200);
  } finally {
    try {
      await app?.close();
    } finally {
      restore();
    }
  }
}
