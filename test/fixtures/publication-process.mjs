import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../../src/composition/runtime.mts';
import { openSession } from '../../src/session/owner.mts';
const [directory, stop, runId, tick] = process.argv.slice(2);
const leaseTick = Number(tick);
if (!Number.isSafeInteger(leaseTick) || leaseTick < 1)
  throw new Error('INVALID_FIXTURE_LEASE_CLOCK');
// Test-only lease time is shared explicitly by the parent; Runtime deadlines remain real.
const store = await openSession({ directory, leaseMs: 100, clock: () => leaseTick });
try {
  const outcome = await run({
    question: 'Synthetic crash-boundary answer.',
    outputRoot: join(directory, 'runs'),
    requireReport: false,
    publication: true,
    limits: { maxRounds: 3, maxTools: 3, timeoutMs: 5000 },
    gateway: {
      mode: 'fixture',
      async next() {
        await appendFile(join(directory, 'synthetic-model-attempts.txt'), 'synthetic-call\n');
        return { kind: 'final', text: 'Committed synthetic body before terminal.' };
      }
    },
    durable: {
      store,
      ...(runId ? { runId } : {}),
      grantId: 'synthetic-crash-grant',
      bindings: {
        gateway: {
          mode: 'fixture',
          provider: 'local',
          protocol: 'fixture@1',
          model: 'publication-crash',
          version: '1'
        },
        plugins: [],
        adapters: [{ id: 'publication', version: 'publication@1' }]
      },
      async onCheckpoint(value) {
        if (value.phase === 'publication-committed') {
          process.send?.({ kind: 'committed', ...value });
          if (stop === 'after-commit') await new Promise(() => {});
        }
      }
    }
  });
  process.send?.({ kind: 'outcome', outcome });
  if (outcome.status !== 'completed') process.exitCode = 1;
} finally {
  store.close();
  process.disconnect?.();
}
