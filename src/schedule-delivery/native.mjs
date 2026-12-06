import { createNativeOnceSchedulePort } from '../schedule-once-native.mjs';
import {
  inspectResearchTask,
  workResearchTask,
  readResearchReport,
  cancelResearchTask
} from '../research-project.mjs';
import { canonical, fail, hash, occurrenceSchedule, verifiedReport } from './model.mjs';

const definiteRejections = new Set([
  'PROJECT_LIVE_APPROVAL_REQUIRED',
  'PROJECT_CONFIG_CONFLICT',
  'SCHEDULE_PROJECT_UNAVAILABLE',
  'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED',
  'INVALID_SCHEDULE_WINDOW',
  'SCHEDULE_CONFIRMATION_TOO_LATE'
]);
// Native confirmation must happen BEFORE the original scheduled instant.
// prepare freezes the next native occurrence; generate only wakes that original
// occurrence at its due time. A missing past confirmation is never re-dated.
export function createNativeScheduledGenerator({
  resolveProject,
  resolveControls = async () => ({})
}) {
  if (typeof resolveProject !== 'function' || typeof resolveControls !== 'function')
    fail('SCHEDULE_DELIVERY_NATIVE_CONFIG');
  function selector(item) {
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
  async function readNative(item, config) {
    let inspected;
    try {
      inspected = await inspectResearchTask({ projectDir: config.projectDir, runId: item.runId });
    } catch (error) {
      if (['ENOENT', 'SESSION_NOT_FOUND'].includes(error?.code)) return null;
      throw error;
    }
    const selected = selector(item),
      definition = inspected.definition;
    if (
      definition.runId !== item.runId ||
      definition.question !== selected.question ||
      canonical(definition.schedule) !== canonical(selected.schedule) ||
      definition.sourceManifestSha256 !== config.sourceManifestSha256 ||
      (config.expectedConfigSha256 && hash(definition.config) !== config.expectedConfigSha256)
    )
      fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
    return inspected;
  }
  async function inspectWith(item, config) {
    const inspected = await readNative(item, config);
    if (!inspected) return { status: 'unknown' };
    if (inspected.run?.status === 'completed') {
      const report = await readResearchReport({ projectDir: config.projectDir, runId: item.runId });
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
    if (['cancelled', 'failed'].includes(inspected.run?.status)) {
      const code = inspected.run.snapshot?.code ?? 'NATIVE_GENERATION_FAILED';
      if (/UNKNOWN|INTERRUPT|RESERVED/.test(code)) return { status: 'unknown' };
      return { status: 'failed', definite: true, code };
    }
    if (inspected.schedule?.state === 'missed' || inspected.schedule?.state === 'cancelled')
      return {
        status: 'failed',
        definite: true,
        code: 'NATIVE_' + inspected.schedule.state.toUpperCase()
      };
    return { status: 'unknown' };
  }
  async function configuration(item) {
    const config = await resolveProject(selector(item));
    if (!config?.projectDir || !config?.sourceManifestSha256)
      throw Object.assign(new Error('SCHEDULE_PROJECT_UNAVAILABLE'), {
        code: 'SCHEDULE_PROJECT_UNAVAILABLE',
        definite: true
      });
    return config;
  }
  return {
    async prepare(item) {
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
        if (definiteRejections.has(error?.code))
          return { status: 'failed', definite: true, code: error.code };
        throw error;
      }
    },
    async inspectPreparation(item) {
      const inspected = await readNative(item, await configuration(item));
      if (!inspected) return { status: 'unknown' };
      if (inspected.schedule?.state === 'cancelled')
        return { status: 'failed', definite: true, code: 'NATIVE_CANCELLED' };
      return {
        status: 'prepared',
        receipt: { runId: item.runId, scheduledAt: new Date(item.due).toISOString() }
      };
    },
    async generate(item) {
      const selected = selector(item),
        config = await configuration(item),
        controls = await resolveControls(selected);
      if (item.signal?.aborted)
        return { status: 'failed', definite: true, code: 'CANCELLED_BEFORE_GENERATION' };
      if (!(await readNative(item, config)))
        return { status: 'failed', definite: true, code: 'NATIVE_SCHEDULE_NOT_PREPARED' };
      await workResearchTask({
        ...controls,
        projectDir: config.projectDir,
        runId: item.runId,
        requireFreshSchedule: true,
        hostSignal: item.signal
      });
      return inspectWith(item, config);
    },
    async inspect(item) {
      return inspectWith(item, await configuration(item));
    },
    async cancel(item) {
      const config = await configuration(item);
      let inspected = await readNative(item, config);
      if (!inspected) return { status: 'unknown' };
      if (inspected.run?.status === 'completed' || inspected.run?.status === 'failed')
        return { status: 'terminal' };
      await cancelResearchTask({ projectDir: config.projectDir, runId: item.runId });
      inspected = await readNative(item, config);
      if (inspected?.schedule?.state === 'cancelled' || inspected?.run?.status === 'cancelled')
        return { status: 'cancelled' };
      return { status: 'unknown' };
    }
  };
}
