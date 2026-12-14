import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { migrateRecap, pgRecapStore } from '../src/recent-context/pg.mts';
import {
  calendarDays,
  refreshOwnerRecap,
  projectOwnerRecap
} from '../src/recent-context/daily.mts';

// Require an explicit synthetic fixture: no shared or production connection is supported.
const socket = process.env.OPEN_RECENT_CONTEXT_TEST_SOCKET;
const loopback = process.env.OPEN_RECENT_CONTEXT_TEST_URL;
test(
  'real PostgreSQL: once-only across connections and zone moves, readback and expiry fences',
  { skip: !socket && !loopback },
  async () => {
    assert.ok(Boolean(socket) !== Boolean(loopback));
    if (socket) assert.match(socket, /^\/[a-zA-Z0-9_./-]+\/recap-pg-socket$/u);
    if (loopback) {
      const url = new URL(loopback);
      assert.equal(url.protocol, 'postgresql:');
      assert.equal(url.hostname, '127.0.0.1');
      assert.ok(url.port);
      assert.equal(url.username, 'recap_fixture');
      assert.ok(url.password);
      assert.equal(url.pathname, '/recap_fixture');
      assert.equal(url.search + url.hash, '');
    }
    const { Client } = await import('pg');
    const connect = async () => {
      const c = new Client(
        loopback
          ? { connectionString: loopback }
          : { host: socket, port: 55491, user: process.env.USER, database: 'postgres' }
      );
      await c.connect();
      return c;
    };
    const a = await connect();
    const b = await connect();
    const schema = 'recap_test_' + randomUUID().replaceAll('-', '');
    let fresh;
    try {
      await a.query('CREATE SCHEMA ' + schema);
      for (const client of [a, b]) await client.query('SET search_path TO ' + schema);
      await a.query(migrateRecap);
      const sa = pgRecapStore(a),
        sb = pgRecapStore(b);
      const scope = { workspaceId: 'scope-1', ownerId: 'owner-1' };
      const route = 'fixture-private';
      const now = Date.parse('2026-12-11T18:00:00Z');
      let zone = 'Asia/Shanghai';
      let epoch = 'e1';
      const days = calendarDays(now, zone);
      const at = days[1].startAt;
      let calls = 0;
      let firstReads = 0;
      let releaseReaders;
      const bothReading = new Promise((resolve) => {
        releaseReaders = resolve;
      });
      const hosts = [sa, sb].map((store) => ({
        store,
        authorize: async (s, _, r) => ({
          ...s,
          role: 'owner',
          temporary: false,
          privateScope: true,
          routeId: r,
          privacyEpoch: epoch,
          zone
        }),
        originals: async (_, q) => {
          if (q.bound.date !== days[1].date) return [];
          ++firstReads;
          if (firstReads === 2) releaseReaders();
          await bothReading;
          return [
            {
              ...scope,
              id: 'synthetic',
              at,
              kind: 'owner-chat',
              visible: true,
              temporary: false,
              role: 'user',
              text: 'raw fixture only'
            }
          ];
        },
        fits: () => true,
        summarize: async () => {
          calls++;
          return [
            {
              kind: 'decision',
              text: 'synthetic decision',
              continuing: true,
              refs: [0]
            }
          ];
        }
      }));
      const tick = (h) => refreshOwnerRecap(h, scope, route, now);
      const project = (h) => projectOwnerRecap(h, scope, 'normal-chat', route, now, []);
      assert.deepEqual((await Promise.all(hosts.map(tick))).sort(), [
        'already-claimed',
        'produced'
      ]);
      assert.equal(calls, 1);
      const record = await sa.read(scope, [days[1].date]);
      assert.equal(record.length, 1);
      assert.doesNotMatch(JSON.stringify(record), /raw fixture only/u);
      assert.deepEqual(await sb.read({ ...scope, workspaceId: 'foreign' }, [days[1].date]), []);

      fresh = await connect();
      await fresh.query('SET search_path TO ' + schema);
      const reconnected = { ...hosts[0], store: pgRecapStore(fresh) };
      assert.equal(
        (await project(reconnected)).context.prior[0].items[0].text,
        'synthetic decision'
      );
      zone = 'Asia/Tokyo'; // Same date label; different resolved time boundaries.
      assert.deepEqual((await project(reconnected)).gaps[0], {
        date: days[1].date,
        reason: 'invalidated'
      });
      const shifted = {
        bound: calendarDays(now, zone)[1],
        token: randomUUID(),
        privacyEpoch: epoch
      };
      assert.equal(await sb.claim(scope, shifted), false);
      zone = 'Asia/Shanghai';

      const pending = {
        bound: days[2],
        token: randomUUID(),
        privacyEpoch: epoch
      };
      assert.equal(await sa.claim(scope, pending), true);
      assert.equal(await tick(hosts[1]), 'up-to-date-or-pending');
      assert.equal(calls, 1);
      epoch = 'e2';
      assert.equal((await project(reconnected)).context.prior.length, 0);
      await sa.invalidate(scope, 'e1');
      assert.equal(await sb.finish(scope, pending, 'produced', []), false);
      assert.equal(
        await sb.claim(scope, {
          ...pending,
          token: randomUUID(),
          privacyEpoch: epoch
        }),
        false
      );
      assert.equal((await sb.read(scope, [days[1].date]))[0].items.length, 0);

      await sa.prune(scope, days[0].date);
      const expired = await sb.read(scope, [days[1].date, days[2].date]);
      assert.equal(expired.length, 2);
      assert.ok(expired.every((e) => e.state === 'expired' && e.items.length === 0));
      assert.equal(await sb.claim(scope, pending), false);
    } finally {
      if (fresh) await fresh.end();
      await a.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await Promise.all([a.end(), b.end()]);
    }
  }
);
