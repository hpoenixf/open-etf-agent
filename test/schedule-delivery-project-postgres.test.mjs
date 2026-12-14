import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Pool } from 'pg';
import { createScheduledDeliveryHandler } from '../src/schedule-delivery/http.mjs';
const exec = promisify(execFile),
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const enabled = Boolean(
  process.env.V127_COMPOSITION_ROOT &&
  process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL &&
  process.env.SCHEDULE_DELIVERY_DATABASE_URL
);

test(
  'restricted PostgreSQL Project and scheduled delivery recover committed native report through new CLI after kill and database restart',
  { skip: !enabled && 'run scripts/acceptance/v127-project-postgres.sh', timeout: 55_000 },
  async (t) => {
    const directory = resolve(process.env.V127_COMPOSITION_ROOT),
      artifacts = join(directory, 'artifacts'),
      clock = join(directory, 'clock.txt');
    const host = resolve('test/fixtures/schedule-delivery-project-postgres.mjs'),
      entry = resolve('src/schedule-delivery/cli.mjs');
    const workspace = 'synthetic-composed-owner',
      journal = join(directory, 'journal'),
      now = Date.now();
    await mkdir(artifacts, { recursive: true });
    await writeFile(clock, String(now));
    const env = { ...process.env, V127_PROJECT_FIXTURE: artifacts, V127_PROJECT_CLOCK: clock };
    const args = [
      '--workspace',
      workspace,
      '--journal',
      journal,
      '--namespace',
      'schedule_delivery',
      '--conversation',
      'synthetic-composed',
      '--host',
      host
    ];
    const raw = (command, extra = [], overrides = {}) =>
      exec(process.execPath, [entry, command, ...args, ...extra], {
        env: { ...env, ...overrides },
        timeout: 20_000,
        maxBuffer: 2 ** 20
      });
    const cli = async (command, extra = []) => JSON.parse((await raw(command, extra)).stdout);
    const fixture = async (command, runId) =>
      JSON.parse(
        (
          await exec(process.execPath, [host, command, artifacts, ...(runId ? [runId] : [])], {
            env,
            timeout: 20_000,
            maxBuffer: 2 ** 20
          })
        ).stdout
      );
    const lines = async (name) => {
      try {
        return (await readFile(join(artifacts, name), 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(JSON.parse);
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
    };

    // Both production-shaped owners use restricted connections after admin bootstrap.
    for (const connectionString of [
      env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL,
      env.SCHEDULE_DELIVERY_DATABASE_URL
    ]) {
      const pool = new Pool({ connectionString });
      try {
        const {
          rows: [role]
        } = await pool.query(
          `SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR has_database_privilege(current_user,current_database(),'CREATE') OR has_schema_privilege(current_user,'public','CREATE') AS privileged FROM pg_roles WHERE rolname=current_user`
        );
        assert.equal(role.privileged, false);
        await assert.rejects(pool.query('CREATE SCHEMA forbidden_runtime_ddl'), { code: '42501' });
      } finally {
        await pool.end();
      }
    }
    let resolutions = 0;
    const guest = createScheduledDeliveryHandler({
      trustedOrigin: 'https://synthetic.invalid',
      resolveSession: async () => ({ role: 'visitor', workspaceId: workspace }),
      resolveService: async () => {
        resolutions++;
        throw new Error('Visitor must not reach storage');
      }
    });
    assert.equal(
      (await guest(new Request('https://synthetic.invalid/api/scheduled-delivery/tasks'))).status,
      404
    );
    assert.equal(resolutions, 0);
    const mismatched = createScheduledDeliveryHandler({
      trustedOrigin: 'https://synthetic.invalid',
      resolveSession: async () => ({ role: 'owner', workspaceId: workspace }),
      resolveService: async () => ({
        workspaceId: 'another-owner',
        list: () => assert.fail('Wrong workspace reached storage')
      })
    });
    assert.equal(
      (await mismatched(new Request('https://synthetic.invalid/api/scheduled-delivery/tasks')))
        .status,
      404
    );

    const seeded = await fixture('seed');
    assert.equal(seeded.persistence, 'postgres@1');
    const due = Date.now() + 6000,
      input = join(directory, 'create.json');
    await writeFile(
      input,
      JSON.stringify({
        operation: 'create',
        taskId: 'native-postgres',
        definition: {
          question: 'Read the synthetic disclosure and preserve its report.',
          timing: { kind: 'once', at: new Date(due).toISOString() },
          maxLatenessMs: 30_000,
          emailEnabled: true
        }
      })
    );
    const draft = await cli('draft', ['--id', 'create-native', '--input', input]);
    const confirmation = await cli('confirm', ['--id', draft.id, '--revision', draft.revision]);
    assert.equal(confirmation.state, 'executed');
    assert.equal(confirmation.nativePreparation[0].status, 'prepared');
    const before = (await cli('history', ['--task', 'native-postgres'])).occurrences[0];
    assert.equal(before.status, 'scheduled');
    assert.equal(before.preparation.status, 'prepared');
    assert.equal((await lines('provider.jsonl')).length, 0);
    await delay(Math.max(0, due - Date.now() + 10));
    await writeFile(clock, String(due + 10));
    // Exercise the actual fixed-project CLI without the fixture's host
    // resolver. Its rejected attempts must leave the ready queue untouched.
    const rejectFixed = async (
      code,
      { project = seeded.projectDir, uuid = seeded.projectId, settings } = {}
    ) => {
      await assert.rejects(
        exec(
          process.execPath,
          [
            entry,
            'tick',
            ...args.slice(0, -2),
            '--project',
            project,
            ...(uuid ? ['--project-id', uuid] : []),
            '--manifest',
            seeded.sourceManifestSha256
          ],
          { env: { ...env, ...settings }, timeout: 12000 }
        ),
        (error) => error.code === 1 && JSON.parse(error.stderr).error === code && !error.stdout
      );
    };
    const missing = join(artifacts, 'must-not-be-created');
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_BINDING_REQUIRED', { uuid: null });
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_UNAVAILABLE', { project: missing });
    assert.equal((await readdir(artifacts)).includes('must-not-be-created'), false);
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_BINDING_MISMATCH', {
      uuid: '00000000-0000-4000-8000-000000000000'
    });
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_POSTGRES_REQUIRED', {
      settings: {
        OPEN_ETF_AGENT_RUNTIME_STORE: undefined,
        OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: undefined
      }
    });
    const old = JSON.parse(
      (
        await exec(process.execPath, [host, 'seed-local', join(artifacts, 'old')], {
          env: {
            ...env,
            OPEN_ETF_AGENT_RUNTIME_STORE: undefined,
            OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: undefined
          },
          timeout: 12000
        })
      ).stdout
    );
    const oldBefore = (await readdir(old.projectDir, { recursive: true })).sort();
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_POSTGRES_REQUIRED', {
      project: old.projectDir,
      uuid: old.projectId
    });
    assert.deepEqual((await readdir(old.projectDir, { recursive: true })).sort(), oldBefore);
    await rejectFixed('SCHEDULE_DELIVERY_PROJECT_POSTGRES_UNAVAILABLE', {
      settings: { OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: 'postgresql://fixture@127.0.0.1:1/no-db' }
    });
    assert.deepEqual((await cli('history', ['--task', 'native-postgres'])).occurrences, [before]);
    assert.deepEqual(await lines('provider.jsonl'), []);
    assert.deepEqual(await lines('mail.jsonl'), []);
    const child = spawn(process.execPath, [entry, 'tick', ...args], {
      env: { ...env, V127_PROJECT_INTERRUPT: 'after-native-report' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const exited = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal }))
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const deadline = Date.now() + 18_000;
    let committed;
    while (!committed) {
      try {
        committed = JSON.parse(await readFile(join(artifacts, 'native-committed.json'), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (committed) break;
      if (child.exitCode !== null || child.signalCode !== null)
        assert.fail('Native worker exited before committed-report marker: ' + stderr);
      if (Date.now() > deadline)
        assert.fail('Native worker did not reach committed report: ' + stderr);
      await delay(15);
    }
    assert.equal(committed.runId, before.runId);
    assert.equal(committed.result.status, 'generated');
    child.kill('SIGKILL');
    assert.equal((await exited).signal, 'SIGKILL');
    assert.equal((await lines('provider.jsonl')).length, 3);
    assert.equal((await lines('mail.jsonl')).length, 0);
    const prior = await fixture('read', before.runId);
    assert.equal(prior.run.status, 'completed');
    assert.deepEqual(prior.sqliteFiles, []);
    assert.equal(prior.report.report.text, committed.result.report.text);
    assert.equal(prior.report.report.sha256, committed.result.report.sha256);
    assert.equal(
      (await cli('history', ['--task', 'native-postgres'])).occurrences[0].status,
      'generating'
    );

    const cluster = env.V127_COMPOSITION_CLUSTER,
      bin = env.V127_PG_BIN;
    assert.match(cluster, /\/open-etf-v127-pg\.[^/]+\/cluster$/);
    await exec(
      join(bin, 'pg_ctl'),
      [
        '-D',
        cluster,
        '-l',
        join(directory, 'postgres-restarted.log'),
        '-m',
        'fast',
        '-w',
        'restart'
      ],
      { timeout: 15_000 }
    );
    await writeFile(clock, String(due + 2010));
    const recovered = await cli('tick');
    assert.equal(recovered.reconciled[0].status, 'generated');
    assert.equal(recovered.generated.length, 0);
    assert.equal(recovered.deliveries[0].status, 'relay_accepted');
    assert.equal(recovered.deliveries[0].delivered, false);
    const history = await cli('history', ['--task', 'native-postgres']),
      occurrence = history.occurrences[0];
    assert.equal(history.occurrences.length, 1);
    assert.deepEqual(occurrence.report, committed.result.report);
    assert.equal((await lines('mail.jsonl')).length, 1);
    assert.equal((await lines('mail.jsonl'))[0].text, prior.report.report.text);
    await cli('confirm', ['--id', draft.id, '--revision', draft.revision]);
    await cli('tick');
    assert.deepEqual(await cli('history', ['--task', 'native-postgres']), history);
    assert.equal((await lines('provider.jsonl')).length, 3);
    assert.equal((await lines('mail.jsonl')).length, 1);
    const cold = await fixture('read', before.runId);
    assert.notEqual(cold.pid, prior.pid);
    assert.notEqual(cold.pid, committed.pid);
    assert.deepEqual(cold.report, prior.report);
    assert.deepEqual(cold.run, prior.run);
    assert.deepEqual(cold.capacity, prior.capacity);
    assert.equal(cold.projectId, seeded.projectId);
    assert.deepEqual(cold.sqliteFiles, []);
    const summary = {
      schemaVersion: 'schedule-delivery-postgres-integration@1',
      persistence: cold.persistence,
      originalRunId: cold.run.runId,
      reportSha256: cold.report.report.sha256,
      reportBytes: cold.report.report.bytes,
      usage: cold.run.usage,
      admissionTickets: cold.capacity.requests.length,
      providerCalls: 3,
      mailAttempts: 1,
      deliveryStatus: occurrence.delivery.status,
      delivered: occurrence.delivery.delivered,
      actualSigkill: true,
      actualPostgresRestart: true,
      coldPidsDistinct: true,
      unchangedReportAndAccounting: true,
      sqliteFiles: 0,
      restrictedRoles: 2,
      guestDeniedBeforeStorage: true,
      rejectedFixedProjectBindingsBeforeClaim: 6,
      workerWakeOwner:
        'scheduled-delivery tick delegates original native occurrence/Worker; no parallel original scheduler loop installed',
      liveModelCalls: 0,
      realRecipients: 0
    };
    await writeFile(
      join(directory, 'integration-result.json'),
      JSON.stringify(summary, null, 2) + '\n'
    );
    t.diagnostic(JSON.stringify(summary));
  }
);
