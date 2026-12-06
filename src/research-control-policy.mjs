const evidence = Object.freeze({ kind: 'evidence', debit: true });
const metered = Object.freeze({ kind: 'metered', debit: true });
const local = Object.freeze({ kind: 'bounded-local', debit: false });
const delivery = Object.freeze({ kind: 'delivery', debit: false });
const toolPolicies = new Map([
  ...[
    'search_pages',
    'read_page',
    'mcp_read_page',
    'read_pdf_page',
    'read_pdf_cell',
    'public_web_search',
    'public_web_search_deepseek',
    'public_web_search_yuanbao',
    'public_web_search_yuanbao_mcp',
    'public_web_read',
    'public_web_continue',
    'public_web_linked_pdf_page',
    'wind_fund_daily_close',
    'knowledge_query',
    'memory_search',
    'memory_read'
  ].map((name) => [name, evidence]),
  ...[
    'compute_chart_formula',
    'calculate_change',
    'update_research_needs',
    'select_research_intent',
    'request_deep_research',
    'read_research_skill'
  ].map((name) => [name, local]),
  ...['render_financial_chart', 'save_report', 'send_answer_part'].map((name) => [name, delivery]),
  ...[
    'read_result',
    'read_note',
    'read_skill',
    'read_skill_resource',
    'list_skills',
    'ask_response',
    'create_csv'
  ].map((name) => [name, metered])
]);
export const researchToolPolicy = (name) => toolPolicies.get(name) ?? metered;
export function omitsToolDebit(active, proposed, effective = proposed) {
  return active === true && proposed === effective && !researchToolPolicy(proposed).debit;
}
export function evidenceUsage(messages) {
  const calls = new Map(),
    counted = new Set(),
    groups = new Set();
  for (const frame of messages) {
    if (frame.role === 'assistant' && Array.isArray(frame.calls))
      for (const call of frame.calls) {
        calls.set(call.id, { name: call.name, group: frame });
      }
    if (frame.role !== 'tool') continue;
    const entry = calls.get(frame.callId),
      result = frame.result;
    if (
      !entry ||
      counted.has(frame.callId) ||
      result?.callId !== frame.callId ||
      result.dispatched !== true ||
      researchToolPolicy(result.effective?.name ?? entry.name).kind !== 'evidence'
    )
      continue;
    counted.add(frame.callId);
    groups.add(entry.group);
  }
  return { calls: counted.size, rounds: groups.size };
}
export const MILESTONES = Object.freeze([20, 50, 80]);
const guidance = {
  20: 'Check which evidence gaps matter to the question.',
  50: 'Start synthesizing verified evidence. Prioritize material gaps.',
  80: 'Stop broadening the search. Check only a gap that could change the conclusion, then write and deliver from existing evidence.'
};
export function evidenceMilestone(messages, { maxRounds, maxTools }) {
  if (
    !Number.isSafeInteger(maxRounds) ||
    maxRounds < 1 ||
    !Number.isSafeInteger(maxTools) ||
    maxTools < 1
  )
    return 0;
  const { calls, rounds } = evidenceUsage(messages);
  return (
    MILESTONES.filter(
      (level) => calls * 100 >= level * maxTools || rounds * 100 >= level * maxRounds
    ).at(-1) ?? 0
  );
}
export const evidenceAdvisory = (level) =>
  MILESTONES.includes(level)
    ? 'Evidence acquisition advisory: ' +
      level +
      '% of the acquisition allowance used. ' +
      guidance[level] +
      ' This is not task progress and does not grant more budget.'
    : null;

export const RESEARCH_CONTROL = 'research-control@1';
export const DAILY_BRIEF_BUDGET = 'daily-brief-budget@1';
export const DAILY_SEARCH_RECOMMENDED = 15;
export const DAILY_SEARCH_MAX = 25;
export const DAILY_TOOL_MAX = 60;
const dailySearchTools = new Set([
  'public_web_search',
  'public_web_search_deepseek',
  'public_web_search_yuanbao',
  'public_web_search_yuanbao_mcp'
]);
export const isDailySearchTool = (name) => dailySearchTools.has(name);
export function dailySearchCount(messages) {
  const proposals = new Map(),
    completed = new Set();
  for (const m of messages) {
    if (m.role === 'assistant') for (const c of m.calls ?? []) proposals.set(c.id, c.name);
    if (
      m.role === 'tool' &&
      m.result?.callId === m.callId &&
      m.result.dispatched === true &&
      proposals.has(m.callId) &&
      isDailySearchTool(m.result.effective?.name ?? proposals.get(m.callId))
    )
      completed.add(m.callId);
  }
  return completed.size;
}
export function dailyBriefTurn({ searches, remainingTools, slots }) {
  if (slots <= 2 || remainingTools <= 0) return 'deliver';
  return searches >= DAILY_SEARCH_MAX
    ? 'close-search'
    : searches >= DAILY_SEARCH_RECOMMENDED
      ? 'recommend-close'
      : null;
}
export function complexFiling(text) {
  if (typeof text !== 'string') return false;
  const ownerRequest = text.slice(0, 2000);
  return (
    /财报|财务报告|年报|季报|financial (?:report|statements?)|earnings (?:report|release)|annual report|quarterly results|10-[qk]/iu.test(
      ownerRequest
    ) &&
    /解读|分析|多图|尽可能多|复算|比较|多季度|多期|analysis|deep dive|multiple charts|as many charts|recalculat|compare .*quarters/iu.test(
      ownerRequest
    )
  );
}

// Once a filing has readable original evidence, a long search phase must
// leave time for chart composition as well as the final answer. Short task
// budgets still reserve only their existing final turn.
export function closeFilingAcquisition({
  filing,
  originalsRead,
  acquisitionCalls,
  slots,
  modelLimit
}) {
  return (
    filing === true &&
    originalsRead > 0 &&
    (acquisitionCalls >= 10 || (modelLimit > 4 && slots <= 4))
  );
}

