import type { ResearchHistory } from '../tools/research-intent.mts';

type ChartSeries = {
  label: unknown;
  values: unknown;
  mark?: unknown;
  axis?: unknown;
  unit?: unknown;
};
type ChartView = {
  schemaVersion?: string;
  kind?: string;
  unit?: unknown;
  asOf?: unknown;
  periodStart?: unknown;
  keys?: readonly unknown[];
  series?: readonly ChartSeries[];
  axes?: unknown;
  events?: readonly unknown[];
  integrity?: string;
};
type ObservedValue = {
  schemaVersion?: string;
  status?: string;
  reason?: string;
  view?: ChartView;
  kind?: string;
  sourceRef?: string;
  text?: string;
};
export {
  researchToolPolicy,
  omitsToolDebit,
  evidenceUsage,
  MILESTONES,
  evidenceMilestone,
  evidenceAdvisory,
  RESEARCH_CONTROL,
  DAILY_BRIEF_BUDGET,
  DAILY_SEARCH_RECOMMENDED,
  DAILY_SEARCH_MAX,
  DAILY_TOOL_MAX,
  isDailySearchTool,
  dailySearchCount,
  dailyBriefTurn,
  complexFiling,
  closeFilingAcquisition
} from '../research-budget-policy.mts';

// Match the maximum rendered views. Count only settled, distinct saved charts,
// not calls that returned an unavailable result or repeated the same figure.
export const FINANCIAL_CHART_VIEW_LIMIT = 8;
export function chartDisplayKey(view: ChartView | null | undefined) {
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
export function savedChartCount(messages: ResearchHistory) {
  const proposals = new Map<unknown, string>(),
    saved = new Set<string>();
  for (const frame of messages) {
    if (frame.role === 'assistant' && Array.isArray(frame.calls))
      for (const call of frame.calls) proposals.set(call.id, call.name);
    if (frame.role !== 'tool' || proposals.get(frame.callId) !== 'render_financial_chart') continue;
    const r = frame.result,
      v = r?.value as ObservedValue | null | undefined;
    if (
      r?.callId === frame.callId &&
      r?.dispatched === true &&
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
export function repeatedInvalidChartInput(messages: ResearchHistory) {
  const attempts = new Map<string, number>();
  const shape = (value: unknown) =>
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
    const bad = new Set<string>();
    let saved = false;
    for (const [offset, call] of group.calls.entries()) {
      if (call.name !== 'render_financial_chart') continue;
      const reply = messages[i + offset + 1],
        r = reply?.result,
        v = r?.value as ObservedValue | null | undefined;
      if (
        reply?.role !== 'tool' ||
        reply.callId !== call.id ||
        r?.callId !== call.id ||
        r?.dispatched !== true ||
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
        ['CHART_UNIT_UNSUPPORTED', 'CHART_DATA_INVALID'].includes(v.reason ?? '')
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
export function filingPdfEvidence(question: unknown, messages: ResearchHistory) {
  if (
    typeof question !== 'string' ||
    !/原文页引用|PDF.{0,24}(?:引用|页码)|(?:cite|citation).{0,30}(?:original|pdf)|(?:original|pdf).{0,30}(?:cite|citation)/iu.test(
      question.slice(0, 2000)
    )
  )
    return [];
  const pdfCalls = new Set<unknown>(),
    refs = new Map<string, ObservedValue & { sourceRef: string }>();
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.calls))
      for (const c of m.calls) if (c.name === 'public_web_linked_pdf_page') pdfCalls.add(c.id);
    if (m.role !== 'tool' || !pdfCalls.has(m.callId)) continue;
    const r = m.result,
      v = r?.value as ObservedValue | null | undefined;
    if (
      r?.callId === m.callId &&
      r?.dispatched === true &&
      r.status === 'succeeded' &&
      ((v?.kind === 'web-pdf-original-page' &&
        /^web-pdf-page:sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '')) ||
        (v?.kind === 'web-pdf-original-cell@1' &&
          /^web-pdf-cell:sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '')))
    )
      refs.set(v.sourceRef!, v as ObservedValue & { sourceRef: string });
  }
  return [...refs.values()];
}

// A filing closeout is not a second research run. Only an explicit chart ask
// with a consumed, verifiable linked PDF and no prior chart attempt can claim it.
export function canOfferFilingChartComposition(question: string, messages: ResearchHistory) {
  if (!/绘制.*图|图表|可视化|\b(?:charts?|plot|graphs?)\b/iu.test(question.slice(0, 2000)))
    return false;
  const pdfCalls = new Set<unknown>();
  let hasPdf = false;
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.calls))
      for (const c of m.calls) {
        if (c.name === 'render_financial_chart') return false;
        if (c.name === 'public_web_linked_pdf_page') pdfCalls.add(c.id);
      }
    if (m.role !== 'tool' || !pdfCalls.has(m.callId)) continue;
    const r = m.result,
      v = r?.value as ObservedValue | null | undefined;
    if (
      r?.callId === m.callId &&
      r?.dispatched === true &&
      r.status === 'succeeded' &&
      (v?.kind === 'web-pdf-original-page' || v?.kind === 'web-pdf-original-cell@1') &&
      /^web-pdf-(page|cell):sha256:[a-f0-9]{64}$/.test(v.sourceRef ?? '') &&
      typeof v.text === 'string' &&
      /[0-9]/.test(v.text)
    )
      hasPdf = true;
  }
  return hasPdf;
}
