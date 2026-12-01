import {scheduleRunId} from './schedule.mjs';
import {confirmScheduledTask} from './scheduled-tasks.mjs';

// Only the host resolves a workspace/conversation to a native project and
// existing source manifest. No client-supplied paths, new store, or worker.
export function createNativeOnceSchedulePort({resolveProject}){
 if(typeof resolveProject!=='function')throw new TypeError('resolveProject is required');
 return async ({workspaceId,conversationId,confirmOnce,question,schedule})=>{
  // The Project API caps run IDs at 64 characters. Keep all 256 digest bits.
  const runId=scheduleRunId(schedule).slice('schedule-'.length);
  const config=await resolveProject({workspaceId,conversationId});
  if(!config?.projectDir||!config?.sourceManifestSha256)
   throw Object.assign(new Error('SCHEDULE_PROJECT_UNAVAILABLE'),{code:'SCHEDULE_PROJECT_UNAVAILABLE'});
  const result=await confirmScheduledTask({projectDir:config.projectDir,
   sourceManifestSha256:config.sourceManifestSha256,runId,confirmOnce,question,schedule});
  return {runId,state:result.schedule.state,scheduledAt:schedule.scheduledInstant};
 };
}
