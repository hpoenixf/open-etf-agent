import { scheduleRunId } from './schedule.mjs';
import { confirmScheduledTask } from './scheduled-tasks.mjs';

// Only the host resolves a workspace/conversation to a native project and
// existing source manifest. The host also supplies any live admission for
// this exact stored draft; an Owner login alone does not grant live admission.
export function createNativeOnceSchedulePort({ resolveProject }) {
  if (typeof resolveProject !== 'function') throw new TypeError('resolveProject is required');
  return async ({ workspaceId, conversationId, draftId, confirmOnce, question, schedule }) => {
    if (confirmOnce !== true)
      throw Object.assign(new Error('SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED'), {
        code: 'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED'
      });
    // The Project API caps run IDs at 64 characters. Keep all 256 digest bits.
    const runId = scheduleRunId(schedule).slice('schedule-'.length);
    const config = await resolveProject({
      workspaceId,
      conversationId,
      draftId,
      question,
      schedule: structuredClone(schedule)
    });
    if (!config?.projectDir || !config?.sourceManifestSha256)
      throw Object.assign(new Error('SCHEDULE_PROJECT_UNAVAILABLE'), {
        code: 'SCHEDULE_PROJECT_UNAVAILABLE'
      });
    const result = await confirmScheduledTask({
      projectDir: config.projectDir,
      sourceManifestSha256: config.sourceManifestSha256,
      authorization: config.authorization,
      expectedConfigSha256: config.expectedConfigSha256,
      runId,
      confirmOnce,
      question,
      schedule
    });
    return { runId, state: result.schedule.state, scheduledAt: schedule.scheduledInstant };
  };
}
