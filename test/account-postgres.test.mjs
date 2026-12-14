import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import pg from 'pg';
import { accountProjectBasename } from '../src/account/site.mts';
import { exercisePostgresAccountProduct } from './fixtures/account-postgres-product.mjs';

const origin = 'https://agent.example.test';
const roles = {
  migrate: 'account_migration',
  runtime: 'account_runtime',
  provision: 'account_provision'
};
const pgBin = process.env.OPEN_ACCOUNT_TEST_PG_BIN;
const originHeaders = {
  origin,
  'content-type': 'application/json',
  'x-open-account-ip': '127.0.0.1'
};

test(
  'account PostgreSQL: exact store, isolated roles, local provisioning and durable revocation',
  { skip: !pgBin, timeout: 45000 },
  async (t) => {
    assert.ok(isAbsolute(pgBin));
    const at = await mkdtemp(join(tmpdir(), 'authpg-'));
    const cluster = join(at, 'db');
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    const password = () => randomBytes(32).toString('base64url');
    const testCredentials = Object.fromEntries(
      ['account_test_admin', ...Object.values(roles)].map((role) => [role, password()])
    );
    const pwfile = join(at, 'bootstrap');
    await writeFile(pwfile, testCredentials.account_test_admin + '\n', { mode: 0o600, flag: 'wx' });
    const pgRun = (name, args) =>
      execFileSync(join(pgBin, name), args, {
        env: {
          PATH: '/usr/bin:/bin',
          LC_ALL: 'C',
          HOME: at,
          LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? ''
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 12000
      });
    let admin,
      auth,
      started = false;
    t.after(async () => {
      try {
        await auth?.close();
        await admin?.end();
      } finally {
        try {
          if (started) pgRun('pg_ctl', ['-D', cluster, '-m', 'immediate', '-w', 'stop']);
        } finally {
          await rm(at, { force: true, recursive: true });
        }
      }
    });
    pgRun('initdb', [
      '-D',
      cluster,
      '--auth-local=reject',
      '--auth-host=scram-sha-256',
      '--pwfile=' + pwfile,
      '-U',
      'account_test_admin',
      '--no-locale',
      '--encoding=UTF8'
    ]);
    try {
      pgRun('pg_ctl', [
        '-D',
        cluster,
        '-l',
        join(at, 'postgres.log'),
        '-o',
        "-h 127.0.0.1 -k '' -p " + port,
        '-w',
        'start'
      ]);
    } catch (e) {
      console.error(await readFile(join(at, 'postgres.log'), 'utf8'));
      throw e;
    }
    started = true;
    admin = new pg.Client({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'account_test_admin',
      password: testCredentials.account_test_admin
    });
    await admin.connect();
    const { rows } = await admin.query('SHOW listen_addresses');
    assert.equal(rows[0].listen_addresses, '127.0.0.1');
    await admin.query(`
      CREATE ROLE account_migration LOGIN PASSWORD '${testCredentials.account_migration}';
      CREATE ROLE account_runtime LOGIN PASSWORD '${testCredentials.account_runtime}';
      CREATE ROLE account_provision LOGIN PASSWORD '${testCredentials.account_provision}';
      CREATE SCHEMA open_etf_account AUTHORIZATION account_migration;
      CREATE SCHEMA open_etf_runtime;
      CREATE TABLE public."user" (sentinel text);
      INSERT INTO public."user" VALUES ('leave alone');
      REVOKE ALL ON SCHEMA public FROM PUBLIC;
      REVOKE ALL ON SCHEMA open_etf_account FROM PUBLIC;
      GRANT USAGE ON SCHEMA open_etf_account TO account_runtime, account_provision;
    `);
    const secretFile = join(at, 'secret');
    await writeFile(secretFile, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' });
    const storeId = randomUUID();
    const options = {};
    for (const role of [...Object.values(roles), 'account_test_admin']) {
      const databaseUrlFile = join(at, role + '.url');
      await writeFile(
        databaseUrlFile,
        'postgresql://' + role + ':' + testCredentials[role] + '@127.0.0.1:' + port + '/postgres',
        { mode: 0o600, flag: 'wx' }
      );
      options[role] = { origin, secretFile, databaseUrlFile, storeId };
    }
    const {
      openPostgresBetterAuth,
      preparePostgresAccountDatabase,
      provisionPostgresOfflineAccount
    } = await import('../src/account/postgres.mts');
    async function canonical(action, config) {
      const file = join(at, 'command-' + randomUUID() + '.json');
      await writeFile(file, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
      return execFileSync(process.execPath, ['src/account-cli.mjs', action, '--config', file], {
        env: { PATH: '/usr/bin:/bin', HOME: at, TMPDIR: at, LANG: 'C.UTF-8' },
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    }
    const runtime = options[roles.runtime],
      owner = options[roles.migrate],
      provision = options[roles.provision];

    await t.test('missing store cannot auto-create and runtime cannot migrate', async () => {
      await assert.rejects(openPostgresBetterAuth(runtime), { code: 'ACCOUNT_PG_UNAVAILABLE' });
      await assert.rejects(preparePostgresAccountDatabase(runtime), {
        code: 'ACCOUNT_PG_ROLE_REQUIRED'
      });
      const { rows } = await admin.query(
        "SELECT to_regclass('open_etf_account.account_store')::text AS binding"
      );
      assert.equal(rows[0].binding, null);
    });

    await t.test(
      'fresh explicit migration succeeds once, elevated roles and wrong binding are refused',
      async () => {
        assert.equal(await canonical('migrate', owner), 'Account database prepared.\n');
        await assert.rejects(preparePostgresAccountDatabase(owner), {
          code: 'ACCOUNT_PG_STORE_ALREADY_EXISTS'
        });
        await admin.query(`
        GRANT SELECT ON ALL TABLES IN SCHEMA open_etf_account TO account_runtime, account_provision;
        GRANT INSERT, DELETE ON open_etf_account.session TO account_runtime;
        GRANT INSERT, UPDATE ON open_etf_account."rateLimit" TO account_runtime;
        GRANT INSERT ON open_etf_account."user", open_etf_account.account TO account_provision;
      `);
        await assert.rejects(openPostgresBetterAuth(owner), { code: 'ACCOUNT_PG_ROLE_REQUIRED' });
        await assert.rejects(openPostgresBetterAuth(provision), {
          code: 'ACCOUNT_PG_ROLE_REQUIRED'
        });
        await assert.rejects(openPostgresBetterAuth(options.account_test_admin), {
          code: 'ACCOUNT_PG_ROLE_REQUIRED'
        });
        await assert.rejects(openPostgresBetterAuth({ ...runtime, storeId: randomUUID() }), {
          code: 'ACCOUNT_PG_STORE_MISMATCH'
        });
        await admin.query('GRANT USAGE ON SCHEMA open_etf_runtime TO account_runtime');
        try {
          await assert.rejects(openPostgresBetterAuth(runtime), {
            code: 'ACCOUNT_PG_ROLE_REQUIRED'
          });
        } finally {
          await admin.query('REVOKE USAGE ON SCHEMA open_etf_runtime FROM account_runtime');
        }
      }
    );

    const fixtureUsers = ['one', 'two'].map((tag) => ({
      name: 'Fixture ' + tag,
      email: tag + '@example.test',
      password: 'synthetic-' + randomUUID(),
      passwordFile: join(at, 'password-' + tag)
    }));
    const subjects = [];
    await t.test(
      'operator can provision exactly twice; absent role/duplicate cannot change identity',
      async () => {
        for (const user of fixtureUsers) {
          const { password, ...profile } = user;
          await writeFile(profile.passwordFile, password, { mode: 0o600, flag: 'wx' });
          await assert.rejects(provisionPostgresOfflineAccount({ ...runtime, ...profile }), {
            code: 'ACCOUNT_PG_ROLE_REQUIRED'
          });
          const result = JSON.parse(await canonical('provision', { ...provision, ...profile }));
          assert.deepEqual(Object.keys(result).sort(), ['projectBasename', 'subject']);
          assert.match(result.projectBasename, /^u-[a-f0-9]{64}$/);
          assert.equal(result.projectBasename, accountProjectBasename(result.subject));
          subjects.push(result.subject);
          await assert.rejects(provisionPostgresOfflineAccount({ ...provision, ...profile }), {
            code: 'ACCOUNT_EMAIL_EXISTS'
          });
          const { rows } = await admin.query(
            'SELECT id FROM open_etf_account."user" WHERE email = $1',
            [user.email]
          );
          assert.deepEqual(rows, [{ id: result.subject }]);
        }
        assert.notEqual(accountProjectBasename(subjects[0]), accountProjectBasename(subjects[1]));
        const check = await admin.query('SELECT sentinel FROM public."user"');
        assert.deepEqual(check.rows, [{ sentinel: 'leave alone' }]);
      }
    );

    const invoke = (action, body, cookie) =>
      auth.handler(
        new Request(origin + '/api/auth/' + action, {
          method: 'POST',
          headers: { ...originHeaders, ...(cookie ? { cookie } : {}) },
          body: JSON.stringify(body)
        })
      );
    const readSession = (cookie) => auth.getSession(new Headers({ cookie }));
    const signIn = async ({ email, password }) => {
      const r = await invoke('sign-in/email', { email, password });
      assert.equal(r.status, 200);
      const session = r.headers
        .getSetCookie()
        .find((s) => s.startsWith('__Secure-open-etf-account.session_token='));
      assert.ok(session);
      assert.match(session, /; HttpOnly/i);
      assert.match(session, /; Secure/i);
      assert.match(session, /; SameSite=Strict/i);
      assert.doesNotMatch(session, /; Domain=/i);
      return session.split(';')[0];
    };
    await t.test(
      'login sees distinct durable identities; no public signup and revoked cookies stay revoked',
      async () => {
        auth = await openPostgresBetterAuth(runtime);
        const denied = await invoke('sign-up/email', {
          name: 'No',
          email: 'anonymous@example.test',
          password: 'synthetic-' + randomUUID()
        });
        assert.equal(denied.ok, false);
        const a = await signIn(fixtureUsers[0]);
        const b = await signIn(fixtureUsers[1]);
        assert.equal((await readSession(a)).user.id, subjects[0]);
        assert.equal((await readSession(b)).user.id, subjects[1]);
        assert.equal((await invoke('sign-out', {}, a)).status, 200);
        assert.equal(await readSession(a), null);
        await auth.close();
        auth = undefined;
        auth = await openPostgresBetterAuth(runtime);
        assert.equal(await readSession(a), null);
        assert.equal((await readSession(b)).user.id, subjects[1]);
        assert.equal(
          (await admin.query('SELECT count(*) n FROM open_etf_account."user"')).rows[0].n,
          '2'
        );
        assert.ok(!(await readdir(at)).some((name) => name.endsWith('.sqlite')));
      }
    );
    await t.test(
      'explicit PG Product maps each principal to the existing Project and cold-reads once',
      async () => {
        await exercisePostgresAccountProduct({
          admin,
          port,
          at,
          getRuntimeOptions: () => runtime,
          users: fixtureUsers,
          subjects
        });
      }
    );
  }
);
