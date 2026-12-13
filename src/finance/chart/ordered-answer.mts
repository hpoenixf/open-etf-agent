type ViewIdentity = { integrity?: string; series?: readonly { receiptId?: string }[] };
type Part = { text?: unknown; chartIds?: unknown };
type AnswerPart = { markdown?: unknown; chartRefs?: unknown };
type OrderedItem<View> = { type: 'markdown'; text: string } | { type: 'chart'; view: View };
const list = (value: unknown): value is unknown[] => Array.isArray(value);
const textPart = (value: unknown): value is { text: string; chartIds?: unknown } =>
  value !== null && typeof value === 'object' && 'text' in value && typeof value.text === 'string';

// Structure stays outside Markdown. The host passes only committed answer
// parts and the exact verified chart views of the same Run.
export function projectOrderedAnswerCharts<View extends ViewIdentity>(
  parts: readonly Part[],
  views: readonly View[]
) {
  const unique = new Map<string, View>(),
    ambiguous = new Set<string>(),
    used = new Set<string>();
  for (const view of views) {
    const id = view?.integrity;
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) continue;
    if (unique.has(id)) ambiguous.add(id);
    else unique.set(id, view);
  }
  const items: OrderedItem<View>[] = [];
  for (const part of parts) {
    if (typeof part?.text !== 'string') continue;
    if (part.text.trim()) items.push({ type: 'markdown', text: part.text });
    if (!list(part.chartIds) || part.chartIds.length > 16) continue;
    for (const id of part.chartIds) {
      if (typeof id !== 'string' || ambiguous.has(id) || used.has(id)) continue;
      const view = unique.get(id);
      if (!view) continue;
      used.add(id);
      items.push({ type: 'chart', view });
    }
  }
  const unplaced = views.filter((v) => v?.integrity === undefined || !used.has(v.integrity));
  return { items, unplaced };
}

// Accept ordered parts only if they account for the whole saved answer.
// A partial or stale manifest must never replace authoritative Markdown.
export function composeOrderedAnswer<View extends ViewIdentity, Markdown, Slot>(
  {
    parts,
    views,
    savedText
  }: { parts: readonly Part[]; views: readonly View[]; savedText: string },
  { markdown, chartSlot }: { markdown: (text: string) => Markdown; chartSlot: () => Slot }
) {
  if (
    !list(parts) ||
    !list(views) ||
    typeof savedText !== 'string' ||
    !parts.length ||
    parts.length > 64
  )
    return null;
  const valid = parts.filter(textPart);
  if (valid.length !== parts.length) return null;
  const normalize = (value: string) => value.replace(/\r\n?/g, '\n').trim();
  if (
    normalize(
      valid
        .map((part) => part.text)
        .filter((text) => text.trim())
        .join('\n\n')
    ) !== normalize(savedText)
  )
    return null;
  const { items, unplaced } = projectOrderedAnswerCharts<View>(valid, views);
  if (!items.some((item) => item.type === 'chart')) return null;
  const jobs: { chart: View; slot: Slot }[] = [];
  const blocks = items.map((item) => {
    if (item.type === 'markdown') return markdown(item.text);
    const slot = chartSlot();
    jobs.push({ chart: item.view, slot });
    return slot;
  });
  // The same blocks are mounted in the page and handed to PNG export.
  return { blocks, jobs, unplaced };
}

const evidence = /^chart-evidence:sha256:[a-f0-9]{64}$/;

// Model references IDs it received during this run. Resolve them only against
// verified saved views, not values or positions suggested by the model.
export function resolveOrderedChartParts(
  answerParts: readonly AnswerPart[],
  views: readonly ViewIdentity[]
) {
  const byReceipt = new Map<string, Set<string>>();
  const seenIntegrity = new Set<string>(),
    duplicateIntegrity = new Set<string>();
  for (const view of views) {
    const id = view?.integrity;
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) continue;
    if (seenIntegrity.has(id)) duplicateIntegrity.add(id);
    seenIntegrity.add(id);
    for (const series of view.series ?? []) {
      const key = series?.receiptId;
      if (typeof key !== 'string' || !evidence.test(key)) continue;
      const owners = byReceipt.get(key) ?? new Set<string>();
      owners.add(id);
      byReceipt.set(key, owners);
    }
  }
  const used = new Set<string>();
  return answerParts.map((part) => {
    const { markdown, chartRefs } = part ?? {};
    const text = typeof markdown === 'string' ? markdown : '';
    const chartIds: string[] = [];
    if (list(chartRefs) && chartRefs.length <= 16)
      for (const ref of chartRefs) {
        if (typeof ref !== 'string') continue;
        const choices = byReceipt.get(ref);
        if (choices?.size !== 1) continue;
        const [id] = choices;
        if (duplicateIntegrity.has(id) || used.has(id)) continue;
        used.add(id);
        chartIds.push(id);
      }
    return { text, chartIds };
  });
}
