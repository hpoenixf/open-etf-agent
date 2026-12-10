import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { migrateRecap, pgRecapStore } from '../src/recent-context/pg.mts';
import { refreshOwnerRecap, projectOwnerRecap } from '../src/recent-context/daily.mts';

// Deliberately refuse TCP URLs and any credentials; use only a private, throwaway Unix socket.
const socket = process.env.OPEN_RECENT_CONTEXT_TEST_SOCKET;
test(
  'real PostgreSQL: race across connections, restart-client read, cross-owner isolation and publication fencing',
  { skip: !socket },
  async () => {
    assert.match(socket, /^\/[a-zA-Z0-9_./-]+\/recap-pg-socket$/u);
    const { Client } = await import('pg');
    const connect = async () => {
      const c = new Client({
        host: socket,
        port: 55491,
        user: process.env.USER,
        database: 'postgres'
      });
      await c.connect();
      return c;
    };
    const a = await connect(),
      b = await connect();
    const schema = 'recap_test_' + randomUUID().replaceAll('-', '');
    let reconnected;
    try {
      await a.query('CREATE SCHEMA ' + schema);
      for (const client of [a, b]) await client.query('SET search_path TO ' + schema);
      await a.query(migrateRecap);
      const sa = pgRecapStore(a),
        sb = pgRecapStore(b);
      const scope = { workspaceId: 'space-1', ownerId: 'owner-1' },
        route = 'fixture-private',
        now = Date.UTC(2026, 11, 11, 5);
      let calls = 0;
      const hosts = [sa, sb].map((store) => ({
        store,
        authorize: async (s, p, r) => ({
          ...s,
          role: 'owner',
          temporary: false,
          privateScope: true,
          routeId: r,
          privacyEpoch: 'e1'
        }),
        recent: async () => [
          {
            ...scope,
            id: 'synthetic',
            at: now - 1,
            kind: 'owner-chat',
            visible: true,
            temporary: false,
            role: 'user',
            text: 'fixture only'
          }
        ],
        summarize: async () => {
          calls++;
          return [{ kind: 'decision', text: 'A concise synthetic decision', refs: [0] }];
        }
      }));
      const run = await Promise.all(
        hosts.map((h) => refreshOwnerRecap(h, scope, route, now, 'Asia/Shanghai'))
      );
      assert.deepEqual(run.sort(), ['already-claimed', 'published']);
      assert.equal(calls, 1);
      assert.equal(
        (await a.query('SELECT count(*)::int as n FROM owner_daily_recaps')).rows[0].n,
        1
      );
      assert.equal(await sb.read({ ...scope, workspaceId: 'other' }), undefined);
      const old = { slot: '2026-12-12', token: randomUUID() },
        next = { slot: '2026-12-13', token: randomUUID() };
      assert.equal(await sa.claim(scope, old), true);
      assert.equal(await sb.claim(scope, next), true);
      const latest = await sb.read(scope);
      assert.equal(await sa.publish(scope, old, { ...latest, text: 'stale' }), false);
      reconnected = await connect();
      await reconnected.query('SET search_path TO ' + schema);
      const fresh = await projectOwnerRecap(
        { ...hosts[0], store: pgRecapStore(reconnected) },
        scope,
        'normal-chat',
        route,
        now
      );
      assert.equal(fresh.text, 'A concise synthetic decision');
      assert.deepEqual(fresh.grants, []);
      const record = await sa.read(scope);
      assert.doesNotMatch(JSON.stringify(record), /fixture only/);
    } finally {
      if (reconnected) await reconnected.end();
      await a.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await Promise.all([a.end(), b.end()]);
    }
  }
);
