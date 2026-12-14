import { scheduleRunId } from '../schedule.mjs';
import { confirmScheduledTask } from './tasks.mts';
import type { NativeRequest } from './draft-confirm.mts';

type ProjectSelection = Omit<NativeRequest, 'confirmOnce'>;
type Submission = Parameters<typeof confirmScheduledTask>[0];
type Project = Readonly<{
  projectDir: string;
  sourceManifestSha256: string;
  authorization?: Submission['authorization'];
  expectedConfigSha256?: string;
  expectedPostgresProjectId?: string;
}>;
type Resolution = Project | null | undefined;
type Config = Readonly<{
  resolveProject(selection: ProjectSelection): Resolution | PromiseLike<Resolution>;
}>;

// Only the host resolves a workspace/conversation to a native project and
// existing source manifest. The host also supplies any live admission for
// this exact stored draft; an Owner login alone does not grant live admission.
export function createNativeOnceSchedulePort({ resolveProject }: Config) {
  if (typeof resolveProject !== 'function') throw new TypeError('resolveProject is required');
  return async ({
    workspaceId,
    conversationId,
    draftId,
    confirmOnce,
    question,
    schedule
  }: NativeRequest) => {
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
    const submission = {
      projectDir: config.projectDir,
      sourceManifestSha256: config.sourceManifestSha256,
      authorization: config.authorization,
      expectedConfigSha256: config.expectedConfigSha256,
      expectedPostgresProjectId: config.expectedPostgresProjectId,
      runId,
      confirmOnce,
      question,
      schedule
    };
    const result = await confirmScheduledTask(submission as Submission);
    return { runId, state: result.schedule.state, scheduledAt: schedule.scheduledInstant };
  };
}
