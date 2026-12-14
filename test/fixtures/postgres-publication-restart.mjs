import assert from 'node:assert/strict';
import { join } from 'node:path';
import { run } from '../../src/composition/runtime.mts';
import { PUBLICATION_BINDING } from '../../src/artifacts/publication.mts';
import { openSession } from '../../src/session/owner.mts';

const [phase, directory, workspace, existingRunId] = process.argv.slice(2);
const body = '已确认的合成回答。\nOriginal publication after restart.';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'pg-publication',
    version: '1'
  },
  plugins: [],
  adapters: [PUBLICATION_BINDING]
};

async function exercise() {
  const store = await openSession({
    directory: join(directory, 'session'),
    leaseMs: 30_000,
    postgres: {
      connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL,
      workspace,
      namespace: 'publication-restart'
    }
  });
  try {
    if (phase === 'other-workspace') {
      await assert.rejects(store.inspectAsync(existingRunId), { code: 'UNKNOWN_RUN' });
      return { isolated: true };
    }
    let modelCalls = 0;
    let writes = 0;
    let confirmations = 0;
    let notifications = 0;
    let writtenReceipt;
    const caller = {
      ...store,
      confirmPublication() {
        assert.fail('Runtime used synchronous publication confirmation');
      },
      claim() {
        assert.fail('Runtime used the synchronous lease acquisition bridge');
      },
      async claimAsync(...args) {
        assert.equal(phase, 'publish', 'terminal read attempted a new claim');
        const claim = await store.claimAsync(...args);
        return {
          ...claim,
          publish() {
            assert.fail('active Runtime used the synchronous publication bridge');
          },
          confirmInitialPublication() {
            assert.fail('active Runtime used the synchronous publication witness');
          },
          async publishAsync(prepared) {
            writes += 1;
            writtenReceipt = (await claim.publishAsync(prepared)).receipt;
            throw Object.assign(new Error('Synthetic lost acknowledgement'), {
              code: 'FIXTURE_LOST_ACK'
            });
          },
          async confirmInitialPublicationAsync(prepared) {
            confirmations += 1;
            const proof = await claim.confirmInitialPublicationAsync(prepared);
            assert.equal(proof?.kind, 'same-fence-initial-publication-committed');
            assert.deepEqual(proof.receipt, writtenReceipt);
            return proof;
          }
        };
      }
    };
    const result = await run({
      question: 'Read back the synthetic publication.',
      outputRoot: join(directory, 'outputs'),
      publication: true,
      limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30_000 },
      gateway: {
        mode: 'fixture',
        async next() {
          modelCalls += 1;
          assert.equal(phase, 'publish', 'cold process attempted redispatch');
          return { kind: 'final', text: body };
        }
      },
      durable: {
        store: caller,
        bindings,
        grantId: 'pg-publication-restart-test',
        ...(existingRunId ? { runId: existingRunId } : { checkpointAccess: 'postgres-async@1' }),
        onPublication() {
          notifications += 1;
        }
      }
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.answer, body);
    const saved = await store.confirmPublicationAsync(result.publication);
    assert.deepEqual(saved.receipt, result.publication);
    if (phase === 'publish') assert.deepEqual(writtenReceipt, saved.receipt);
    assert.equal(saved.content.text, body);
    return {
      runId: result.runId,
      receipt: saved.receipt,
      revisions: (await store.publicationRevisionsAsync(result.runId)).map(
        (record) => record.receipt
      ),
      rootUsage: (await store.inspectAsync(result.runId)).rootUsage,
      modelCalls,
      writes,
      confirmations,
      notifications
    };
  } finally {
    await store.close();
  }
}

try {
  process.stdout.write(JSON.stringify(await exercise()));
} catch (error) {
  // Limit child diagnostics to a code. The parent never prints connection configuration.
  const code = /^[A-Z_0-9]{1,80}$/.test(error?.code) ? error.code : 'FIXTURE_ERROR';
  process.stderr.write(code + '\n');
  process.exitCode = 1;
}
