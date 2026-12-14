import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const source = resolve(new URL('../src', import.meta.url).pathname);
const { openSession } = await import(pathToFileURL(join(source, 'session/owner.mts'))),
  { run } = await import(pathToFileURL(join(source, 'composition/runtime.mts'))),
  { createDurableChildBinding } = await import(pathToFileURL(join(source, 'durable-child.mjs'))),
  { sha256 } = await import(pathToFileURL(join(source, 'artifacts/source.mts')));
const base = join(import.meta.dirname, '../test-output');
await mkdir(join(base, 'owned-data'), { recursive: true });
for (const cause of ['lease-expiry', 'new-parent-fence', 'parent-deadline', 'user-cancel'])
  test(
    cause + ' parent execution abort never escalates into user cancellation',
    { timeout: 4000 },
    async (t) => {
      // Start the deadline case's virtual clock only after the Child reaches its transport.
      if (cause === 'parent-deadline')
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const directory = await mkdtemp(join(base, 'owned-data/child-abort-'));
      let tick = Date.now(),
        token,
        childToken,
        newParent,
        childWork;
      const originalStore = await openSession({ directory, leaseMs: 150, clock: () => tick });
      const store = {
        ...originalStore,
        claim(...args) {
          const claim = originalStore.claim(...args);
          if (originalStore.inspect(args[0]).parentRunId) childToken = claim;
          return claim;
        }
      };
      const userCancel = new AbortController();
      const seen = {
        cause,
        leaseMs: 150,
        clockAdvance: 0,
        parentSignalReason: null,
        childSignalReason: null,
        modelCalls: 0,
        childModelCalls: 0
      };
      const binding = createDurableChildBinding({
        store,
        parentClaim: () => token,
        outputRoot: join(directory, 'runs'),
        question: 'Read only the synthetic first page.',
        documents: ['atlas-a'],
        dimensions: ['synthetic limits'],
        gatewayFactory: () => ({
          mode: 'fixture',
          async next({ signal }) {
            seen.childModelCalls++;
            return new Promise((resolve, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  seen.childSignalReason = signal.reason?.code ?? signal.reason?.name;
                  reject(signal.reason);
                },
                { once: true }
              );
              if (cause === 'lease-expiry' || cause === 'new-parent-fence') {
                const expiry = store.inspect(token.runId).leaseUntil;
                tick = expiry - 1;
                childToken.renew();
                tick = expiry + 1;
                seen.clockAdvance = 151;
                if (cause === 'new-parent-fence')
                  newParent = store.claim(token.runId, 'replacement-parent');
              } else if (cause === 'user-cancel') userCancel.abort();
              else if (cause === 'parent-deadline') t.mock.timers.tick(200);
            });
          }
        })
      });
      const execute = binding.execute;
      binding.execute = (args, ctx) => {
        ctx.signal.addEventListener(
          'abort',
          () => {
            seen.parentSignalReason = ctx.signal.reason?.code ?? ctx.signal.reason?.name;
          },
          { once: true }
        );
        childWork = execute(args, ctx);
        return childWork;
      };
      try {
        const result = await run({
          question: 'Synthetic parent delegates once.',
          gateway: {
            mode: 'fixture',
            async next() {
              seen.modelCalls++;
              return {
                kind: 'calls',
                calls: [{ id: 'child-one', name: 'durable_child', arguments: {} }]
              };
            }
          },
          outputRoot: join(directory, 'runs'),
          requireReport: false,
          signal: userCancel.signal,
          extensions: [binding],
          limits: {
            maxRounds: 4,
            maxTools: 2,
            timeoutMs: cause === 'parent-deadline' ? 200 : 15000
          },
          durable: {
            store,
            grantId: 'synthetic-abort-diagnostic',
            bindings: {
              gateway: {
                mode: 'fixture',
                provider: 'synthetic',
                protocol: 'fixture@1',
                model: 'scripted',
                version: '1'
              },
              plugins: [],
              adapters: [{ id: 'child-handoff', version: '1' }]
            },
            rootLimits: { model: 8, tool: 6 },
            onClaim: (t) => {
              token = t;
            }
          }
        });
        await childWork?.catch(() => {});
        const parent = store.inspect(token.runId),
          child = store.findChild(token.runId, 'child-' + sha256('child-one').slice(0, 32));
        seen.returned = {
          status: result.status,
          code: result.code,
          unknownEffects: result.unknownEffects.length
        };
        seen.parent = {
          status: parent.status,
          phase: parent.snapshot.phase,
          code: parent.snapshot.code
        };
        seen.child = child
          ? {
              status: child.status,
              phase: child.snapshot.phase,
              code: child.snapshot.code,
              workingPresent: Boolean(child.snapshot.working)
            }
          : null;
        let expectedCode = {
            'lease-expiry': 'STALE_WRITER',
            'new-parent-fence': 'STALE_WRITER',
            'parent-deadline': 'TIMEOUT',
            'user-cancel': 'CANCELLED'
          }[cause],
          expectedUnknown = 1;
        if (cause === 'parent-deadline') {
          assert.equal(parent.definition.deadlineAt, child.definition.deadlineAt);
          assert.deepEqual(parent.rootUsage, { model: 2, tool: 1 });
          assert.equal(parent.status, 'failed');
          assert.notEqual(child.status, 'cancelled');
          assert.equal(child.snapshot.toolsDispatched, 0);
          assert.deepEqual(child.snapshot.unknownEffects, []);
          assert.deepEqual(parent.snapshot.partialEffects, []);
          assert.equal(parent.snapshot.host.receipt, null);
          const paired = parent.snapshot.messages.filter((m) => m.role === 'tool');
          if (parent.snapshot.failureCode === 'TOOL_FAILED') {
            assert.equal(child.status, 'failed');
            assert.equal(child.snapshot.code, 'TIMEOUT');
            // The Child completed its own deadline failure before the parent consumed the known Host result.
            assert.equal(parent.snapshot.phase, 'terminal');
            assert.equal(parent.snapshot.code, 'TOOL_FAILED');
            assert.equal(parent.snapshot.cursor, 1);
            assert.equal(parent.snapshot.result, null);
            assert.equal(parent.snapshot.inFlight, null);
            assert.equal(parent.snapshot.toolsDispatched, 1);
            assert.equal(paired.length, 1);
            assert.equal(paired[0].callId, 'child-one');
            assert.equal(paired[0].result.callId, 'child-one');
            assert.equal(paired[0].result.status, 'failed');
            assert.equal(paired[0].result.dispatched, true);
            assert.equal(paired[0].result.error, 'Child handoff unavailable');
            assert.deepEqual(paired[0].result.partialPaths, []);
            assert.equal(paired[0].result.value, undefined);
            assert.deepEqual(parent.snapshot.unknownEffects, []);
            expectedCode = 'TOOL_FAILED';
            expectedUnknown = 0;
          } else {
            // Parent interruption won before a result was paired; the dispatched Child remains unknown to parent.
            assert.equal(parent.snapshot.code, 'TIMEOUT');
            assert.equal(parent.snapshot.cursor, 0);
            assert.equal(paired.length, 0);
            assert.equal(parent.snapshot.result, null);
            assert.equal(parent.snapshot.inFlight, null);
            assert.equal(Object.hasOwn(parent.snapshot, 'failureCode'), false);
            assert.equal(parent.snapshot.rounds, 1);
            assert.equal(parent.snapshot.toolsDispatched, 1);
            assert.deepEqual(parent.snapshot.usedIds, ['child-one']);
            assert.deepEqual(parent.snapshot.proposal, {
              kind: 'calls',
              calls: [{ id: 'child-one', name: 'durable_child', arguments: {} }]
            });
            assert.deepEqual(parent.snapshot.unknownEffects, [
              {
                callId: 'child-one',
                name: 'durable_child',
                effective: parent.snapshot.proposal.calls[0],
                status: 'unknown',
                dispatched: true
              }
            ]);
          }
        }
        assert.equal(seen.modelCalls, 1);
        assert.equal(seen.childModelCalls, 1);
        if (cause === 'parent-deadline' && expectedCode === 'TOOL_FAILED') {
          assert.ok(seen.parentSignalReason === null || seen.parentSignalReason === 'TIMEOUT');
        } else
          assert.equal(
            seen.parentSignalReason,
            {
              'lease-expiry': 'STALE_WRITER',
              'new-parent-fence': 'STALE_WRITER',
              'parent-deadline': 'TIMEOUT',
              'user-cancel': 'CANCELLED'
            }[cause]
          );
        assert.equal(
          seen.parent.status,
          cause === 'user-cancel'
            ? 'cancelled'
            : ['lease-expiry', 'new-parent-fence'].includes(cause)
              ? 'active'
              : 'failed'
        );
        assert.equal(seen.returned.code, expectedCode);
        assert.equal(
          seen.childSignalReason,
          cause === 'parent-deadline' ? 'TIMEOUT' : seen.parentSignalReason
        );
        assert.equal(seen.child.status === 'cancelled', cause === 'user-cancel');
        assert.equal(seen.child.workingPresent, true);
        if (newParent) {
          assert.ok(newParent.fence > token.fence);
          assert.equal(newParent.read().status, 'active');
        }
        assert.equal(seen.returned.unknownEffects, expectedUnknown);
      } finally {
        store.close();
      }
    }
  );
