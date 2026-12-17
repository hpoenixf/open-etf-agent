import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { postgresOwnerScope } from '../src/postgres/owner-scope.mts';
import { createSharedAdmission, openPostgresAdmissionReader } from '../src/admission/owner.mts';
import { childExecutionBinding, createChildExecutionBinding } from '../src/child/execution.mts';
import { CLAIM_COMPARISON_METHOD } from '../src/child/runner.mts';
import { run, submitRun } from '../src/composition/runtime.mts';
import { projectRequestUsage } from '../src/gui-host/owner-request-usage.mts';
import { createChatGateway } from '../src/providers/chat.mts';
import { openSession } from '../src/session/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
test(
  'original Admission usage survives a cold read, distinct from a refusal, missing report, and unknown dispatch',
  {
    skip: !connectionString && 'requires a disposable PostgreSQL role',
    timeout: 35000
  },
  async (t) => {
    assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(connectionString).hostname));
    t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network request'));
    const folder = await mkdtemp(join(tmpdir(), 'pg-request-usage-'));
    const workspace = randomUUID();
    const session = await openSession({
      directory: join(folder, 'session'),
      postgres: { workspace, namespace: 'session', connectionString }
    });
    const options = {
      directory: join(folder, 'admission'),
      postgres: { workspace, namespace: 'admission', connectionString },
      routeId: 'synthetic-usage'
    };
    const admission = await createSharedAdmission(options);
    t.after(async () => {
      admission.close();
      session.close();
      await rm(folder, { recursive: true, force: true });
    });
    const wire = [];
    const runId = 'partial';
    const question = 'Check the synthetic Atlas document.';
    const documents = ['atlas-a'];
    const selection = {
      question,
      documents,
      execution: {
        schemaVersion: 'child-execution@1',
        maxChildren: 1,
        methods: [CLAIM_COMPARISON_METHOD]
      }
    };
    const outputRoot = join(folder, 'outputs');
    const checkpointAccess = 'postgres-async@1';
    const call = (id, name, args, usage) =>
      Response.json({
        usage,
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ]
      });
    const actual = createChatGateway({
      endpoint: 'https://example.invalid/v1/chat/completions',
      apiKey: 'synthetic-not-a-secret',
      model: 'synthetic',
      authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
      fetchImpl: async (_url, _options, reservation) => {
        wire.push(reservation.modelOrdinal);
        if (wire.length === 1)
          return call(
            'delegate',
            'delegate_child',
            { methodId: 'claim-comparison', question: 'Check synthetic observations.', documents },
            { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 }
          );
        if (wire.length === 2) return call('read', 'read_page', { documentId: 'atlas-a', page: 1 });
        throw new Error('disconnected after dispatch');
      },
      observeTransport(event) {
        if (event.usage) event.usage.prompt_tokens = 999;
      }
    });
    const gateway = admission.wrap(
      { mode: 'fixture', next: (input) => actual.next(input) },
      {
        session,
        runId,
        beforeDispatch(_input, ticket) {
          if (ticket.runId !== runId) throw new Error('synthetic child refusal');
        }
      }
    );
    let claim;
    const extension = createChildExecutionBinding({
      ...selection,
      store: session,
      parentRunId: runId,
      parentClaim: () => claim,
      outputRoot,
      checkpointAccess,
      gatewayFactory: () => gateway
    });
    const bindings = {
      gateway: {
        mode: 'fixture',
        provider: 'local',
        protocol: 'fixture@1',
        model: 'synthetic',
        version: '1'
      },
      plugins: [],
      adapters: [childExecutionBinding(selection)]
    };
    const args = {
      question,
      gateway,
      requireReport: false,
      outputRoot,
      extensions: [extension],
      allowedDocuments: documents,
      allowedTools: ['delegate_child', 'read_page'],
      limits: { maxRounds: 4, maxTools: 3, timeoutMs: 20000 },
      durable: {
        store: session,
        runId,
        grantId: runId,
        bindings,
        checkpointAccess,
        rootLimits: { model: 5, tool: 3 },
        onClaim: (t) => (claim = t)
      }
    };
    await submitRun(args);
    const execution = await run(args);
    assert.deepEqual(wire, [1, 3, 4], execution.code);
    const reservations = [1, 2, 3, 4].map((modelOrdinal) => ({ rootId: runId, modelOrdinal }));
    const reader = await openPostgresAdmissionReader(options);
    const ordinary = await reader.inspectReservations(reservations);
    const tickets = await reader.inspectReservations(reservations, true);
    reader.close();
    assert.ok(ordinary.every((t) => t && !('usageReceipt' in t)));
    assert.deepEqual(
      tickets.map(({ usageReceipt, ...t }) => t),
      ordinary
    );
    assert.deepEqual(
      tickets.map((ticket) => ticket.usageReceipt?.kind),
      ['reported', 'never-sent', undefined, undefined]
    );
    assert.deepEqual(
      tickets.map((ticket) => ticket.state),
      ['completed', 'cancelled', 'completed', 'unknown']
    );
    const summary = projectRequestUsage([...tickets, tickets[0]]);
    assert.deepEqual(
      summary.rows.map((r) => r.state),
      ['reported', 'never-sent', 'unreported', 'unknown']
    );
    assert.deepEqual(summary.groups, [
      {
        reported: 1,
        protocol: 'chat-completions',
        tokens: { input: 8, output: 3, total: 11 },
        coverage: { input: 1, output: 1, total: 1 }
      }
    ]);
    const cold = await promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { openPostgresAdmissionReader } from './src/admission/owner.mts';
    import { projectRequestUsage } from './src/gui-host/owner-request-usage.mts';
    globalThis.fetch=()=>process.exit(92);
    const options=JSON.parse(process.env.COLD_OPTIONS);
    options.postgres.connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
    const reader=await openPostgresAdmissionReader(options);
    try { console.log(JSON.stringify(projectRequestUsage(await reader.inspectReservations(JSON.parse(process.env.COLD_REQUESTS),true)))); }
    finally { reader.close(); }
    `
      ],
      {
        env: {
          OPEN_ETF_TEST_POSTGRES_URL: connectionString,
          TMPDIR: tmpdir(),
          COLD_REQUESTS: JSON.stringify(reservations),
          COLD_OPTIONS: JSON.stringify({
            ...options,
            postgres: { workspace, namespace: 'admission' }
          })
        }
      }
    );
    assert.deepEqual(JSON.parse(cold.stdout), summary);
    const otherOptions = {
      ...options,
      directory: join(folder, 'other'),
      postgres: { ...options.postgres, workspace: randomUUID() }
    };
    const client = new pg.Client({ connectionString });
    try {
      await client.connect();
      for (const [binding, expected] of [
        [options.postgres, 2],
        [otherOptions.postgres, 0]
      ]) {
        await client.query("SELECT set_config('open_etf_runtime.scope',$1,false)", [
          postgresOwnerScope(binding, 'admission')
        ]);
        const result = await client.query('SELECT request_id FROM open_etf_runtime.request_usage');
        assert.equal(result.rowCount, expected);
      }
      for (const privilege of ['DELETE', 'UPDATE', 'TRUNCATE']) {
        const result = await client.query(
          "SELECT has_table_privilege(current_user,'open_etf_runtime.request_usage',$1) AS allowed",
          [privilege]
        );
        assert.equal(result.rows[0].allowed, false);
      }
    } finally {
      await client.end();
    }
    const other = await createSharedAdmission(otherOptions);
    try {
      assert.deepEqual(await other.inspectReservations(reservations, true), [
        null,
        null,
        null,
        null
      ]);
    } finally {
      other.close();
    }
    assert.deepEqual(wire, [1, 3, 4]);
  }
);
