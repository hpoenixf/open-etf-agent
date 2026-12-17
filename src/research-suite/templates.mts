import {
  inspectResearchProject,
  submitResearchTask,
  inspectResearchTask
} from '../research-project/project.mts';
import { object } from './boundary.mts';
import { templateStore } from './template-store.mts';
export { normalizeResearchTemplate, RESEARCH_TEMPLATE_LIMITS } from './template-store.mts';
export type { ResearchTemplate, TemplateParameter } from './template-store.mts';

type ProjectOptions = { projectDir: string };
type TemplateAuthorization = {
  providerApproved?: boolean;
  dataApproved?: boolean;
  costApproved?: boolean;
};

export async function openResearchTemplates({ projectDir }: ProjectOptions) {
  const { projectId } = await inspectResearchProject({ projectDir });
  return templateStore(projectDir, projectId);
}

/** CLI admission uses the original ordinary Run. No worker, scheduler or authority is added. */
export async function submitResearchTemplateRun({
  projectDir,
  runId,
  preview,
  sourceManifestSha256,
  authorization,
  asMethod = false
}: ProjectOptions & {
  runId: string;
  preview: unknown;
  sourceManifestSha256: string | null;
  authorization?: TemplateAuthorization;
  asMethod?: boolean;
}) {
  if (!object(preview) || typeof preview.question !== 'string')
    throw Object.assign(new Error('TEMPLATE_PREVIEW_CHANGED'), {
      code: 'TEMPLATE_PREVIEW_CHANGED'
    });
  const question = asMethod
    ? preview.question
    : (await (await openResearchTemplates({ projectDir })).verifyPreview(preview)).question;
  await submitResearchTask({
    projectDir,
    runId,
    question,
    sourceManifestSha256,
    authorization,
    ...(asMethod ? { methodPreview: preview, reportDelivery: 'artifact-required@1' } : {})
  });
  return inspectResearchTask({ projectDir, runId });
}
