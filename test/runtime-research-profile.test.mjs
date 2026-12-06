import test from 'node:test';
import assert from 'node:assert/strict';
import { INPUT_CHART_PROMPT_REVISION } from '../src/financial-chart-input.mjs';
import { STANDARD_RESEARCH_CONTRACT } from '../src/research-intent.mjs';
import { DAILY_BRIEF_BUDGET, DAILY_TOOL_MAX, RESEARCH_CONTROL } from '../src/research-control-policy.mjs';
import { resolveRuntimeResearchProfile } from '../src/runtime-research-profile.mjs';

const chartInputs = ['read_supplied_chart_data', 'build_financial_chart'];
const allowedTools = ['render_financial_chart', ...chartInputs];
const scope = {
  durable: { rootLimits: { tool: DAILY_TOOL_MAX } },
  gateway: { mode: 'live' },
  publication: true,
  allowedTools,
  extensions: allowedTools.map(name => ({ name })),
  budget: { maxTools: DAILY_TOOL_MAX },
};

test('policies keep their original revision values and exclusive metering modes', () => {
  const ordinary = resolveRuntimeResearchProfile({}, scope);
  assert.equal(ordinary.metered, false);
  assert.equal(ordinary.daily, false);
  assert.equal(ordinary.controlled, false);
  const daily = resolveRuntimeResearchProfile({ dailyBriefBudget: DAILY_BRIEF_BUDGET }, scope);
  assert.equal(daily.dailyBriefBudget, DAILY_BRIEF_BUDGET);
  assert.equal(daily.daily, true);
  assert.equal(daily.controlled, false);
  assert.equal(daily.metered, true);
  const controlled = resolveRuntimeResearchProfile({
    researchControl: RESEARCH_CONTROL,
    chartPromptRevision: INPUT_CHART_PROMPT_REVISION,
    researchProfile: STANDARD_RESEARCH_CONTRACT,
    reasoningEffort: 'high',
  }, scope);
  assert.equal(controlled.researchControl, RESEARCH_CONTROL);
  assert.equal(controlled.controlled, true);
  assert.equal(controlled.daily, false);
  assert.equal(controlled.metered, true);
  assert.equal(controlled.chartPromptRevision, INPUT_CHART_PROMPT_REVISION);
  assert.equal(controlled.researchProfile, STANDARD_RESEARCH_CONTRACT);
  assert.equal(controlled.reasoningEffort, 'high');
  assert.ok(Object.isFrozen(controlled));
});

test('scope still rejects child, fixture, scheduled and nonpublication policies', () => {
  const requested = [
    [{ researchControl: RESEARCH_CONTROL }, 'INVALID_RESEARCH_CONTROL'],
    [{ dailyBriefBudget: DAILY_BRIEF_BUDGET }, 'INVALID_DAILY_BRIEF_BUDGET'],
    [{ chartPromptRevision: INPUT_CHART_PROMPT_REVISION }, 'INVALID_CHART_PROMPT_REVISION'],
    [{ researchProfile: STANDARD_RESEARCH_CONTRACT }, 'INVALID_RESEARCH_PROFILE'],
    [{ reasoningEffort: 'high' }, 'INVALID_REASONING_EFFORT'],
  ];
  const forbidden = [
    { durable: undefined },
    { durable: { ...scope.durable, parentRunId: 'root' } },
    { gateway: { mode: 'fixture' } },
    { publication: false },
    { scheduleOperation: { kind: 'confirm' } },
  ];
  for (const [request, code] of requested) {
    for (const change of forbidden) {
      assert.throws(() => resolveRuntimeResearchProfile(request, { ...scope, ...change }), { code });
    }
  }
});

test('chart extensions must match grants; daily runner still demands both exact ceilings and no hooks or plugins', () => {
  assert.throws(() => resolveRuntimeResearchProfile({ chartPromptRevision: INPUT_CHART_PROMPT_REVISION }, {
    ...scope, allowedTools: [...chartInputs], extensions: [scope.extensions[1]],
  }), { code: 'INVALID_CHART_PROMPT_REVISION' });
  assert.throws(() => resolveRuntimeResearchProfile({ researchControl: RESEARCH_CONTROL }, {
    ...scope, allowedTools: [...chartInputs],
  }), { code: 'INVALID_RESEARCH_CONTROL' });
  for (const change of [
    { budget: { maxTools: DAILY_TOOL_MAX - 1 } },
    { durable: { rootLimits: { tool: DAILY_TOOL_MAX + 1 } } },
    { hooks: {} }, { plugins: [{}] }, { ordinaryResponse: true }, { requireReport: true },
  ]) {
    assert.throws(() => resolveRuntimeResearchProfile({ dailyBriefBudget: DAILY_BRIEF_BUDGET }, {
      ...scope, ...change,
    }), { code: 'INVALID_DAILY_BRIEF_BUDGET' });
  }
  assert.throws(() => resolveRuntimeResearchProfile({ dailyBriefBudget: DAILY_BRIEF_BUDGET,
    researchControl: RESEARCH_CONTROL }, scope), { code: 'INVALID_DAILY_BRIEF_BUDGET' });
});

test('when several requested policies are invalid, existing error precedence is retained', () => {
  const bad = {
    researchControl: 'wrong', dailyBriefBudget: false, chartPromptRevision: '', reasoningEffort: null, researchProfile: false,
  };
  for (const [key, code] of [
    ['researchControl', 'INVALID_RESEARCH_CONTROL'],
    ['dailyBriefBudget', 'INVALID_DAILY_BRIEF_BUDGET'],
    ['chartPromptRevision', 'INVALID_CHART_PROMPT_REVISION'],
    ['reasoningEffort', 'INVALID_REASONING_EFFORT'],
    ['researchProfile', 'INVALID_RESEARCH_PROFILE'],
  ]) {
    assert.throws(() => resolveRuntimeResearchProfile(bad, scope), { code });
    delete bad[key];
  }
});
