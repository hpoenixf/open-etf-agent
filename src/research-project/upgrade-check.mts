import { readdir } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { join, resolve } from 'node:path';
import { readPostgresAdmissionGroup } from '../admission/owner.mts';
import {
  withExistingPostgresSession,
  withPostgresRuntimeScope
} from '../postgres/async-transaction.mts';
import { postgresOwnerScope, type PostgresBinding } from '../postgres/owner-scope.mts';
import { inspectExistingPostgresSession } from '../session/owner.mts';
import type { State } from '../session/contracts.mts';
import { safeDirectory } from '../storage/files.mts';
import { assertHostSnapshotVersion } from '../tools/host-checkpoint.mts';
import { DAILY_BRIEF_BUDGET } from './control-policy.mts';
import { projectPostgres, configuredProjectPostgresUrl } from './persistence.mts';
import {
  inspectResearchProject,
  inspectResearchTask,
  inspectResearchCapacity,
  readProjectJson,
  readResearchPublication,
  readResearchReport
} from './project.mts';
import { classifyResearchRecovery, modelOutcomeUnknown } from './recovery.mts';

type Inventory = {
  projectId: string;
  taskIds: string[];
  installedVersion: string;
  intakePaused: boolean;
};
type Binding = Omit<PostgresBinding, 'namespace'>;
const version = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value);
function requireScope(condition: unknown): asserts condition {
  if (!condition) throw new Error('unknown coverage');
}

// The login can see only one hashed owner scope at a time. Require the operator's
// independent inventory and compare it to the whole paired directory, including empty sets.
async function manifests(projectDir: string, taskIds: string[]) {
  const entries = await readdir(await safeDirectory(join(projectDir, 'tasks')), {
    withFileTypes: true
  });
  const files = new Set(entries.map((entry) => entry.name));
  requireScope(
    entries.every((entry) => entry.isFile()) && taskIds.every((id) => files.delete(id + '.json'))
  );
  for (const id of taskIds) files.delete(id + '.schedule.json');
  requireScope(!files.size);
  return new Set(entries.map((entry) => entry.name));
}

async function pendingTickets(projectDir: string, binding: Binding) {
  const entries = await readdir(await safeDirectory(join(projectDir, 'admission-owners')), {
    withFileTypes: true
  });
  requireScope(entries.length > 0);
  const pending = new Set<string>();
  for (const entry of entries) {
    requireScope(entry.isFile() && /^endpoint-[a-f0-9]{64}\.json$/.test(entry.name));
    const namespace = entry.name.slice(0, -5);
    const owner = { ...binding, namespace };
    await readPostgresAdmissionGroup(owner, namespace);
    const tickets = await withPostgresRuntimeScope(
      binding.connectionString,
      { scope: postgresOwnerScope(owner, 'admission'), readOnly: true },
      async (tx) =>
        (
          await tx.query<{ request_id: string }>(
            "SELECT request_id FROM requests WHERE state NOT IN ('completed','cancelled')"
          )
        ).rows
    );
    for (const ticket of tickets) pending.add(ticket.request_id);
  }
  return pending;
}

function describe(run: State, now: number) {
  const state = run.snapshot;
  const recovery = classifyResearchRecovery(run, [], now);
  const pending = run.status === 'active' || run.owner !== null || run.leaseUntil > now;
  const waiting = state.phase === 'awaiting-response';
  const uncertain =
    modelOutcomeUnknown(state) ||
    state.phase === 'tool-dispatched' ||
    !!state.unknownEffects?.length ||
    !!state.partialEffects?.length;
  let compatible = true;
  try {
    if (state.host != null) assertHostSnapshotVersion(state.host);
  } catch {
    compatible = false;
  }
  return {
    state: waiting ? 'waiting' : run.status,
    leased: recovery.action === 'wait-owner',
    execution: compatible ? 'protocol-supported' : 'incompatible',
    pending,
    uncertain
  };
}

