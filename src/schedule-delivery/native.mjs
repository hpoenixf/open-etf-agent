import {createNativeOnceSchedulePort} from '../schedule-once-native.mjs';
import {inspectResearchTask,workResearchTask,readResearchReport,cancelResearchTask} from '../research-project.mjs';
import {canonical,fail,hash,occurrenceSchedule,verifiedReport} from './model.mjs';

const definiteRejections=new Set(['PROJECT_LIVE_APPROVAL_REQUIRED','PROJECT_CONFIG_CONFLICT','SCHEDULE_PROJECT_UNAVAILABLE',
  'SCHEDULE_EXPLICIT_CONFIRMATION_REQUIRED','INVALID_SCHEDULE_WINDOW']);
// This port adds recurrence around the original one-time scheduled worker.
// It never resumes a possibly dispatched native run. Read-only receipt adoption
// is the sole recovery path. resolveProject must select the same stored host
// project/source/config binding for this occurrence, including after restart.
export function createNativeScheduledGenerator({resolveProject,resolveControls=async()=>({})}){
  if(typeof resolveProject!=='function'||typeof resolveControls!=='function')fail('SCHEDULE_DELIVERY_NATIVE_CONFIG');
  function selector(item){
    const schedule=occurrenceSchedule({workspaceId:item.workspaceId,taskId:item.taskId,revision:item.revision,definition:item.definition},item.due);
    return {workspaceId:item.workspaceId,taskId:item.taskId,occurrenceId:item.occurrenceId,question:item.definition.question,schedule};
  }
  async function inspectWith(item,config){
    let inspected;
    try{inspected=await inspectResearchTask({projectDir:config.projectDir,runId:item.runId});}
    catch(error){if(['ENOENT','SESSION_NOT_FOUND'].includes(error?.code))return {status:'unknown'};throw error;}
    const selected=selector(item),definition=inspected.definition;
    if(definition.runId!==item.runId||definition.question!==selected.question||
      canonical(definition.schedule)!==canonical(selected.schedule)||definition.sourceManifestSha256!==config.sourceManifestSha256||
      config.expectedConfigSha256&&hash(definition.config)!==config.expectedConfigSha256)fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
    if(inspected.run?.status==='completed'){
      const report=await readResearchReport({projectDir:config.projectDir,runId:item.runId});
      return {status:'generated',report:verifiedReport({runId:item.runId,revisionId:report.revision.revisionId,
        sha256:report.report.sha256,text:report.report.text},item.runId)};
    }
    if(['cancelled','failed'].includes(inspected.run?.status)){
      const code=inspected.run.snapshot?.code??'NATIVE_GENERATION_FAILED';
      if(/UNKNOWN|INTERRUPT|RESERVED/.test(code))return {status:'unknown'};
      return {status:'failed',definite:true,code};
    }
    if(inspected.schedule?.state==='missed'||inspected.schedule?.state==='cancelled')return {status:'failed',definite:true,code:'NATIVE_'+inspected.schedule.state.toUpperCase()};
    return {status:'unknown'};
  }
  return {
    async generate(item){
      const chosen=selector(item),config=await resolveProject(chosen);
      if(!config?.projectDir||!config?.sourceManifestSha256)throw Object.assign(new Error('SCHEDULE_PROJECT_UNAVAILABLE'),{code:'SCHEDULE_PROJECT_UNAVAILABLE',definite:true});
      const controls=await resolveControls(chosen);
      if(item.signal?.aborted)return {status:'failed',definite:true,code:'CANCELLED_BEFORE_GENERATION'};
      const confirm=createNativeOnceSchedulePort({resolveProject:async()=>config});
      try{
        const receipt=await confirm({workspaceId:item.workspaceId,conversationId:'task-'+hash([item.workspaceId,item.taskId]).slice(0,48),
          draftId:item.occurrenceId,confirmOnce:true,question:chosen.question,schedule:chosen.schedule});
        if(receipt.runId!==item.runId)fail('SCHEDULE_DELIVERY_NATIVE_BINDING');
        if(item.signal?.aborted){await cancelResearchTask({projectDir:config.projectDir,runId:item.runId});return inspectWith(item,config);}
        await workResearchTask({...controls,projectDir:config.projectDir,runId:item.runId,requireFreshSchedule:true,hostSignal:item.signal});
      }catch(error){if(definiteRejections.has(error?.code))return {status:'failed',definite:true,code:error.code};throw error;}
      return inspectWith(item,config);
    },
    async inspect(item){const config=await resolveProject(selector(item));return inspectWith(item,config);},
    async cancel(item){const config=await resolveProject(selector(item));return cancelResearchTask({projectDir:config.projectDir,runId:item.runId});}
  };
}
