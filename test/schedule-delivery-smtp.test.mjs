import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareScheduledSmtp } from '../src/scheduled-smtp.mjs';
import { createScheduledDeliverySmtpAdapter } from '../src/schedule-delivery/smtp.mjs';
import { databaseReady, fixture, create } from './fixtures/schedule-delivery-harness.mjs';

test('existing SMTP configuration remains optional, owner scoped and exposes no credentials', async () => {
  const env = {
    ETF_SCHEDULED_SMTP_ENABLED: '1',
    ETF_SCHEDULED_SMTP_HOST: 'smtp.example.invalid',
    ETF_SCHEDULED_SMTP_TLS: 'starttls',
    ETF_SCHEDULED_SMTP_FROM: 'synthetic-sender@example.invalid',
    ETF_SCHEDULED_SMTP_VERIFIED_TO: 'synthetic-recipient@example.invalid',
    ETF_SCHEDULED_SMTP_VERIFIED_TO_VERSION: 'synthetic-verifier-v1',
    ETF_SCHEDULED_SMTP_USER: 'synthetic-user',
    ETF_SCHEDULED_SMTP_PASSWORD: 'SYNTHETIC-NON-CREDENTIAL'
  };
  const adapter = createScheduledDeliverySmtpAdapter(env, { workspaceId: 'owner' });
  assert.equal(await adapter.resolveDestination({ workspaceId: 'guest' }), null);
  const destination = await adapter.resolveDestination({ workspaceId: 'owner' });
  assert.equal(destination.recipientRef, 'primary');
  assert.equal(destination.revision, destination.version);
  assert.doesNotMatch(JSON.stringify(destination), /SYNTHETIC-NON-CREDENTIAL|synthetic-user/);
  env.ETF_SCHEDULED_SMTP_ENABLED = '0';
  assert.equal(await adapter.resolveDestination({ workspaceId: 'owner' }), null);
  assert.deepEqual(await adapter.mailTransport({}), { status: 'not-dispatched' });
  // A malformed envelope is refused by the original SMTP adapter before any
  // Python process or socket. The fake address is never contacted.
  env.ETF_SCHEDULED_SMTP_ENABLED = '1';
  assert.deepEqual(await prepareScheduledSmtp(env).transport({ to: 'wrong@example.invalid' }), {
    status: 'not-dispatched'
  });
});

test(
  'queue and the existing SMTP transport share the same 64-hex idempotency key',
  { skip: !databaseReady },
  async (t) => {
    const f = await fixture(t);
    let calls = 0;
    const adapter = createScheduledDeliverySmtpAdapter(
      {},
      {
        workspaceId: f.workspaceId,
        prepare: () => ({
          resolveDestination: () => ({
            enabled: true,
            verified: true,
            address: 'synthetic-recipient@example.invalid',
            version: 'synthetic-v1'
          }),
          async transport(payload) {
            assert.match(payload.idempotencyKey, /^[a-f0-9]{64}$/);
            calls++;
            return { status: 'accepted', receiptId: 'smtp-' + payload.idempotencyKey };
          }
        })
      }
    );
    const s = f.service(adapter);
    await create(s, 'mail', { emailEnabled: true });
    f.advance(60_000);
    await s.tick();
    await s.tick();
    const [saved] = (await s.history('mail')).occurrences;
    assert.equal(calls, 1);
    assert.equal(saved.delivery.status, 'relay_accepted');
    assert.equal(saved.delivery.delivered, false);
  }
);
