import { INPUT_CHART_PROMPT_REVISION } from './financial-chart-input.mjs';
import { isReasoningEffort } from './gateway.mjs';
import { RESEARCH_CONTROL, DAILY_BRIEF_BUDGET, DAILY_TOOL_MAX } from './research-control-policy.mjs';
import { validResearchProfile } from './research-intent.mjs';

const failure = code => Object.assign(new Error(code), { code });

/** Normalize the existing flat entry-point options; do not change persisted keys or revision IDs. */
export function resolveRuntimeResearchProfile(request, scope) {
  const { researchControl, dailyBriefBudget, chartPromptRevision, reasoningEffort, researchProfile } = request;
  const { durable, gateway, publication, requireReport, scheduleOperation, allowedTools, extensions,
    hooks, plugins, ordinaryResponse, budget } = scope;
  // Intent approval is not enough: these controls only exist within live root publication.
  function inLiveRootPublication() {
    return durable && !durable.parentRunId && gateway.mode === 'live' && publication && !scheduleOperation;
  }
  function hasTool(name) {
    return allowedTools?.includes(name) && extensions.some(tool => tool.name === name);
  }

  // Keep precedence: a caller setting multiple invalid options sees the same first error.
  const controlled = researchControl === RESEARCH_CONTROL;
  if (researchControl !== undefined &&
      (!controlled || !inLiveRootPublication() || requireReport || !hasTool('render_financial_chart'))) {
    throw failure('INVALID_RESEARCH_CONTROL');
  }

  const daily = dailyBriefBudget === DAILY_BRIEF_BUDGET;
  if (dailyBriefBudget !== undefined) {
    if (!daily || !inLiveRootPublication() || requireReport) throw failure('INVALID_DAILY_BRIEF_BUDGET');
    if (hooks || plugins?.length || ordinaryResponse || researchControl !== undefined) {
      throw failure('INVALID_DAILY_BRIEF_BUDGET');
    }
    if (budget.maxTools !== DAILY_TOOL_MAX || durable.rootLimits?.tool !== DAILY_TOOL_MAX) {
      throw failure('INVALID_DAILY_BRIEF_BUDGET');
    }
  }

  if (chartPromptRevision !== undefined &&
      (chartPromptRevision !== INPUT_CHART_PROMPT_REVISION || !inLiveRootPublication() ||
       !['read_supplied_chart_data', 'build_financial_chart'].every(hasTool))) {
    throw failure('INVALID_CHART_PROMPT_REVISION');
  }

  if (reasoningEffort !== undefined && (!isReasoningEffort(reasoningEffort) || !inLiveRootPublication())) {
    throw failure('INVALID_REASONING_EFFORT');
  }
  if (researchProfile !== undefined && (!validResearchProfile(researchProfile) || !inLiveRootPublication())) {
    throw failure('INVALID_RESEARCH_PROFILE');
  }

  return Object.freeze({
    researchControl, dailyBriefBudget, chartPromptRevision, reasoningEffort, researchProfile,
    controlled, daily, metered: daily || controlled,
  });
}
