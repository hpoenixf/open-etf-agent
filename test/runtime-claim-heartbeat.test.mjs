import assert from 'node:assert/strict';
import test from 'node:test';
import { bindClaimHeartbeat } from '../src/runtime/claim-heartbeat.mts';

test('native heartbeat binds the original method, serializes ticks and exposes final drain', async () => {
  const held = Promise.withResolvers();
  const controller = new AbortController();
  let renewals = 0;
  const claim = {
    renew() {
      assert.fail('native heartbeat used the synchronous claim');
    },
    renewAsync() {
      assert.equal(this, claim);
      renewals++;
      return held.promise;
    }
  };
  const heartbeat = bindClaimHeartbeat(claim, 'postgres');
  claim.renewAsync = () => assert.fail('native heartbeat switched methods after binding');
  const fail = (error) => assert.fail(error);
  heartbeat.tick(controller.signal, fail);
  const pending = heartbeat.pending();
  assert.ok(pending);
  heartbeat.tick(controller.signal, fail);
  assert.equal(heartbeat.pending(), pending);
  assert.equal(renewals, 1);
  controller.abort();
  held.resolve();
  await pending;
  assert.equal(heartbeat.pending(), undefined);
  heartbeat.tick(controller.signal, fail);
  assert.equal(renewals, 1);
});

test('native heartbeat reports rejected renewal and clears the single in-flight write', async () => {
  const lost = Object.assign(new Error('held by another fence'), { code: 'LEASE_LOST' });
  const controller = new AbortController();
  const heartbeat = bindClaimHeartbeat(
    {
      renew() {
        assert.fail('native heartbeat used the synchronous claim');
      },
      async renewAsync() {
        throw lost;
      }
    },
    'postgres'
  );
  heartbeat.tick(controller.signal, (error) => controller.abort(error));
  await heartbeat.pending();
  assert.equal(controller.signal.reason, lost);
  assert.equal(heartbeat.pending(), undefined);
});

test('missing PostgreSQL renewal fails closed at bind, with no local fallback', () => {
  assert.throws(
    () =>
      bindClaimHeartbeat(
        {
          renew() {
            assert.fail('native heartbeat used the synchronous claim');
          }
        },
        'postgres'
      ),
    { code: 'ASYNC_CHECKPOINT_UNAVAILABLE' }
  );
});

test('a local claim renews synchronously and does not acquire the native capability', () => {
  const sent = new Error('local renewal failure');
  const controller = new AbortController();
  const local = {
    get renewAsync() {
      assert.fail('local heartbeat loaded the native capability');
    },
    renew() {
      assert.equal(this, local);
      throw sent;
    }
  };
  const heartbeat = bindClaimHeartbeat(local, 'local');
  heartbeat.tick(controller.signal, (error) => controller.abort(error));
  assert.equal(controller.signal.reason, sent);
  assert.equal(heartbeat.pending(), undefined);
});
