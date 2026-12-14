import {
  submitResearchTask,
  inspectResearchProject,
  listResearchScheduledTasks,
  inspectResearchScheduledTask,
  materializeResearchScheduledTask,
  workResearchTask,
  cancelResearchTask
} from '../research-project/project.mts';
import { configuredProjectPostgresUrl } from '../research-project/persistence.mts';
type OperationInput<F> = F extends (request: infer P) => unknown ? P : never;
type Project = { projectDir: string };
type Task = Project & { runId: string };
type Submission = OperationInput<typeof submitResearchTask>;
type ConfirmTask = Submission &
  Task & { confirmOnce: true; schedule: NonNullable<Submission['schedule']> };
type Definition = Awaited<ReturnType<typeof inspectResearchScheduledTask>>['definition'];
type Controls = Omit<
  OperationInput<typeof workResearchTask>,
  'projectDir' | 'runId' | 'hostSignal' | 'requireFreshSchedule'
>;
type Sweep = Project & {
  expectedPostgresProjectId?: string;
  limit?: number;
  hostSignal?: AbortSignal;
  gateway?: Controls extends { gateway?: infer Gateway } ? Gateway : object;
  resolveControls?(definition: Definition): Controls | PromiseLike<Controls>;
};
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export async function confirmScheduledTask({ confirmOnce, ...request }: ConfirmTask) {
  if (confirmOnce !== true) fail('SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED');
  if (!request.schedule) fail('PROJECT_SCHEDULE_REQUIRED');
  await submitResearchTask(request);
  return inspectScheduledTask(request);
}
export const inspectScheduledTask = inspectResearchScheduledTask;
export async function listScheduledTasks({ projectDir }: Project) {
  return { items: await listResearchScheduledTasks({ projectDir }) };
}
export async function cancelScheduledTask({
  projectDir,
  runId,
  preferAsyncSession = false
}: Task & { preferAsyncSession?: boolean }) {
  await inspectScheduledTask({ projectDir, runId });
  const cancellation = { projectDir, runId, preferAsyncSession };
  await cancelResearchTask(cancellation);
  return inspectScheduledTask({ projectDir, runId });
}
// One bounded serial sweep. No timer, background process, recurrence, or automatic
// resume of an already materialized/possibly unknown Run. Original Worker owns work.
export async function runDueScheduledTasks({
  projectDir,
  expectedPostgresProjectId,
  limit = 16,
  hostSignal,
  gateway,
  resolveControls
}: Sweep) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) fail('SCHEDULE_INVALID_LIMIT');
  if (resolveControls !== undefined && typeof resolveControls !== 'function')
    fail('SCHEDULE_INVALID_CONTROLS');
  // The product CLI pins an existing PostgreSQL Project. The unpinned
  // programmatic port remains for isolated fixtures, not as a CLI fallback.
  if (expectedPostgresProjectId !== undefined) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(expectedPostgresProjectId))
      fail('PROJECT_POSTGRES_BINDING_INVALID');
    if (!configuredProjectPostgresUrl()) fail('PROJECT_POSTGRES_REQUIRED');
    await inspectResearchProject({ projectDir, expectedPostgresProjectId });
  }
  async function readBoundTask(runId: string) {
    const current = await inspectScheduledTask({ projectDir, runId });
    if (
      expectedPostgresProjectId !== undefined &&
      current.definition.projectId !== expectedPostgresProjectId
    )
      fail('PROJECT_POSTGRES_BINDING_MISMATCH');
    return current;
  }
  const listed = await listScheduledTasks({ projectDir });
  const items = [];
  let attempted = 0;
  for (const listedTask of listed.items) {
    if (hostSignal?.aborted || attempted >= limit) break;
    const runId = listedTask.definition.runId;
    // Re-read immediately before the original atomic materialization and claim.
    const current = await readBoundTask(runId);
    if (current.schedule.state !== 'confirmed') continue;
    if (!current.definition.schedule) fail('PROJECT_SCHEDULE_REQUIRED');
    const due = Date.parse(current.definition.schedule.scheduledInstant);
    if (Date.now() < due) continue;
    if (Date.now() >= due + current.definition.schedule.maxLatenessMs) {
      await materializeResearchScheduledTask({ projectDir, runId });
      items.push({
        runId,
        state: (await readBoundTask(runId)).schedule.state
      });
      continue;
    }
    const controls = resolveControls ? await resolveControls(current.definition) : { gateway };
    if (hostSignal?.aborted) break;
    // Controls are resolved before a final fresh eligibility observation. They may
    // be asynchronous; cancellation or another wake during it must remain effective.
    const latest = await readBoundTask(runId);
    if (latest.schedule.state !== 'confirmed') continue;
    if (Date.now() >= due + current.definition.schedule.maxLatenessMs) {
      const occurrence = await materializeResearchScheduledTask({ projectDir, runId });
      items.push({ runId, state: occurrence.state });
      continue;
    }
    attempted++;
    const result = await workResearchTask({
      ...controls,
      projectDir,
      runId,
      hostSignal,
      requireFreshSchedule: true
    });
    items.push({
      runId,
      state: (await readBoundTask(runId)).schedule.state,
      workerStatus: 'workerStatus' in result ? (result.workerStatus ?? null) : null
    });
  }
  return { attempted, items, interrupted: hostSignal?.aborted === true };
}