for (const child of [true, false])
  test(
    child
      ? 'resumed Child omitting caller parent hint cannot cancel root'
      : 'resumed root with false parent hint still owns user cancellation',
    { timeout: 4000 },
    async () => {
      const directory = await mkdtemp(join(base, 'owned-data/identity-')),
        tick = Date.now(),
        store = await openSession({ directory, leaseMs: 150, clock: () => tick });
      const question = 'Synthetic persisted identity.',
        bindings = {
          gateway: {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture@1',
            model: 'scripted',
            version: '1'
          },
          plugins: [],
          adapters: []
        },
        limits = { maxRounds: 4, maxTools: 2, timeoutMs: 5000 };
      const snapshot = () => ({
        schemaVersion: 'runtime-checkpoint@1',
        phase: 'ready',
        messages: [{ role: 'user', content: question }],
        usedIds: [],
        rounds: 0,
        toolsDispatched: 0,
        proposal: null,
        cursor: 0,
        result: null,
        host: null,
        working: null,
        answer: '',
        status: 'failed',
        code: null,
        unknownEffects: [],
        partialEffects: [],
        hookErrors: []
      });
      const definition = (taskId) => ({
        question,
        grantId: 'synthetic-identity',
        bindings,
        limits,
        rootLimits: { model: 8, tool: 6 },
        deadlineAt: tick + 5000,
        config: { requireReport: false, taskId }
      });
      try {
        const rd = join(directory, 'root');
        await mkdir(rd);
        const root = store.create({
          runId: 'parent',
          directory: rd,
          definition: definition(null),
          snapshot: snapshot()
        });
        let target = root;
        if (child) {
          const cd = join(directory, 'child');
          await mkdir(cd);
          const claim = store.claim(root.runId, 'admitter');
          try {
            target = store.create({
              runId: 'child',
              parentRunId: root.runId,
              parentClaim: claim,
              directory: cd,
              definition: definition('child-task'),
              snapshot: snapshot()
            });
          } finally {
            claim.release();
          }
        }
        const controller = new AbortController();
        let calls = 0;
        const result = await run({
          question,
          taskId: child ? 'child-task' : null,
          requireReport: false,
          limits,
          signal: controller.signal,
          gateway: {
            mode: 'fixture',
            async next({ signal }) {
              calls++;
              controller.abort(
                Object.assign(new Error('Synthetic upstream timeout'), { code: 'TIMEOUT' })
              );
              signal.throwIfAborted();
            }
          },
          durable: {
            store,
            runId: target.runId,
            grantId: 'synthetic-identity',
            bindings,
            ...(child ? {} : { parentRunId: 'untrusted-caller-hint' })
          }
        });
        assert.equal(calls, 1);
        assert.equal(store.inspect(root.runId).status, child ? 'active' : 'cancelled');
        assert.equal(result.code, child ? 'TIMEOUT' : 'CANCELLED');
        assert.equal(result.unknownEffects.length, 0);
        assert.equal(store.inspect(target.runId).snapshot.working !== null, true);
      } finally {
        store.close();
      }
    }
  );