async function checkTask(
  projectDir: string,
  runId: string,
  binding: Binding,
  now: number,
  files: Set<string>,
  pending: Set<string>
) {
  const task = { projectDir, runId };
  const observed = await inspectResearchTask(task);
  const { definition, run } = observed;
  requireScope(!!definition.schedule === files.has(runId + '.schedule.json'));
  const postgres = { ...binding, namespace: runId };
  const ids = await withExistingPostgresSession(
    postgres,
    { profileVersions: [2, 3, 4, 5, 6, 7], readOnly: true },
    async (tx) =>
      (await tx.query<{ run_id: string }>('SELECT run_id FROM runs ORDER BY run_id')).rows.map(
        (row) => row.run_id
      )
  );
  if (!run) {
    requireScope(definition.schedule && !ids.length && 'schedule' in observed);
    const scheduled = observed.schedule.state;
    requireScope(['confirmed', 'missed', 'cancelled', 'revoked'].includes(scheduled));
    return {
      state: scheduled === 'confirmed' ? 'waiting' : scheduled,
      pending: scheduled === 'confirmed',
      uncertain: false,
      execution: 'not-materialized',
      output: 'none',
      children: []
    };
  }
  requireScope(ids.includes(run.runId) && run.rootId === run.runId && run.parentRunId === null);
  const root = describe(run, now);
  if (
    definition.harness !== undefined &&
    (definition.harness !== 'single-call@1' || definition.dailyBriefBudget !== DAILY_BRIEF_BUDGET)
  )
    root.execution = 'incompatible';
  const children = [];
  for (const id of ids) {
    if (id === run.runId) continue;
    const child = await inspectExistingPostgresSession({
      directory: join(projectDir, 'sessions', runId),
      postgres,
      runId: id
    });
    requireScope(child.run.rootId === run.runId && child.run.parentRunId === run.runId);
    children.push(describe(child.run, now));
  }
  const capacity = await inspectResearchCapacity(task);
  requireScope(capacity.projectId === binding.workspace);
  for (const ticket of capacity.requests) {
    // A reservation can legitimately lack an Admission ticket (e.g. a fixture
    // or pre-dispatch refusal). Never infer a successful dispatch from a gap.
    if (!ticket) {
      requireScope(definition.config.gateway.mode === 'fixture' || root.uncertain);
      continue;
    }
    pending.delete(ticket.ticketId);
    if (ticket.state === 'dispatched' || ticket.state === 'unknown') root.uncertain = true;
    if (ticket.state === 'queued' || ticket.state === 'admitted') root.pending = true;
  }
  let output = 'none';
  if (run.status === 'completed' || run.snapshot.publication || run.snapshot.host?.receipt) {
    const { publication } = await readResearchPublication(task);
    if (run.snapshot.host?.receipt) await readResearchReport(task);
    if (publication || run.snapshot.host?.receipt) output = 'readable';
    else requireScope(run.status !== 'completed');
  }
  return { ...root, output, children };
}

export async function checkUpgrade(projectDir: string, inventoryPath: string) {
  const now = Date.now();
  const tasks = [];
  const reasons = new Set<string>();
  let installed: string | null = null,
    candidate: string | null = null,
    declared: number | null = null;
  let stage = 'verify-candidate-and-inventory';
  let complete = false;
  try {
    const manifest = await readProjectJson(findPackageJSON(import.meta.url)!);
    requireScope(manifest.name === 'open-etf-agent' && version(manifest.version));
    candidate = manifest.version;
    const input = await readProjectJson<Inventory>(inventoryPath);
    requireScope(version(input.installedVersion));
    installed = input.installedVersion;
    requireScope(
      input.intakePaused === true &&
        typeof input.projectId === 'string' &&
        !!input.projectId &&
        Array.isArray(input.taskIds) &&
        input.taskIds.every(
          (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)
        ) &&
        new Set(input.taskIds).size === input.taskIds.length
    );
    declared = input.taskIds.length;
    stage = 'verify-project-schema-role-and-connection';
    requireScope(configuredProjectPostgresUrl());
    const project = await inspectResearchProject({
      projectDir,
      expectedPostgresProjectId: input.projectId
    });
    const binding = projectPostgres(project);
    requireScope(binding);
    stage = 'verify-paired-inventory';
    const files = await manifests(projectDir, input.taskIds);
    const pending = await pendingTickets(projectDir, binding);
    for (const [index, id] of input.taskIds.entries()) {
      try {
        const task = await checkTask(projectDir, id, binding, now, files, pending);
        tasks.push({ index, ...task });
        for (const item of [task, ...task.children]) {
          if (item.pending) reasons.add('drain-on-installed-version');
          if (item.uncertain) reasons.add('reconcile-original-attempts-before-retry');
          if (item.execution === 'incompatible') reasons.add('isolate-incompatible-runs');
        }
      } catch {
        tasks.push({ index, state: 'unknown' });
        reasons.add('verify-session-capacity-and-original-output');
      }
    }
    if (pending.size) reasons.add('reconcile-unmatched-tickets');
    const finalFiles = await manifests(projectDir, input.taskIds);
    requireScope(
      files.size === finalFiles.size && [...files].every((name) => finalFiles.has(name))
    );
    requireScope(!reasons.has('verify-session-capacity-and-original-output') && !pending.size);
    complete = true;
  } catch {
    reasons.add(stage);
  }
  return {
    checkedAt: new Date(now).toISOString(),
    installed,
    candidate,
    scope: 'one-project-research-runs',
    declared,
    complete,
    candidateProtocols: ['postgres@1', 'runtime-checkpoint@1', 'tool-host@2'],
    status: !complete ? 'unknown' : reasons.size ? 'blocked' : 'clear',
    tasks,
    next: [...reasons, 'recheck-after-any-change-or-resuming-intake']
  };
}

if (import.meta.main) {
  const [directory, inventory] = process.argv.slice(2);
  const result = await checkUpgrade(
    resolve(directory || '.'),
    process.argv.length === 4 && directory ? inventory : ''
  );
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.status === 'clear' ? 0 : result.status === 'blocked' ? 1 : 2;
}
