import { openSession } from '../../src/session/owner.mts';
import { createSharedAdmission } from '../../src/admission/owner.mts';
import { submitRun, run } from '../../src/composition/runtime.mts';
import { once } from 'node:events';
import { join } from 'node:path';

const [mode, workspace, directory, runId] = process.argv.slice(2);
const binding = (namespace) => ({
  connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL,
  workspace,
  namespace
});
const session = await openSession({
  directory,
  postgres: binding('runs'),
  leaseMs: 30000,
  clock: () => Date.now()
});
let admission;
try {
  if (mode === 'capacity-read') {
    admission = await createSharedAdmission({
      directory,
      routeId: 'fixture-route',
      postgres: binding('fixture-route'),
      readOnly: true
    });
    const snapshot = await admission.snapshot();
    process.send({
      capacity: snapshot.capacity,
      occupied: snapshot.occupied,
      requests: snapshot.requests.map((ticket) => ({
        id: ticket.ticketId,
        runId: ticket.runId,
        state: ticket.state,
        billing: ticket.localRelease?.billingOutcome ?? null
      }))
    });
  } else if (mode === 'recovery' || mode === 'native-recovery') {
    admission = await createSharedAdmission({
      directory,
      routeId: 'fixture-route',
      postgres: binding('fixture-route'),
      existingOnly: true
    });
    process.send('ready');
    const [ticket] = await once(process, 'message');
    const originalClock = Date.now;
    const originalWait = Atomics.wait;
    try {
      Date.now = () => ticket.createdAt + 7200001;
      Atomics.wait = () => {
        throw new Error('PostgreSQL expiry used the sync bridge');
      };
      const recover =
        mode === 'native-recovery'
          ? admission.recoverExpiredOwnerAsync
          : admission.recoverExpiredOwner;
      const result = await recover({
        session,
        ticketId: ticket.ticketId,
        expectedTicketSha256: ticket.ticketSha256
      });
      process.send({
        operationId: result.release.operationId,
        remote: result.release.remoteOutcome,
        billing: result.release.billingOutcome
      });
    } catch (error) {
      process.send({ code: error.code });
    } finally {
      Date.now = originalClock;
      Atomics.wait = originalWait;
    }
  } else if (mode === 'budget') {
    const claim = await session.claimAsync(runId, 'writer-' + runId);
    process.send('ready');
    await once(process, 'message');
    let result;
    try {
      await claim.reserveAsync('model', {
        schemaVersion: 'runtime-checkpoint@1',
        phase: 'model-reserved'
      });
      result = 'reserved';
    } catch (error) {
      result = error.code;
    }
    await claim.releaseAsync();
    process.send(result);
  } else {
    admission = await createSharedAdmission({
      directory,
      routeId: 'fixture-route',
      postgres: binding('fixture-route'),
      pollMs: 10,
      queueTimeoutMs: 30000,
      capacity: mode === 'five' ? 5 : 1
    });
    const gateway = admission.wrap(
      {
        mode: 'fixture',
        async next() {
          process.send('dispatched');
          await once(process, 'message');
          return { kind: 'final', text: 'Synthetic completion.', usage: null };
        }
      },
      {
        session,
        runId,
        ...(mode === 'gate'
          ? {
              beforeDispatch: async () => {
                process.send('before-dispatch');
                await once(process, 'message');
              }
            }
          : {})
      }
    );
    const options = {
      question: 'Synthetic capacity probe.',
      gateway,
      requireReport: false,
      outputRoot: join(directory, 'outputs'),
      durable: {
        store: session,
        runId,
        grantId: runId,
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'local',
            protocol: 'fixture@1',
            model: 'synthetic',
            version: '1'
          },
          plugins: [],
          adapters: []
        },
        rootLimits: { model: 1, tool: 1 }
      }
    };
    await submitRun(options);
    try {
      const result = await run(options);
      process.send(mode === 'gate' && result.code ? { code: result.code } : result.status);
    } catch (error) {
      if (mode !== 'gate') throw error;
      process.send({ code: error.code });
    }
  }
} finally {
  admission?.close();
  session.close();
  process.disconnect();
}
