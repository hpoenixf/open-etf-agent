import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSession } from '../src/session.mjs';
import { openPostgresRows } from '../src/postgres-rows.mjs';
import { PUBLICATION_BINDING } from '../src/publication.mjs';
import { run } from '../src/runtime.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;

test(
  'the runtime login cannot alter the original publication even with its exact owner scope',
  {
    skip: !connectionString && 'requires a fresh isolated runtime role'
  },
  async (t) => {
    const { Client } = await import('pg');
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'pg-immutable-')));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const binding = { connectionString, workspace: randomUUID(), namespace: 'publication' };
    const session = await openSession({ directory, postgres: binding, leaseMs: 30000 });
    t.after(() => session.close());
    const result = await run({
      question: 'Write the synthetic immutable answer.',
      outputRoot: join(directory, 'outputs'),
      publication: true,
      gateway: {
        mode: 'fixture',
        async next() {
          return { kind: 'final', text: 'Original synthetic answer.' };
        }
      },
      durable: {
        store: session,
        grantId: 'synthetic-immutability',
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'local',
            protocol: 'fixture@1',
            model: 'synthetic',
            version: '1'
          },
          plugins: [],
          adapters: [PUBLICATION_BINDING]
        }
      }
    });
    assert.equal(result.status, 'completed');
    const scoped = await openPostgresRows(binding, { kind: 'session', readOnly: true });
    const direct = new Client({ connectionString });
    try {
      await direct.connect();
      const { scope } = scoped.row('SELECT open_etf_runtime.scope_key() AS scope');
      await direct.query("SELECT set_config('open_etf_runtime.scope',$1,false)", [scope]);
      const rows = await direct.query(
        'SELECT payload_hash FROM open_etf_runtime.publication_versions WHERE run_id=$1',
        [result.runId]
      );
      assert.deepEqual(rows.rows, [{ payload_hash: result.publication.payloadHash }]);
      await assert.rejects(
        direct.query('UPDATE open_etf_runtime.publication_versions SET body=body WHERE run_id=$1', [
          result.runId
        ]),
        { code: '42501' }
      );
      await assert.rejects(
        direct.query('DELETE FROM open_etf_runtime.publication_versions WHERE false'),
        { code: '42501' }
      );
      const grants =
        await direct.query(`SELECT relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='open_etf_runtime' AND relname IN ('expiry_stops','local_releases','publication_versions')
      AND has_table_privilege(current_user,c.oid,'SELECT') AND has_table_privilege(current_user,c.oid,'INSERT')
      AND NOT has_table_privilege(current_user,c.oid,'UPDATE') ORDER BY relname`);
      assert.deepEqual(
        grants.rows.map((r) => r.relname),
        ['expiry_stops', 'local_releases', 'publication_versions']
      );
      assert.deepEqual(session.confirmPublication(result.publication).receipt, result.publication);
    } finally {
      scoped.close();
      await direct.end();
    }
  }
);
