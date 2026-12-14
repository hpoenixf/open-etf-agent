import { createNativeOnceSchedulePort } from '../schedule/once-native.mts';
import {
  inspectResearchProject,
  inspectResearchTask,
  workResearchTask,
  readResearchReport,
  cancelResearchTask
} from '../research-project/project.mts';
import { configuredProjectPostgresUrl } from '../research-project/persistence.mts';
import { canonical, fail, hash, id, occurrenceSchedule, verifiedReport } from './model.mts';

type OccurrenceKey = Parameters<typeof occurrenceSchedule>[0];
export type NativeItem = OccurrenceKey & {
  definition: OccurrenceKey['definition'] & { question: string };
  due: number;
  occurrenceId: string;
  runId: string;
  signal?: AbortSignal;
};
type NativeSelection = {
  workspaceId: string;
  taskId: string;
  occurrenceId: string;
  question: string;
  schedule: ReturnType<typeof occurrenceSchedule>;
};
type OperationInput<F> = F extends (request: infer P) => unknown ? P : never;
type NativeProject = {
  sourceManifestSha256: string;
  expectedConfigSha256?: string;
  authorization?: OperationInput<
    typeof import('../research-project/project.mts').submitResearchTask
  >['authorization'];
};
type Controls = Omit<
  OperationInput<typeof workResearchTask>,
  'projectDir' | 'runId' | 'requireFreshSchedule' | 'hostSignal'
>;
type MaybePromise<T> = T | Promise<T>;
type Unresolved = { status: 'unknown' } | { status: 'failed'; definite: true; code: string };
type NativeGeneration =
  { status: 'generated'; report: ReturnType<typeof verifiedReport> } | Unresolved;
type NativePreparation =
  { status: 'prepared'; receipt: { runId: string; scheduledAt: string } } | Unresolved;
type NativeCancellation = { status: 'terminal' | 'cancelled' | 'unknown' };
interface GeneratorOptions {
  project: Readonly<{ workspaceId: string; projectId: string; projectDir: string }>;
  resolveProject(selection: NativeSelection): MaybePromise<NativeProject | undefined | null>;
  resolveControls?(selection: NativeSelection): MaybePromise<Controls>;
}
const codeOf = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;