// Match the maximum rendered views. Count only settled, distinct saved charts,
// not calls that returned an unavailable result or repeated the same figure.
export const FINANCIAL_CHART_VIEW_LIMIT = 8;
export function chartDisplayKey(view) {
  if (
    view?.schemaVersion !== 'financial-chart-view@1' ||
    typeof view.kind !== 'string' ||
    !Array.isArray(view.keys) ||
    !Array.isArray(view.series)
  )
    return null;
  // A receipt contains call identity; use the projected data to identify a chart.
  return JSON.stringify([
    view.kind,
    view.unit,
    view.asOf,
    view.periodStart,
    view.keys,
    view.series.map((s) => [s.label, s.values, s.mark, ...(view.axes ? [s.axis, s.unit] : [])]),
    ...(Array.isArray(view.events) && view.events.length ? [view.events] : [])
  ]);
}
export function savedChartCount(messages) {
  const proposals = new Map(),
    saved = new Set();
  for (const frame of messages) {
    if (frame.role === 'assistant' && Array.isArray(frame.calls))
      for (const call of frame.calls) proposals.set(call.id, call.name);
    if (frame.role !== 'tool' || proposals.get(frame.callId) !== 'render_financial_chart') continue;
    const r = frame.result,
      v = r?.value;
    if (
      r?.callId === frame.callId &&
      r.dispatched === true &&
      r.status === 'succeeded' &&
      v?.schemaVersion === 'agent-financial-chart@1' &&
      v.status === 'saved' &&
      /^[a-f0-9]{64}$/.test(v.view?.integrity ?? '')
    ) {
      const key = chartDisplayKey(v.view);
      if (key !== null) saved.add(key);
    }
  }
  return saved.size;
}

// Rendering does not debit the research tool budget. Still stop a stalled
// loop on repeated identical rejected inputs, not on distinct chart ideas.
export function repeatedInvalidChartInput(messages) {
  const attempts = new Map();
  const shape = (value) =>
    JSON.stringify(value, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]])
          )
        : v
    );
  for (let i = 0; i < messages.length; i++) {
    const group = messages[i];
    if (group.role !== 'assistant' || !Array.isArray(group.calls)) continue;
    const bad = new Set();
    let saved = false;
    for (const [offset, call] of group.calls.entries()) {
      if (call.name !== 'render_financial_chart') continue;
      const reply = messages[i + offset + 1],
        r = reply?.result,
        v = r?.value;
      if (
        reply?.role !== 'tool' ||
        reply.callId !== call.id ||
        r?.callId !== call.id ||
        r.dispatched !== true ||
        r.status !== 'succeeded' ||
        v?.schemaVersion !== 'agent-financial-chart@1'
      )
        continue;
      if (v.status === 'saved') {
        saved = true;
        continue;
      }
      if (
        v.status === 'unavailable' &&
        ['CHART_UNIT_UNSUPPORTED', 'CHART_DATA_INVALID'].includes(v.reason)
      ) {
        bad.add(v.reason + ':' + shape(call.arguments));
      }
    }
    if (saved) attempts.clear();
    for (const key of bad) attempts.set(key, (attempts.get(key) ?? 0) + 1);
  }
  return [...attempts.values()].some((n) => n >= 3);
}

// Only a completed read made by this Run can satisfy the explicit final citation contract.
export function filingPdfEvidence(question, messages) {
  if (
    typeof question !== 'string' ||
    !/原文页引用|PDF.{0,24}(?:引用|页码)|(?:cite|citation).{0,30}(?:original|pdf)|(?:original|pdf).{0,30}(?:cite|citation)/iu.test(
      question.slice(0, 2000)
    )
  )
    return [];
  const pdfCalls = new Set(),
    refs = new Map();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.calls))
      for (const c of m.calls) if (c.name === 'public_web_linked_pdf_page') pdfCalls.add(c.id);
    if (m.role !== 'tool' || !pdfCalls.has(m.callId)) continue;
    const r = m.result,
      v = r?.value;
    if (
      r?.callId === m.callId &&
      r.dispatched === true &&
      r.status === 'succeeded' &&
      ((v?.kind === 'web-pdf-original-page' &&
        /^web-pdf-page:sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '')) ||
        (v?.kind === 'web-pdf-original-cell@1' &&
          /^web-pdf-cell:sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '')))
    )
      refs.set(v.sourceRef, v);
  }
  return [...refs.values()];
}

// A filing closeout is not a second research run. Only an explicit chart ask
// with a consumed, verifiable linked PDF and no prior chart attempt can claim it.
export function canOfferFilingChartComposition(question, messages) {
  if (!/绘制.*图|图表|可视化|\b(?:charts?|plot|graphs?)\b/iu.test(question.slice(0, 2000)))
    return false;
  const pdfCalls = new Set();
  let hasPdf = false;
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.calls))
      for (const c of m.calls) {
        if (c.name === 'render_financial_chart') return false;
        if (c.name === 'public_web_linked_pdf_page') pdfCalls.add(c.id);
      }
    if (m.role !== 'tool' || !pdfCalls.has(m.callId)) continue;
    const r = m.result,
      v = r?.value;
    if (
      r?.callId === m.callId &&
      r.dispatched === true &&
      r.status === 'succeeded' &&
      ['web-pdf-original-page', 'web-pdf-original-cell@1'].includes(v?.kind) &&
      /^web-pdf-(page|cell):sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '') &&
      typeof v.text === 'string' &&
      /[0-9]/.test(v.text)
    )
      hasPdf = true;
  }
  return hasPdf;
}
