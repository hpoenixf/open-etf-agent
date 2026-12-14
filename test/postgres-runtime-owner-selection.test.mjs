import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';

const postgresUrl = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const blockLocalOwner = [
  "import { registerHooks } from 'node:module';",
  'registerHooks({ resolve(name, context, next) {',
  "if (name === 'node:sqlite' || name === 'sqlite' || name.endsWith('/sqlite-owner.mts') || name.endsWith('/session/recovery.mts')) {",
  "throw new Error('Local owner import is forbidden in this test'); }",
  'return next(name, context); } });',
  "Atomics.wait = () => { throw new Error('PostgreSQL must not wait synchronously'); };"
].join('\n');

async function fresh(t) {
  const area = resolve('test-output');
  await mkdir(area, { recursive: true });
  const root = await mkdtemp(join(area, 'pg-owner-selection-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function child(root, source, { settings = {}, forbidLocal = true } = {}) {
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      (forbidLocal ? blockLocalOwner : '') + '\nawait (' + source.toString() + ')();'
    ],
    {
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: root, TMPDIR: root, ...settings },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 12000
    }
  );
}

test('declaring a runtime store never falls back to SQLite, for reads or writes', async (t) => {
  const root = await fresh(t);
  for (const settings of [
    { OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres' },
    { OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres', OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: '' },
    { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql://127.0.0.1:1/unused' },
    { OPEN_ETF_AGENT_RUNTIME_STORE: 'sqlite' }
  ]) {
    child(
      root,
      async () => {
        const { default: assert } = await import('node:assert/strict');
        const { join } = await import('node:path');
        const { openSession } = await import('./src/session/owner.mts');
        const { createSharedAdmission } = await import('./src/admission/owner.mts');
        const directory = join(process.env.HOME, 'must-not-exist');
        for (const readOnly of [false, true]) {
          await assert.rejects(openSession({ directory, readOnly }), {
            code: 'POSTGRES_OWNER_BINDING_REQUIRED'
          });
          await assert.rejects(createSharedAdmission({ directory, routeId: 'route', readOnly }), {
            code: 'POSTGRES_OWNER_BINDING_REQUIRED'
          });
        }
        const { configuredProjectPostgresUrl } =
          await import('./src/research-project/persistence.mts');
        assert.throws(() => configuredProjectPostgresUrl(), {
          code:
            process.env.OPEN_ETF_AGENT_RUNTIME_STORE === 'postgres'
              ? 'PROJECT_POSTGRES_URL_REQUIRED'
              : 'PROJECT_PERSISTENCE_CONFIG_INVALID'
        });
      },
      { settings }
    );
    assert.deepEqual(await readdir(root), []);
  }
});

test('isolated offline owners still deliberately open their own local fixture state', async (t) => {
  const root = await fresh(t);
  child(
    root,
    async () => {
      const { default: assert } = await import('node:assert/strict');
      const { join } = await import('node:path');
      const { mkdir, readdir } = await import('node:fs/promises');
      const { openSession } = await import('./src/session/owner.mts');
      const { createSharedAdmission } = await import('./src/admission/owner.mts');
      const directory = join(process.env.HOME, 'offline');
      await mkdir(directory);
      const session = await openSession({ directory });
      try {
        const admission = await createSharedAdmission({ directory, routeId: 'offline-fixture' });
        try {
          assert.deepEqual((await admission.snapshot()).requests, []);
          assert.equal(session.claimAsync, undefined);
          assert.deepEqual((await readdir(directory)).sort(), [
            'admission.sqlite',
            'session.sqlite'
          ]);
        } finally {
          admission.close();
        }
      } finally {
        session.close();
      }
    },
    { forbidLocal: false }
  );
});

test('the pure Agent entrypoint runs fixture work without PostgreSQL or SQLite imports', async (t) => {
  const root = await fresh(t);
  const output = execFileSync(
    process.execPath,
    [
      '--import',
      'data:text/javascript,' + encodeURIComponent(blockLocalOwner),
      'src/agent/cli.mjs',
      '--case',
      'document-compare',
      '--output',
      join(root, 'runs')
    ],
    {
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: root, TMPDIR: root },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 10000
    }
  );
  const result = JSON.parse(output);
  assert.equal(result.mode, 'fixture');
  assert.equal(result.denominator, 4);
  assert.deepEqual(
    result.cases.map((item) => item.status),
    Array(4).fill('completed')
  );
});

test(
  'real native Session and Admission open and read back with the entire SQLite owner path forbidden',
  { skip: !postgresUrl && 'requires a disposable PostgreSQL runtime role' },
  async (t) => {
    const root = await fresh(t);
    child(
      root,
      async () => {
        const { default: assert } = await import('node:assert/strict');
        const { randomUUID } = await import('node:crypto');
        const { join } = await import('node:path');
        const { openNativePostgresSession } = await import('./src/session/owner.mts');
        const { openPostgresAdmissionWriter, openPostgresAdmissionReader } =
          await import('./src/admission/owner.mts');
        const workspace = randomUUID();
        const connectionString = process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL;
        const directory = join(process.env.HOME, 'must-not-exist');
        const sessionOptions = {
          directory,
          postgres: { connectionString, workspace, namespace: 'run' }
        };
        const route = 'owner-selection';
        const admissionOptions = {
          directory,
          routeId: route,
          postgres: { connectionString, workspace, namespace: route }
        };
        let session, admission;
        try {
          session = await openNativePostgresSession(sessionOptions);
          assert.equal(session.schemaVersion, 2);
          admission = await openPostgresAdmissionWriter(admissionOptions);
          assert.deepEqual((await admission.snapshot()).requests, []);
        } finally {
          admission?.close();
          session?.close();
        }
        try {
          session = await openNativePostgresSession({
            ...sessionOptions,
            readOnly: true,
            existingOnly: true
          });
          admission = await openPostgresAdmissionReader(admissionOptions);
          assert.equal(session.schemaVersion, 2);
          assert.deepEqual((await admission.snapshot()).requests, []);
          await assert.rejects(
            openPostgresAdmissionReader({
              ...admissionOptions,
              postgres: { ...admissionOptions.postgres, workspace: randomUUID() }
            }),
            { code: 'ADMISSION_OWNER_MISSING' }
          );
          await assert.rejects(
            openNativePostgresSession({
              ...sessionOptions,
              existingOnly: true,
              postgres: { ...sessionOptions.postgres, workspace: randomUUID() }
            }),
            { code: 'SESSION_NOT_FOUND' }
          );
        } finally {
          admission?.close();
          session?.close();
        }
      },
      {
        settings: {
          OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
          OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: postgresUrl
        }
      }
    );
    assert.deepEqual(await readdir(root), []);
  }
);
