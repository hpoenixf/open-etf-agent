import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDeliveryStore } from '../../src/schedule-delivery/postgres.mjs';
import { createScheduledDelivery } from '../../src/schedule-delivery/service.mjs';
import { hash } from '../../src/schedule-delivery/model.mjs';

export const databaseReady = Boolean(
  process.env.SCHEDULE_DELIVERY_TEST_DATABASE_URL && process.env.SCHEDULE_DELIVERY_TEST_DRIVER
);
export async function fixture(t, { realClock = false } = {}) {
  const driver = await import(
    pathToFileURL(resolve(process.env.SCHEDULE_DELIVERY_TEST_DRIVER)).href
  );
  const Pool = driver.Pool ?? driver.default.Pool;
  const pool = new Pool({
    connectionString: process.env.SCHEDULE_DELIVERY_TEST_DATABASE_URL,
    max: 12
  });
  pool.on('error', () => {});
  const namespace = 'v127_' + randomUUID().replaceAll('-', '');
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/v127-'));
  const workspaceId = 'synthetic-owner',
    session = { role: 'owner', workspaceId };
  let time = Date.UTC(2026, 11, 2, 0),
    generated = [],
    mail = [];
  const clock = () => (realClock ? Date.now() : time);
  const store = createDeliveryStore({ pool, namespace, clock });
  await store.initialize();
  const proofs = new Map();
  const generator = {
    async generate(item) {
      generated.push(item.occurrenceId);
      const text =
        '# Synthetic scheduled report\n' + item.definition.question + '\n\nAll data is synthetic.';
      const proof = {
        status: 'generated',
        report: {
          runId: item.runId,
          revisionId: 'synthetic-' + item.occurrenceId,
          sha256: hash(text),
          text
        }
      };
      proofs.set(item.occurrenceId, proof);
      return proof;
    },
    async inspect(item) {
      return proofs.get(item.occurrenceId) ?? { status: 'unknown' };
    }
  };
  const destination = {
    enabled: true,
    verified: true,
    recipientRef: 'synthetic-primary',
    revision: 'verified-v1',
    address: 'synthetic-recipient@example.invalid'
  };
  const defaults = {
    store,
    directory,
    session,
    conversationId: 'synthetic-conversation',
    timeZone: 'Asia/Shanghai',
    clock,
    generator,
    resolveDestination: async () => destination,
    mailTransport: async (payload) => {
      mail.push(payload);
      return { status: 'accepted', receiptId: 'fake-' + payload.occurrenceId };
    }
  };
  const f = {
    pool,
    namespace,
    directory,
    store,
    workspaceId,
    session,
    generator,
    destination,
    generated,
    mail,
    clock,
    proofs,
    setTime: (value) => {
      time = value;
    },
    advance: (amount) => {
      time += amount;
    },
    service: (overrides) => createScheduledDelivery({ ...defaults, ...overrides }),
    defaults,
    Pool
  };
  t.after(async () => {
    const cleanupPool = pool.ended
      ? new Pool({ connectionString: process.env.SCHEDULE_DELIVERY_TEST_DATABASE_URL })
      : pool;
    try {
      await cleanupPool.query('DROP SCHEMA "' + namespace + '" CASCADE');
    } finally {
      await cleanupPool.end();
      await rm(directory, { recursive: true, force: true });
    }
  });
  return f;
}
export async function confirm(service, id, intent) {
  const draft = await service.propose({ id, intent });
  const result = await service.decide({ id, revision: draft.revision, choice: 'confirm' });
  return { draft, result };
}
export const definition = (extra = {}) => ({
  question: 'Summarize synthetic index drivers.',
  timing: { kind: 'relative', amount: 1, unit: 'minute' },
  ...extra
});
export async function create(service, taskId = 'task-one', extra = {}) {
  return confirm(service, 'create-' + taskId, {
    operation: 'create',
    taskId,
    definition: definition(extra)
  });
}
