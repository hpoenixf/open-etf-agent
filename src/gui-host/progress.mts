import { readProgressWindow, type ProgressRun } from '../conversation/progress.mts';
import { dirname, resolve } from 'node:path';
import { readTimeline } from '../runtime/observe.mts';
import { isReasoningEffort } from '../providers/chat.mts';

type TimelineEntry = {
  runId?: string;
  rootId?: string;
  sequence?: number;
  type?: string;
  reasoningEffort?: string;
};
export type EffortReceipt = {
  requested: string;
  serialized: string | null;
  providerAdoption: 'unconfirmed';
};
export async function readGuiReasoningEffort(
  projectDir: string,
  run: ProgressRun | null | undefined,
  requested: unknown
): Promise<EffortReceipt | undefined> {
  if (typeof requested !== 'string' || !isReasoningEffort(requested)) return undefined;
  const result: EffortReceipt = { requested, serialized: null, providerAdoption: 'unconfirmed' };
  if (
    typeof run?.directory !== 'string' ||
    dirname(resolve(run.directory)) !== resolve(projectDir, 'outputs') ||
    run.definition?.config?.reasoningEffort !== requested
  )
    return result;
  try {
    const { entries }: { entries: readonly TimelineEntry[] } = await readTimeline(run.directory);
    if (
      entries.some(
        (e) =>
          e.type === 'model_proposal' &&
          e.runId === run.runId &&
          e.rootId === run.rootId &&
          Number.isSafeInteger(e.sequence) &&
          e.reasoningEffort === requested
      )
    )
      result.serialized = requested;
  } catch {
    /* No readable evidence is not proof of serialization. */
  }
  return result;
}

export async function readGuiResearchProgress(
  projectDir: string,
  run: ProgressRun | null | undefined
) {
  return {
    schemaVersion: 'gui-research-progress@1' as const,
    ...(await readProgressWindow(projectDir, run))
  };
}
