import { z } from 'zod';

const id = z.string().trim().min(1);
const report = z
  .strictObject({
    version: id,
    status: z.literal('published'),
    instrument: id,
    share: id,
    indicator: id,
    basis: id,
    interval: id,
    unit: id,
    cutoff: z.iso.date(),
    published: z.iso.date(),
    value: z.number().nullable(),
    criterion: z.strictObject({ rule: id, outcome: id }).nullable(),
    text: id,
    evidence: z
      .strictObject({ source: id, disclosed: z.iso.date(), line: z.int().positive() })
      .nullable()
  })
  .refine(
    (r) =>
      r.cutoff <= r.published &&
      (!r.evidence ||
        (r.evidence.disclosed <= r.cutoff && r.evidence.line <= r.text.split('\n').length))
  );
type Report = z.infer<typeof report>;
type Selection = {
  previous: string | null;
  current: string;
  authorize: (version: string) => boolean;
  read: (version: string) => unknown;
};
export function compareReports({ previous, current, authorize, read }: Selection) {
  const denied = { status: 'unavailable' } as const;
  if (!authorize(current) || (previous !== null && !authorize(previous))) return denied;
  const get = (key: string) => {
    const r = report.parse(read(key));
    if (r.version !== key) throw Error('Version mismatch');
    return r;
  };
  let a: Report | null, b: Report;
  try {
    a = previous === null ? null : get(previous);
    b = get(current);
  } catch {
    return denied;
  }
  if (!a) return { status: 'first', current: b } as const;
  const sides = { previous: a, current: b };
  const mismatch = (
    ['instrument', 'share', 'indicator', 'basis', 'interval', 'unit'] as const
  ).filter((k) => a[k] !== b[k]);
  if (mismatch.length || a.cutoff >= b.cutoff || a.version === b.version)
    return { ...sides, status: 'incomparable', mismatch } as const;
  if (a.value === null || b.value === null || !a.evidence || !b.evidence)
    return { ...sides, status: 'missing' } as const;
  const changed = a.value !== b.value;
  const conclusion =
    !a.criterion || !b.criterion || a.criterion.rule !== b.criterion.rule
      ? 'review'
      : a.criterion.outcome === b.criterion.outcome
        ? 'unchanged'
        : 'changed';
  const sourceChanged =
    a.evidence.source !== b.evidence.source || a.evidence.disclosed !== b.evidence.disclosed;
  const delta = (b.value - a.value) * (a.unit === 'percent' ? 100 : 1);
  if (!Number.isFinite(delta)) throw Error('Unrepresentable difference');
  return {
    ...sides,
    status: 'compared',
    delta: Number(delta.toPrecision(12)),
    deltaUnit: a.unit === 'percent' ? 'bp' : a.unit,
    changed,
    conclusion,
    sourceChanged,
    sourceOnly: !changed && sourceChanged && conclusion === 'unchanged'
  } as const;
}

function html(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function side(r: Report, target: string) {
  const value =
    r.value === null
      ? '缺失'
      : r.unit === 'percent'
        ? r.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 12 }) +
          '%'
        : r.value + ' ' + html(r.unit);
  return (
    '<section><b>' +
    value +
    '</b><br>' +
    html(r.version) +
    ' · ' +
    r.cutoff +
    '<br>' +
    (r.evidence
      ? '<a href="#' + target + '">' + html(r.evidence.source) + ' · L' + r.evidence.line + '</a>'
      : '缺少出处') +
    '</section>'
  );
}
function original(r: Report, target: string) {
  return (
    '<article><h2>' +
    html(r.version) +
    '</h2>' +
    r.text
      .split('\n')
      .map((line, i) =>
        i + 1 === r.evidence?.line
          ? '<mark id="' + target + '">' + html(line) + '</mark>'
          : html(line)
      )
      .join('\n') +
    '</article>'
  );
}
export function renderComparison(result: ReturnType<typeof compareReports>) {
  if (result.status === 'unavailable') return '报告不可用';
  const a = 'previous' in result ? result.previous : null,
    b = result.current;
  const summary =
    result.status === 'compared'
      ? '差额 ' +
        result.delta +
        ' ' +
        html(result.deltaUnit) +
        ' · 数值' +
        (result.changed ? '变化' : '未变') +
        ' · 结论' +
        { changed: '变化', unchanged: '未变', review: '待核对' }[result.conclusion] +
        (result.sourceOnly ? ' · 仅来源更新' : '')
      : { first: '首次研究', missing: '资料不足，待核对', incomparable: '口径或日期不可比' }[
          result.status
        ];
  return (
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>两期报告核对</title><style>body{font:16px/1.7 system-ui;max-width:46rem;margin:auto;padding:4vw;color:#14383b}main{display:flex;gap:1em;flex-wrap:wrap}section{flex:1;background:#eef6f6;padding:1em}b{font-size:1.8rem}article{white-space:pre-wrap;border-top:1px solid #abc;margin-top:2em}body{overflow-wrap:anywhere}mark:target{outline:2px solid #c60}a{color:#1656a2}</style><h1>' +
    html(b.instrument + ' · ' + b.share + ' · ' + b.indicator) +
    '</h1><main>' +
    (a ? side(a, 'prior') : '') +
    side(b, 'current') +
    '</main><p>' +
    summary +
    '</p>' +
    (a ? original(a, 'prior') : '') +
    original(b, 'current') +
    '</html>'
  );
}
