import type { compareEtfSnapshots } from './etf-compare.mts';

type Comparison = ReturnType<typeof compareEtfSnapshots>;
type Metric = Comparison['fees' | 'holdings' | 'sectors' | 'returns'];
type Displayable = Extract<Metric, { status: 'ok' }>;

const escape = (value: unknown) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const display = (x: Displayable) => {
  if (x.unit === 'decimal-return') {
    const percent = (n: number) => {
      const p = 100 * n;
      return Number.isFinite(p)
        ? p.toLocaleString('en-US', { maximumFractionDigits: 4 }) + '%'
        : n.toExponential() + ' (decimal)';
    };
    return `${percent(x.left)} vs ${percent(x.right)}; difference ${percent(x.difference).replace('%', ' pp')}`;
  }
  return `${x.value} ${x.unit}`;
};

function returnsFigure(data: Comparison['returns']) {
  if (data.status !== 'ok') return '';
  const values = [data.left, data.right],
    lo = Math.min(0, ...values),
    hi = Math.max(0, ...values);
  const max = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
  const x = (n: number) =>
    hi === lo ? 300 : 120 + 360 * ((n / max - lo / max) / (hi / max - lo / max));
  const origin = x(0);
  const bars = values
    .map((v, i) => {
      const end = x(v),
        y = 35 + i * 42;
      return `<text x="12" y="${y + 17}">${i ? 'Right' : 'Left'}</text><rect x="${Math.min(origin, end)}" y="${y}" width="${Math.abs(end - origin)}" height="22" fill="${i ? '#926026' : '#236a89'}"/>`;
    })
    .join('');
  return `<figure><svg role="img" aria-labelledby="returns-title returns-desc" viewBox="0 0 510 130"><title id="returns-title">Comparable returns</title><desc id="returns-desc">${escape(display(data))}</desc><path d="M${origin} 12v103" stroke="#555"/>${bars}<text x="${origin}" y="127" text-anchor="middle">0</text></svg><figcaption>${escape(display(data))}</figcaption></figure>`;
}

// Input must be the in-process output of compareEtfSnapshots, not a user-supplied report.
export function renderEtfComparisonReport(
  result: Comparison,
  sourceDigests: readonly [string, string]
) {
  if (
    result?.schemaVersion !== 'etf-comparison@1' ||
    sourceDigests?.length !== 2 ||
    !sourceDigests.every((x) => /^[a-f0-9]{64}$/.test(x))
  ) {
    throw new Error('INVALID_REPORT_EVIDENCE');
  }
  const metrics: readonly (readonly [string, Metric])[] = [
    ['Annual fee difference', result.fees],
    ['Holdings overlap', result.holdings],
    ['Sector overlap', result.sectors],
    ['Window return', result.returns]
  ];
  const rows = metrics
    .map(
      ([name, value]) =>
        `<tr><th scope="row">${name}</th><td>${escape(value.status === 'ok' ? display(value) : value.status === 'missing' ? 'Missing: ' + value.missing.join(', ') : 'Incomparable: ' + value.reason)}</td><td>${escape(value.status === 'ok' ? value.basis : '')}</td></tr>`
    )
    .join('');
  const inputs = result.snapshots
    .map(
      (x, i) =>
        `<li>${i ? 'Right' : 'Left'}: ${escape(x.fundId)} / ${escape(x.shareClassId)}, ${escape(x.currency)}, as of <time>${escape(x.asOf)}</time><br>Input SHA-256: <code>${sourceDigests[i]}</code></li>`
    )
    .join('');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>ETF snapshot comparison</title><style>body{font:16px/1.55 system-ui,sans-serif;margin:2rem auto;padding:0 1rem;max-width:54rem;color:#182434}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccd3de;text-align:left;padding:.55rem}figure{margin:1.25rem 0}svg{width:100%;max-width:510px}pre{white-space:pre-wrap;overflow-wrap:anywhere}code{overflow-wrap:anywhere}</style>
<main><h1>ETF snapshot comparison</h1><p>Return window: ${escape(result.window.start)} to ${escape(result.window.end)}. These calculations use the supplied snapshots; they do not establish live prices.</p>
<section><h2>Results</h2><table><thead><tr><th scope="col">Metric</th><th scope="col">Result</th><th scope="col">Basis</th></tr></thead><tbody>${rows}</tbody></table>${returnsFigure(result.returns)}</section>
<section><h2>Sources and calculation inputs</h2><ol>${inputs}</ol><details><summary>Formulas and input values</summary>${metrics
    .filter((row): row is readonly [string, Displayable] => row[1].status === 'ok')
    .map(
      ([name, x]) =>
        `<h3>${name}</h3><p>${escape(x.formula)}</p><pre>${escape(JSON.stringify(x.inputs, null, 2))}</pre>`
    )
    .join('')}</details></section></main></html>\n`;
}
