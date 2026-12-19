const key = location.hash.slice(1);
history.replaceState(null, '', '/');
const get = (id) => document.getElementById(id);
const file = get('pdf'),
  account = get('account'),
  totals = get('totals'),
  notes = get('notes'),
  items = get('items'),
  accept = get('accept'),
  save = get('save'),
  footer = document.querySelector('footer');
const labels = {
  fundCode: '基金代码',
  name: '基金名称',
  shareClass: '份额类别',
  units: '持有份额',
  value: '市值（元）',
  currency: '币种',
  nav: '单位净值',
  navDate: '净值日期'
};
const errors = {
  PDF_ENCRYPTED: '不支持加密文件，需提供可读文字版。',
  SCAN: '未找到文字，扫描件暂不支持。',
  DATE: '持仓日期或开具日期缺失或不一致。',
  PAGE: '缺页或页码不连续。',
  COLUMNS: '表头、列或跨页行不完整，请检查原页。',
  LAYOUT: '未知版式，暂不支持。',
  STALE: '复核版本不一致，请重新核对。',
  LIMIT: '文件过大。',
  TOTAL: '请核对原文合计与币种。'
};
const amount = (n) =>
  n === null ? '未披露' : (n / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 }) + ' 元';
let url,
  revision,
  rows = [],
  busy = false;
function invalidate() {
  revision = null;
  save.disabled = true;
  accept.checked = false;
  accept.disabled = true;
  totals.textContent = '';
  notes.textContent = '修改后请重新核对。';
}
function clear() {
  invalidate();
  if (url) URL.revokeObjectURL(url);
  url = null;
  rows = [];
  items.replaceChildren();
  footer.hidden = true;
  notes.textContent = '';
}
async function request(path, data) {
  const pdf = path === '/pdf';
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': pdf ? 'application/pdf' : 'application/json'
    },
    body: pdf ? data : JSON.stringify(data)
  });
  const value = await res.json();
  if (!res.ok) throw Error(errors[value.error] ?? '无法核对。请检查本地会话、账户别名和文件格式。');
  return value;
}
async function run(fn) {
  if (busy) return;
  busy = true;
  document.querySelector('main').inert = true;
  try {
    await fn();
  } catch (e) {
    invalidate();
    notes.textContent = e.message;
  } finally {
    busy = false;
    document.querySelector('main').inert = false;
  }
}
function render(row) {
  const node = document.createElement('article'),
    link = document.createElement('a'),
    exclude = document.createElement('input'),
    label = document.createElement('label');
  exclude.type = 'checkbox';
  label.append(exclude, ' 排除此行');
  link.href = url + '#page=' + row.page;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = '原 PDF 第 ' + row.page + ' 页 · 第 ' + row.row + ' 行';
  const grid = document.createElement('div'),
    fields = { ...row.fields };
  for (const [name, title] of Object.entries(labels)) {
    const box = document.createElement('label'),
      input = document.createElement('input'),
      original = document.createElement('small');
    box.textContent = title;
    input.value = fields[name];
    input.placeholder = '未披露';
    input.autocomplete = 'off';
    input.oninput = () => {
      fields[name] = input.value;
      original.textContent =
        fields[name] === row.fields[name] ? '' : '原值 ' + (row.fields[name] || '未披露');
      invalidate();
    };
    box.append(input, original);
    grid.append(box);
  }
  exclude.onchange = invalidate;
  node.append(label, link, grid);
  items.append(node);
  return () => ({ fields, exclude: exclude.checked });
}
function edits() {
  return { account: account.value.trim(), rows: rows.map((f) => f()) };
}
async function review() {
  invalidate();
  const r = await request('/review', edits()),
    a = r.audit;
  totals.textContent =
    '持仓日 ' +
    a.asOf +
    '　开具日 ' +
    a.issuedOn +
    '　保留 ' +
    r.count +
    ' 只　排除 ' +
    a.excluded +
    ' 行　缺市值 ' +
    a.missing +
    ' 行\n已知市值 ' +
    amount(r.known) +
    '　原文合计 ' +
    amount(a.declared) +
    '　合计减已知 ' +
    amount(a.difference) +
    '\n' +
    (r.revision
      ? a.complete
        ? '金额已核平'
        : '部分覆盖，不能推算完整仓位'
      : '仍有待核项，不能入账');
  notes.textContent = [
    ...r.reasons,
    ...r.anomalies.map(
      (item) =>
        item.id +
        (item.code === 'VALUATION_RESIDUAL'
          ? ' 份额与净值折算后相差 ' + amount(item.detail.residualCents)
          : '')
    )
  ].join('\n');
  revision = r.revision;
  accept.disabled = !revision;
  totals.scrollIntoView({ block: 'nearest' });
}
file.onchange = () =>
  run(async () => {
    clear();
    const selected = file.files[0];
    await request('/cancel', {});
    if (!selected) return;
    if (selected.size > 1048576) throw Error(errors.LIMIT);
    const parsed = await request('/pdf', selected);
    url = URL.createObjectURL(selected);
    rows = parsed.rows.map(render);
    footer.hidden = false;
    if (account.value.trim()) await review();
    else notes.textContent = '请填写本地账户别名后核对。';
  });
account.oninput = invalidate;
accept.onchange = () => {
  save.disabled = !revision || !accept.checked;
};
get('review').onclick = () => run(review);
get('cancel').onclick = () =>
  run(async () => {
    clear();
    account.value = file.value = '';
    await request('/cancel', {});
    notes.textContent = '本次预览已清空。';
  });
save.onclick = () =>
  run(async () => {
    if (!accept.checked || !revision) return;
    save.disabled = true;
    let result;
    try {
      result = await request('/confirm', { revision, acknowledge: true, edits: edits() });
    } catch {
      throw Error('确认结果未核实，请先查账本历史，勿直接重试。');
    }
    clear();
    account.value = file.value = '';
    notes.textContent =
      (result.duplicate ? '相同内容已在账本，未重复计入。' : '已确认入账。') +
      result.versionId +
      (result.retained ? '' : '。本次原页索引未保存，请保留原件。');
  });
window.addEventListener('pagehide', clear);
