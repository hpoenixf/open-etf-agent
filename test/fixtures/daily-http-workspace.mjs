import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import { startLocalGui } from '../../src/gui-server.mjs';
import { inspectResearchProject } from '../../src/research-project.mjs';
import { openPostgresDailyWatch } from '../../src/gui-host/daily-postgres.mts';

export const dailyHttpPostgres = Object.freeze({
  skip:
    !process.env.OPEN_ETF_TEST_POSTGRES_URL && 'requires the disposable v118 PostgreSQL runtime',
  timeout: 75_000
});

export function dailyHttpCase(name, scenario) {
  test(name, (t) => scenario(t, false));
  test(name + ' [native PostgreSQL]', dailyHttpPostgres, (t) => scenario(t, true));
}

async function requireRestrictedFixture(connectionString) {
  assert.ok(connectionString, 'No disposable PostgreSQL test URL');
  const url = new URL(connectionString);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const {
      rows: [role]
    } = await client.query(`
      SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR has_database_privilege(current_user, current_database(), 'CREATE')
        OR has_schema_privilege(current_user, 'open_etf_runtime', 'CREATE') AS privileged
      FROM pg_roles WHERE rolname = current_user`);
    assert.equal(role.privileged, false, 'Daily HTTP must use the restricted runtime role');
  } finally {
    await client.end();
  }
}

export async function dailyHttpWorkspace(t, { liveConfig, env, postgres = false, prefix }) {
  const connectionString = postgres ? process.env.OPEN_ETF_TEST_POSTGRES_URL : undefined;
  if (postgres) await requireRestrictedFixture(connectionString);

  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output', prefix + '-'));
  const opened = [];
  const names = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  let scope;
  t.after(async () => {
    try {
      await Promise.all(opened.map((host) => host.close()));
      if (postgres)
        assert.deepEqual(
          (await readdir(projectDir, { recursive: true })).filter((name) =>
            /(?:^|[/\\])(?:gui-daily-watch|[^/\\]+\.(?:sqlite3?|db)(?:-wal|-shm)?)(?:$|[/\\])/u.test(
              name
            )
          ),
          [],
          'native Daily HTTP created SQLite state'
        );
    } finally {
      if (postgres)
        for (const [name, value] of previous)
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
      // Immutable database receipts stay scoped to this fresh UUID until v118
      // destroys the entire disposable database; no runtime DELETE privileges.
      await rm(projectDir, { recursive: true, force: true });
    }
  });
  if (postgres) {
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;
  }
  return {
    projectDir,
    openNativeLedger(now) {
      assert.ok(
        connectionString && scope,
        'Launch and verify the PostgreSQL Project before opening its ledger'
      );
      return openPostgresDailyWatch(projectDir, { connectionString, workspace: scope }, false, now);
    },
    async launch(options = {}) {
      const server = await startLocalGui({
        projectDir,
        liveConfig,
        env,
        fetchImpl: async () => assert.fail('Unexpected provider dispatch in Daily HTTP fixture'),
        ...options
      });
      opened.push(server);
      if (postgres) {
        const project = await inspectResearchProject({ projectDir });
        assert.equal(project.persistence, 'postgres@1');
        assert.match(project.projectId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
        if (scope) assert.equal(project.projectId, scope);
        scope ??= project.projectId;
      }
      const get = (path, init) => fetch(server.origin + path, init);
      const post = (path, body) =>
        get(path, {
          method: 'POST',
          headers: { origin: server.origin, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        });
      const daily = () => get('/api/daily-watch').then((r) => r.json());
      return { ...server, get, post, daily };
    }
  };
}
