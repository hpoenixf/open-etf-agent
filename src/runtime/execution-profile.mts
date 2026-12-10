import {
  RESPONSE_BINDING,
  hasResponseComposition,
  hasOwnerClarification,
  responseCanonical
} from '../human-response.mjs';
import { hasInteractionBinding, validateInteractionConfig } from '../human-interaction.mjs';
import {
  RESEARCH_CONTROL,
  DAILY_BRIEF_BUDGET,
  DAILY_TOOL_MAX
} from '../research-control-policy.mjs';
import { INPUT_CHART_PROMPT_REVISION } from '../financial-chart-input.mjs';
import { PUBLICATION_BINDING } from '../publication.mjs';
import { isReasoningEffort } from '../gateway.mjs';
import { validResearchProfile } from '../research-intent.mjs';

type Binding = { readonly id: string; readonly version: string };
type Options = {
  ordinaryResponse: unknown;
  interaction?: unknown;
  publication: unknown;
  documentProtection: boolean;
  documentCatalog?: unknown;
  pdfInput?: unknown;
  gateway: { readonly mode: unknown };
  durable?: {
    readonly bindings?: { readonly adapters?: readonly Binding[] };
    readonly store: { readonly schemaVersion: unknown };
    readonly parentRunId?: string | null;
    readonly rootLimits?: { readonly tool?: number };
  };
  plugins?: readonly unknown[];
  hooks?: unknown;
  extensions: readonly { readonly name: string }[];
  workingInput?: unknown;
  submitting: boolean;
  hostSignal?: unknown;
  allowedTools?: readonly string[];
  requireReport: boolean;
  scheduleOperation?: unknown;
  budget: { readonly maxTools: number };
  researchControl?: unknown;
  dailyBriefBudget?: unknown;
  chartPromptRevision?: unknown;
  reasoningEffort?: unknown;
  researchProfile?: unknown;
};

const failure = (code: string) => Object.assign(new Error(code), { code });

// This is admission policy, not execution. No store reads or writes, plugin
// activation or external effects belong inside the profile checks.
export function validateExecutionProfile({
  ordinaryResponse,
  interaction,
  publication,
  documentProtection,
  documentCatalog,
  pdfInput,
  gateway,
  durable,
  plugins,
  hooks,
  extensions,
  workingInput,
  submitting,
  hostSignal,
  allowedTools,
  requireReport,
  scheduleOperation,
  budget,
  researchControl,
  dailyBriefBudget,
  chartPromptRevision,
  reasoningEffort,
  researchProfile
}: Options): {
  ownerClarification: boolean;
  multiResponse: boolean;
  dailyBudget: boolean;
  meteredControl: boolean;
} {
  if (typeof ordinaryResponse !== 'boolean') throw failure('ORDINARY_PROFILE_REQUIRED');
  const responseBinding = durable?.bindings?.adapters?.find(
    (item) => item.id === RESPONSE_BINDING.id
  );
  const ownerClarification = hasOwnerClarification(durable?.bindings);
  const multiResponse = ordinaryResponse && hasInteractionBinding(durable?.bindings);
  if (multiResponse) {
    if (!durable || durable.store.schemaVersion !== 6 || durable.parentRunId || documentProtection)
      throw failure('ORDINARY_PROFILE_REQUIRED');
    validateInteractionConfig(interaction);
  } else if (interaction !== undefined) throw failure('ORDINARY_PROFILE_REQUIRED');
  if (!multiResponse && ordinaryResponse && hasResponseComposition(durable?.bindings)) {
    if (!durable || durable.store.schemaVersion !== 3 || durable.parentRunId || documentProtection)
      throw failure('ORDINARY_PROFILE_REQUIRED');
  } else if (
    !multiResponse &&
    (ordinaryResponse
      ? !durable ||
        durable.store.schemaVersion !== 3 ||
        responseCanonical(responseBinding) !== responseCanonical(RESPONSE_BINDING) ||
        documentCatalog !== undefined ||
        pdfInput !== undefined ||
        gateway.mode !== 'fixture' ||
        plugins ||
        hooks ||
        extensions.length ||
        workingInput ||
        durable.parentRunId ||
        submitting ||
        hostSignal !== undefined
      : responseBinding !== undefined)
  )
    throw failure('ORDINARY_PROFILE_REQUIRED');
  const publicationBinding = durable?.bindings?.adapters?.find(
    (item) => item.id === PUBLICATION_BINDING.id
  );
  if (
    typeof publication !== 'boolean' ||
    (publication
      ? !durable || responseCanonical(publicationBinding) !== responseCanonical(PUBLICATION_BINDING)
      : publicationBinding !== undefined)
  )
    throw failure('PUBLICATION_BINDING_MISMATCH');
  if (publication && durable!.parentRunId) throw failure('PUBLICATION_SCOPE_MISMATCH');
  if (
    researchControl !== undefined &&
    (researchControl !== RESEARCH_CONTROL ||
      !durable ||
      durable.parentRunId ||
      gateway.mode !== 'live' ||
      !publication ||
      requireReport ||
      scheduleOperation ||
      !allowedTools?.includes('render_financial_chart') ||
      !extensions.some((x) => x.name === 'render_financial_chart'))
  )
    throw failure('INVALID_RESEARCH_CONTROL');
  const dailyBudget = dailyBriefBudget === DAILY_BRIEF_BUDGET;
  if (
    dailyBriefBudget !== undefined &&
    (!dailyBudget ||
      !durable ||
      durable.parentRunId ||
      gateway.mode !== 'live' ||
      !publication ||
      requireReport ||
      scheduleOperation ||
      hooks ||
      plugins?.length ||
      ordinaryResponse ||
      researchControl !== undefined ||
      budget.maxTools !== DAILY_TOOL_MAX ||
      durable.rootLimits?.tool !== DAILY_TOOL_MAX)
  )
    throw failure('INVALID_DAILY_BRIEF_BUDGET');
  const meteredControl = dailyBudget || researchControl === RESEARCH_CONTROL;
  if (
    chartPromptRevision !== undefined &&
    (chartPromptRevision !== INPUT_CHART_PROMPT_REVISION ||
      !durable ||
      durable.parentRunId ||
      gateway.mode !== 'live' ||
      !publication ||
      scheduleOperation ||
      !['read_supplied_chart_data', 'build_financial_chart'].every(
        (name) => allowedTools?.includes(name) && extensions.some((x) => x.name === name)
      ))
  )
    throw failure('INVALID_CHART_PROMPT_REVISION');
  if (
    reasoningEffort !== undefined &&
    (!isReasoningEffort(reasoningEffort) ||
      !durable ||
      durable.parentRunId ||
      gateway.mode !== 'live' ||
      !publication ||
      scheduleOperation)
  )
    throw failure('INVALID_REASONING_EFFORT');
  if (
    researchProfile !== undefined &&
    (!validResearchProfile(researchProfile) ||
      !durable ||
      durable.parentRunId ||
      gateway.mode !== 'live' ||
      !publication ||
      scheduleOperation)
  )
    throw failure('INVALID_RESEARCH_PROFILE');

  return { ownerClarification, multiResponse, dailyBudget, meteredControl };
}