const definiteRejections = new Set([
  'PROJECT_LIVE_APPROVAL_REQUIRED',
  'PROJECT_CONFIG_CONFLICT',
  'PROJECT_POSTGRES_BINDING_MISMATCH',
  'SCHEDULE_PROJECT_UNAVAILABLE',
  'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED',
  'INVALID_SCHEDULE_WINDOW',
  'SCHEDULE_CONFIRMATION_TOO_LATE'
]);
// Native confirmation must happen BEFORE the original scheduled instant.
// prepare freezes the next native occurrence; generate only wakes that original
// occurrence at its due time. A missing past confirmation is never re-dated.
export function createNativeScheduledGenerator({
  project,
  resolveProject,
  resolveControls = async () => ({})
}: GeneratorOptions) {
  if (typeof resolveProject !== 'function' || typeof resolveControls !== 'function')
    fail('SCHEDULE_DELIVERY_NATIVE_CONFIG');
  if (
    typeof project?.projectDir !== 'string' ||
    !project.projectDir ||
    typeof project.projectId !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(project.projectId)
  )
    fail('SCHEDULE_DELIVERY_PROJECT_BINDING_REQUIRED');
  // Queue label and immutable Project UUID are different identities. Neither
  // comes from a draft, task payload, model output or an HTTP-supplied path.
  const { projectDir, projectId, workspaceId: boundWorkspace } = project;
  id(boundWorkspace);
  function checkWorkspace(workspaceId: string) {
    if (workspaceId !== boundWorkspace) fail('SCHEDULE_DELIVERY_PROJECT_BINDING_MISMATCH');
  }
  async function verifyWorkspace(workspaceId: string) {
    checkWorkspace(workspaceId);
    if (!configuredProjectPostgresUrl()) fail('SCHEDULE_DELIVERY_PROJECT_POSTGRES_REQUIRED');
    try {
      await inspectResearchProject({ projectDir, expectedPostgresProjectId: projectId });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'ENOENT') fail('SCHEDULE_DELIVERY_PROJECT_UNAVAILABLE');
      if (code === 'PROJECT_POSTGRES_FRESH_WORKSPACE_REQUIRED')
        fail('SCHEDULE_DELIVERY_PROJECT_POSTGRES_REQUIRED');
      if (code === 'PROJECT_POSTGRES_BINDING_MISMATCH')
        fail('SCHEDULE_DELIVERY_PROJECT_BINDING_MISMATCH');
      if (code?.startsWith('POSTGRES_')) fail('SCHEDULE_DELIVERY_PROJECT_POSTGRES_UNAVAILABLE');
      throw error;
    }
  }
  function selector(item: NativeItem): NativeSelection {
    const schedule = occurrenceSchedule(
      {
        workspaceId: item.workspaceId,
        taskId: item.taskId,
        revision: item.revision,
        definition: item.definition
      },
      item.due
    );
    return {
      workspaceId: item.workspaceId,
      taskId: item.taskId,
      occurrenceId: item.occurrenceId,
      question: item.definition.question,
      schedule
    };
  }
  async function readNative(item: NativeItem, config: NativeProject) {
    let inspected;
    try {
      inspected = await inspectResearchTask({ projectDir, runId: item.runId });
    } catch (error) {
      const code = codeOf(error);
      if (code === 'ENOENT' || code === 'SESSION_NOT_FOUND') return null;
      throw error;
    }
    const selected = selector(item),
      definition = inspected.definition;
    if (
      definition.runId !== item.runId ||
      definition.projectId !== projectId ||
      definition.question !== selected.question ||
      canonical(definition.schedule) !== canonical(selected.schedule) ||
      definition.sourceManifestSha256 !== config.sourceManifestSha256 ||
      (config.expectedConfigSha256 && hash(definition.config) !== config.expectedConfigSha256)
    )
      fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
    return inspected;
  }
  async function inspectWith(item: NativeItem, config: NativeProject): Promise<NativeGeneration> {
    const inspected = await readNative(item, config);
    if (!inspected) return { status: 'unknown' };
    if (inspected.run?.status === 'completed') {
      const report = await readResearchReport({ projectDir, runId: item.runId });
      return {
        status: 'generated',
        report: verifiedReport(
          {
            runId: item.runId,
            revisionId: report.revision.revisionId,
            sha256: report.report.sha256,
            text: report.report.text
          },
          item.runId
        )
      };
    }
    if (inspected.run?.status === 'cancelled' || inspected.run?.status === 'failed') {
      const code = inspected.run.snapshot?.code ?? 'NATIVE_GENERATION_FAILED';
      if (/UNKNOWN|INTERRUPT|RESERVED/.test(code)) return { status: 'unknown' };
      return { status: 'failed', definite: true, code };
    }
    const schedule = 'schedule' in inspected ? inspected.schedule : undefined;
    if (schedule?.state === 'missed' || schedule?.state === 'cancelled')
      return {
        status: 'failed',
        definite: true,
        code: 'NATIVE_' + schedule.state.toUpperCase()
      };
    return { status: 'unknown' };
  }
  async function configuration(item: NativeItem) {
    checkWorkspace(item.workspaceId);
    const config = await resolveProject(selector(item));
    if (!config?.sourceManifestSha256)
      throw Object.assign(new Error('SCHEDULE_PROJECT_UNAVAILABLE'), {
        code: 'SCHEDULE_PROJECT_UNAVAILABLE',
        definite: true
      });
    await verifyWorkspace(item.workspaceId);
    return {
      projectDir,
      expectedPostgresProjectId: projectId,
      sourceManifestSha256: config.sourceManifestSha256,
      expectedConfigSha256: config.expectedConfigSha256,
      authorization: config.authorization
    };
  }
  return {
    verifyWorkspace,
    async prepare(item: NativeItem): Promise<NativePreparation> {
      try {
        const selected = selector(item),
          config = await configuration(item);
        const confirm = createNativeOnceSchedulePort({ resolveProject: async () => config });
        const receipt = await confirm({
          workspaceId: item.workspaceId,
          conversationId: 'task-' + hash([item.workspaceId, item.taskId]).slice(0, 48),
          draftId: item.occurrenceId,
          confirmOnce: true,
          question: selected.question,
          schedule: selected.schedule
        });
        if (receipt.runId !== item.runId) fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
        return {
          status: 'prepared',
          receipt: { runId: item.runId, scheduledAt: receipt.scheduledAt }
        };
      } catch (error) {
        const code = codeOf(error);
        if (code && definiteRejections.has(code)) return { status: 'failed', definite: true, code };
        throw error;
      }
    },
    async inspectPreparation(item: NativeItem): Promise<NativePreparation> {
      const inspected = await readNative(item, await configuration(item));
      if (!inspected) return { status: 'unknown' };
      const schedule = 'schedule' in inspected ? inspected.schedule : undefined;
      if (schedule?.state === 'cancelled')
        return { status: 'failed', definite: true, code: 'NATIVE_CANCELLED' };
      return {
        status: 'prepared',
        receipt: { runId: item.runId, scheduledAt: new Date(item.due).toISOString() }
      };
    },
    async generate(item: NativeItem): Promise<NativeGeneration> {
      const selected = selector(item),
        config = await configuration(item),
        controls = await resolveControls(selected);
      if (item.signal?.aborted)
        return { status: 'failed', definite: true, code: 'CANCELLED_BEFORE_GENERATION' };
      if (!(await readNative(item, config)))
        return { status: 'failed', definite: true, code: 'NATIVE_SCHEDULE_NOT_PREPARED' };
      await workResearchTask({
        ...controls,
        projectDir,
        runId: item.runId,
        requireFreshSchedule: true,
        hostSignal: item.signal
      });
      return inspectWith(item, config);
    },
    async inspect(item: NativeItem): Promise<NativeGeneration> {
      return inspectWith(item, await configuration(item));
    },
    async cancel(item: NativeItem): Promise<NativeCancellation> {
      const config = await configuration(item);
      let inspected = await readNative(item, config);
      if (!inspected) return { status: 'unknown' };
      if (inspected.run?.status === 'completed' || inspected.run?.status === 'failed')
        return { status: 'terminal' };
      await cancelResearchTask({ projectDir, runId: item.runId });
      inspected = await readNative(item, config);
      const schedule = inspected && 'schedule' in inspected ? inspected.schedule : undefined;
      if (schedule?.state === 'cancelled' || inspected?.run?.status === 'cancelled')
        return { status: 'cancelled' };
      return { status: 'unknown' };
    }
  };
}
