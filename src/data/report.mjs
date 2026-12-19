import { scaled } from './decimal.mjs';
const esc = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
// Deliberately small Markdown subset. No model-provided HTML, links, styles or images.
function answerMarkup(answer) {
  const inline = (value) => esc(value).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  const cells = (line) =>
    line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((s) => s.trim());
  return answer
    .split(/\r?\n\s*\r?\n/)
    .map((block) => {
      const lines = block.trim().split(/\r?\n/);
      if (
        lines.length >= 3 &&
        lines.every((line) => /^\|.*\|$/.test(line.trim())) &&
        cells(lines[1]).every((s) => /^:?-{3,}:?$/.test(s))
      ) {
        const tr = (line, tag) =>
          '<tr>' +
          cells(line)
            .map((value) => '<' + tag + '>' + inline(value) + '</' + tag + '>')
            .join('') +
          '</tr>';
        return (
          '<div><table><thead>' +
          tr(lines[0], 'th') +
          '</thead><tbody>' +
          lines
            .slice(2)
            .map((line) => tr(line, 'td'))
            .join('') +
          '</tbody></table></div>'
        );
      }
      return '<p>' + inline(block) + '</p>';
    })
    .join('');
}
function section(series) {
  const { rows } = series;
  const available = rows
    .filter((r) => r.status === 'available')
    .map((r) => r.value)
    .sort((a, b) => Number(scaled(a) - scaled(b)));
  const min = available[0],
    max = available.at(-1);
  const points = rows.map((r, i) =>
    r.status === 'available'
      ? {
          x: 50 + 620 * (rows.length === 1 ? 0.5 : i / (rows.length - 1)),
          y:
            scaled(max) === scaled(min)
              ? 100
              : 175 -
                (150 * Number(scaled(r.value) - scaled(min))) / Number(scaled(max) - scaled(min))
        }
      : null
  );
  const plot = available.length
    ? `<svg viewBox="0 0 720 220" role="img" aria-label="${esc(series.title)}">
 <path d="M50 25H670 M50 100H670 M50 175H670" stroke="#c9d8dc"/>
 ${points
   .map((p, i) => {
     if (!p) return '';
     const prev = points[i - 1];
     return (
       (prev
         ? `<line x1="${prev.x}" y1="${prev.y}" x2="${p.x}" y2="${p.y}" stroke="#08776b" stroke-width="3"/>`
         : '') +
       `<circle cx="${p.x}" cy="${p.y}" r="4" fill="#08776b"><title>${rows[i].on} · ${rows[i].value}</title></circle>`
     );
   })
   .join('')}
 <text x="50" y="18">${max}</text>${min === max ? '' : '<text x="50" y="167">' + min + '</text>'}
 <text x="50" y="207">${series.from}</text><text x="670" y="207" text-anchor="end">${series.on}</text></svg>`
    : '';
  return `<section><h2>${esc(series.title)} · ${esc(series.subject)}</h2>
 <p>${[series.connection, series.unit, series.currency, series.basis].filter(Boolean).map(esc).join(' · ')}</p>
 ${plot}<div><table><thead><tr><th>日期</th><th>数值</th><th>披露日</th><th>来源与身份</th></tr></thead>
 <tbody>${rows.map((r) => `<tr><td>${r.on}</td><td>${esc(r.value ?? r.status)}</td><td>${r.disclosedOn ?? '—'}</td><td>${r.source ? [r.source.provider, r.source.reference, r.source.identityEvidence].map(esc).join(' · ') : '—'}</td></tr>`).join('')}</tbody></table></div>
 <small>${esc(series.metric)} · v${esc(series.revision)}<br>${esc(series.receipt)} · ${series.knownBy ?? '无披露截止日'}</small></section>`;
}
export function renderDataReport(result, evidence) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>Fundlix · 数据研究</title><style>body{margin:32px auto;max-width:840px;padding:0 18px;color:#163a43;background:#f5f8f8;font:16px/1.6 system-ui}h1{font-size:18px;color:#08776b}h2{font-size:22px;margin:0}p{white-space:pre-wrap;overflow-wrap:anywhere}section{background:white;padding:22px;border:1px solid #d8e5e5;border-radius:12px;margin:24px 0;overflow-wrap:anywhere}div{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left;font-size:14px}td,th{padding:9px;border-bottom:1px solid #d8e5e5;white-space:nowrap}small{display:block;margin-top:18px;color:#476570}svg{width:100%;font-size:18px}@media(max-width:540px){section{padding:14px}svg{font-size:24px}td,th{padding:6px;font-size:13px}h2{font-size:19px}}</style><h1>Fundlix · 数据研究</h1>${answerMarkup(result.answer)}${evidence.map(section).join('')}</html>`;
}
