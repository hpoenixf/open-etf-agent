const $ = id => document.getElementById(id);
const apiRoot = '/api/research-templates';
const state = { items: [], workspace: null, record: null, current: null, history: [], preview: null, editing: null, pending: null };
const id = () => 't' + crypto.randomUUID().replaceAll('-', '');
const messages = {
  TEMPLATE_DISABLED: '此模板已停用。请启用或复制后再提交。',
  TEMPLATE_CONFLICT: '模板已有新版本，请刷新后继续编辑。',
  TEMPLATE_PREVIEW_CHANGED: '预览与提交内容不一致，请重新预览。',
  TEMPLATE_PREVIEW_NOT_FOUND: '找不到这份预览，请重新预览。',
  TEMPLATE_DATE: '请填写有效的日期。', TEMPLATE_DATE_RANGE: '区间开始不能晚于结束。',
  TEMPLATE_PLACEHOLDER: '请检查 {{参数名}}：所有参数都要定义并在问题中使用。',
  TEMPLATE_PARAMETER: '参数名称需唯一，以小写字母开头，仅使用小写字母、数字和下划线。',
  TEMPLATE_TEXT: '请填写必填内容，并缩短过长的文本。', TEMPLATE_IMPORT_CHANGED: '导入文件不完整或已修改，请使用模板导出的 JSON。',
  TEMPLATE_LIMIT: '模板内容或版本数量超过本地上限。请缩短文本或复制成新模板。',
  GUI_LIVE_APPROVAL_REQUIRED: '提交前请确认本轮数据和费用。',
};
function notify(text, error = false) { $('status').textContent = text; $('status').dataset.error = String(error); }
async function api(path, input) {
  const response = await fetch(path, input === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  let body;
  try { body = await response.json(); } catch { throw new Error('服务响应不可读，请稍后重试。'); }
  if (!response.ok) throw new Error(messages[body.error] ?? '操作未完成：' + (body.error ?? response.status));
  return body;
}
async function action(button, task) {
  const wasDisabled = button.disabled; button.disabled = true;
  try { await task(); } catch (error) { notify(error.message, true); }
  finally { button.disabled = wasDisabled; }
}
function clearPreview() {
  state.preview = null; state.pending = null;
  $('preview-panel').hidden = true; $('run-result').hidden = true; $('submit-feedback').textContent = '';
  $('run-link').removeAttribute('href');
  $('submit-run').hidden = false;
}
function drawList() {
  const search = $('search').value.trim().toLocaleLowerCase();
  const items = state.items.filter(record => ($('show-disabled').checked || record.template.enabled)
    && (record.template.name + ' ' + record.template.description).toLocaleLowerCase().includes(search));
  $('template-list').replaceChildren(); $('empty-list').hidden = items.length > 0;
  for (const record of items) {
    const button = document.createElement('button'); button.className = 'template-card'; button.type = 'button';
    button.setAttribute('aria-current', String(state.record?.id === record.id));
    const title = document.createElement('strong'); title.textContent = record.template.name;
    const detail = document.createElement('span'); detail.textContent = (record.template.enabled ? '可使用' : '已停用') + ' · v' + record.revision;
    const description = document.createElement('span'); description.textContent = record.template.description;
    button.append(title, detail, description);
    button.addEventListener('click', () => action(button, () => select(record.id)));
    $('template-list').append(button);
  }
}
async function refresh(selectedId) {
  state.items = (await api(apiRoot)).items; drawList();
  if (selectedId) await select(selectedId);
}
function drawParameters() {
  const container = $('parameter-inputs'); container.replaceChildren();
  for (const parameter of state.record.template.parameters) {
    const label = document.createElement('label'); label.textContent = parameter.label;
    const input = document.createElement(parameter.type === 'multiline' ? 'textarea' : 'input');
    if (parameter.type === 'multiline') { input.rows = parameter.key === 'materials' ? 6 : 4; label.className = 'wide'; }
    else input.type = parameter.type === 'date' ? 'date' : 'text';
    input.name = parameter.key; input.id = 'value-' + parameter.key;
    input.required = parameter.required; input.value = parameter.default;
    input.maxLength = 6000; label.append(input); container.append(label);
  }
  $('preview-template').disabled = !state.current.template.enabled || !state.record.template.enabled;
}
async function select(templateId, revision) {
  const history = (await api(apiRoot + '/' + templateId + '/history')).items;
  state.history = history; state.current = history.at(-1);
  state.record = revision === undefined ? state.current : history.find(record => record.revision === revision);
  if (!state.record) throw new Error('所选版本不存在。');
  state.editing = null; clearPreview();
  $('empty-selection').hidden = true; $('editor-panel').hidden = true; $('use-panel').hidden = false;
  $('template-name').textContent = state.record.template.name;
  $('template-description').textContent = state.record.template.description;
  $('template-state').textContent = !state.current.template.enabled ? '已停用' : state.record.revision === state.current.revision ? '当前版本' : '历史版本';
  $('toggle-template').textContent = state.current.template.enabled ? '停用' : '启用';
  $('version').replaceChildren(...history.toReversed().map(record => {
    const option = document.createElement('option'); option.value = String(record.revision);
    option.textContent = 'v' + record.revision + (record.revision === state.current.revision ? ' · 最新' : '');
    option.selected = record.revision === state.record.revision; return option;
  }));
  drawParameters(); drawList();
}
function parameterRow(parameter = { key: '', label: '', type: 'text', required: true, default: '' }) {
  const row = document.createElement('div'); row.className = 'parameter-row';
  const grid = document.createElement('div'); grid.className = 'parameter-grid';
  for (const [name, title] of [['key', '参数名'], ['label', '显示名称'], ['type', '输入形式']]) {
    const label = document.createElement('label'); label.textContent = title;
    const input = document.createElement(name === 'type' ? 'select' : 'input'); input.dataset.field = name;
    if (name === 'type') for (const [value, text] of [['text', '单行'], ['multiline', '多行'], ['date', '日期']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; input.append(option);
    }
    else { input.required = true; input.maxLength = name === 'key' ? 32 : 80; if (name === 'key') input.pattern = '[a-z][a-z0-9_]{0,31}'; }
    input.value = parameter[name]; label.append(input); grid.append(label);
  }
  const label = document.createElement('label'); label.textContent = '默认值';
  const value = document.createElement('textarea'); value.rows = 2; value.dataset.field = 'default'; value.value = parameter.default; label.append(value);
  const footer = document.createElement('div'); footer.className = 'parameter-footer';
  const requiredLabel = document.createElement('label'); requiredLabel.className = 'check';
  const required = document.createElement('input'); required.type = 'checkbox'; required.checked = parameter.required; required.dataset.field = 'required';
  requiredLabel.append(required, '必填');
  const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'secondary'; remove.textContent = '移除参数';
  remove.addEventListener('click', () => row.remove()); footer.append(requiredLabel, remove);
  row.append(grid, label, footer); $('parameter-editor').append(row);
}
function edit(record) {
  clearPreview(); state.editing = record ?? null;
  $('empty-selection').hidden = true; $('use-panel').hidden = true; $('editor-panel').hidden = false;
  $('editor-heading').textContent = record ? '编辑模板 · 从 v' + record.revision + ' 保存新版本' : '新建模板';
  const template = record?.template ?? {
    name: '', description: '', request: '研究 {{symbols}}，请按 {{sections}} 组织回答，并说明来源与不足。', enabled: true,
    parameters: [
      { key: 'symbols', label: '标的', type: 'text', required: true, default: '' },
      { key: 'sections', label: '输出章节', type: 'multiline', required: true, default: '结论\n证据\n风险和未知项' },
    ],
  };
  $('edit-name').value = template.name; $('edit-description').value = template.description;
  $('edit-request').value = template.request; $('edit-enabled').checked = template.enabled;
  $('parameter-editor').replaceChildren(); template.parameters.forEach(parameterRow);
  $('edit-name').focus();
}
function values() {
  return Object.fromEntries(state.record.template.parameters.map(parameter => [parameter.key, $('value-' + parameter.key).value]));
}
function download(value, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function preview(event) {
  event.preventDefault();
  await action($('preview-template'), async () => {
    clearPreview();
    state.preview = await api(apiRoot + '/' + state.record.id + '/preview', { revision: state.record.revision, parameters: values() });
    $('preview-question').textContent = state.preview.question;
    $('preview-version').textContent = state.record.template.name + ' · v' + state.preview.revision;
    $('run-notice').textContent = state.workspace.mode === 'offline-demo'
      ? '当前为离线演练。确认后由现有研究流程保存报告，不调用外部模型。'
      : '确认后按当前工作台的资料、工具权限和费用配置提交一次普通研究。';
    $('preview-panel').hidden = false; $('preview-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    notify('预览已固定。检查问题与口径后再提交。');
  });
}
async function submit() {
  const button = $('submit-run');
  await action(button, async () => {
    if (!state.preview) throw new Error('请先预览展开后的请求。');
    const needsConsent = state.workspace.mode === 'live-research' && !state.workspace.liveNotice?.freeform;
    if (needsConsent && !$('approve-live').checked) throw new Error(messages.GUI_LIVE_APPROVAL_REQUIRED);
    if (!state.pending) state.pending = { conversationId: (await api('/api/conversations', {})).id, messageId: id() };
    const pending = state.pending;
    const input = { messageId: pending.messageId, question: state.preview.question, templatePreview: state.preview.sha256,
      ...(!state.workspace.liveNotice?.freeform ? { sourceId: $('source').value } : {}), ...(needsConsent ? { approveLive: true } : {}) };
    $('submit-feedback').textContent = '正在提交…';
    const result = await api('/api/conversations/' + pending.conversationId + '/messages', input);
    $('run-link').href = '/#' + pending.conversationId + '~' + pending.messageId;
    $('submit-feedback').textContent = '已提交'; $('run-result').hidden = false;
    $('run-status').textContent = '已创建研究 ' + result.runId + '。状态：' + result.status;
    notify('研究已提交，模板版本和展开后的问题不会随以后的编辑改变。');
    button.hidden = true;
    for (let count = 0; count < 40; count++) {
      const detail = await api('/api/conversations/' + pending.conversationId);
      const turn = detail.messages.find(message => message.id === pending.messageId);
      if (turn) $('run-status').textContent = '研究 ' + result.runId + ' · ' + ({ completed: '已完成', active: '进行中', failed: '失败', cancelled: '已取消', 'admission-pending': '等待执行' }[turn.status] ?? turn.status);
      if (turn && !['active', 'admission-pending'].includes(turn.status)) return;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  });
}

$('search').addEventListener('input', drawList);
$('show-disabled').addEventListener('change', drawList);
$('new-template').addEventListener('click', () => edit());
$('edit-template').addEventListener('click', () => edit(state.current));
$('version').addEventListener('change', () => action($('version'), () => select(state.record.id, Number($('version').value))));
$('add-parameter').addEventListener('click', () => {
  if ($('parameter-editor').children.length >= 16) return notify('最多 16 个参数。', true);
  parameterRow();
});
$('cancel-edit').addEventListener('click', () => {
  if (state.record) void action($('cancel-edit'), () => select(state.record.id));
  else { $('editor-panel').hidden = true; $('empty-selection').hidden = false; }
});
$('editor-form').addEventListener('submit', event => {
  event.preventDefault(); const button = event.submitter;
  void action(button, async () => {
    const template = { name: $('edit-name').value, description: $('edit-description').value,
      request: $('edit-request').value, enabled: $('edit-enabled').checked,
      parameters: [...$('parameter-editor').children].map(row => Object.fromEntries([...row.querySelectorAll('[data-field]')].map(input => [input.dataset.field, input.type === 'checkbox' ? input.checked : input.value]))) };
    const result = state.editing
      ? await api(apiRoot + '/' + state.editing.id, { expectedRevision: state.editing.revision, template })
      : await api(apiRoot, { id: id(), template });
    await refresh(result.id); notify('已保存模板 v' + result.revision + '。旧版本和旧研究继续保留。');
  });
});
$('parameters-form').addEventListener('submit', preview);
$('parameters-form').addEventListener('input', () => { clearPreview(); $('submit-run').hidden = false; });
$('submit-run').addEventListener('click', submit);
$('install-examples').addEventListener('click', () => action($('install-examples'), async () => {
  const result = await api(apiRoot + '/examples', {}); await refresh(result.items[0].id);
  notify('两份合成示例已准备好；已有同名模板保留原内容。');
}));
$('copy-template').addEventListener('click', () => action($('copy-template'), async () => {
  const result = await api(apiRoot + '/' + state.record.id + '/copy', { revision: state.record.revision, newId: id(), name: state.record.template.name + '（副本）' });
  await refresh(result.id); notify('已创建独立副本。');
}));
$('toggle-template').addEventListener('click', () => action($('toggle-template'), async () => {
  const result = await api(apiRoot + '/' + state.current.id + '/enabled', { expectedRevision: state.current.revision, enabled: !state.current.template.enabled });
  await refresh(result.id); notify(result.template.enabled ? '模板已启用。' : '模板已停用。旧研究不受影响。');
}));
$('export-template').addEventListener('click', () => action($('export-template'), async () => {
  const value = await api(apiRoot + '/' + state.record.id + '/export?revision=' + state.record.revision);
  download(value, 'research-template-' + state.record.id + '-v' + state.record.revision + '.json');
}));
$('import-file').addEventListener('change', event => {
  const file = event.target.files[0]; if (!file) return;
  void action(event.target, async () => {
    if (file.size > 32768) throw new Error('导入文件超过 32 KiB。');
    let document; try { document = JSON.parse(await file.text()); } catch { throw new Error('请选择有效的模板 JSON 文件。'); }
    const result = await api(apiRoot + '/import', { id: id(), document });
    await refresh(result.id); notify('已将导出版本导入为独立模板 v1。');
  }).finally(() => { event.target.value = ''; });
});

try {
  state.workspace = await api('/api/workspace');
  const sources = state.workspace.sources ?? [];
  $('source-field').hidden = Boolean(state.workspace.liveNotice?.freeform);
  $('source').replaceChildren(...sources.map(source => { const option = document.createElement('option'); option.value = source.id; option.textContent = source.title; return option; }));
  $('live-approval').hidden = state.workspace.mode !== 'live-research' || Boolean(state.workspace.liveNotice?.freeform);
  await refresh();
  if (state.items.length) await select(state.items.find(record => record.template.enabled)?.id ?? state.items[0].id);
} catch (error) { notify(error.message, true); }
