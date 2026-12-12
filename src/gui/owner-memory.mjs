// Generated from owner-memory.mts. Change the TypeScript and run node scripts/browser-assets.mjs --write.
function isRecord(value) {
    return value !== null && typeof value === 'object';
}
function errorStatus(value) {
    return isRecord(value) ? value.status : undefined;
}
const PATH = '/api/owner/memories';
const LIMIT = 8 * 1024;
const markup = `
<button type="button" data-memory="back" class="secondary workspace-page-back">返回工作台</button>
<header class="memory-page-header workspace-page-header">
  <div><h1 id="owner-memory-heading" tabindex="-1">记忆管理</h1>
    <p class="muted">查看和编辑已保存的记忆。停用后不参与检索，但仍可在这里查看和修改。</p></div>
</header>
<div class="memory-page-actions">
  <button type="button" data-memory="add">新增记忆</button>
  <button type="button" data-memory="refresh" class="secondary">刷新列表</button>
</div>
<p data-memory="status" role="status" class="muted"></p>
<section data-memory="editor" aria-labelledby="memory-editor-title" hidden>
  <h2 id="memory-editor-title" data-memory="editor-title"></h2>
  <form data-memory="form">
    <label for="owner-memory-body">记忆内容</label>
    <textarea id="owner-memory-body" data-memory="body" rows="6" required maxlength="8192"></textarea>
    <label><input type="checkbox" data-memory="enabled"> 参与记忆检索</label>
    <div class="memory-page-actions">
      <button type="submit" data-memory="save">保存</button>
      <button type="button" data-memory="cancel" class="secondary">取消编辑</button>
    </div>
  </form>
  <section data-memory="conflict" aria-label="版本冲突" hidden>
    <p>这条记忆有更新或已被删除。你的草稿还在上方。</p>
    <button type="button" data-memory="load-current" class="secondary">读取最新版本</button>
    <div data-memory="compare" hidden>
      <p data-memory="current-status"></p>
      <pre data-memory="current-body"></pre>
      <button type="button" data-memory="keep" class="secondary">保留草稿，基于最新版本继续</button>
      <button type="button" data-memory="use-current" class="secondary">采用最新版本</button>
    </div>
  </section>
</section>
<ul data-memory="list" class="memory-page-list" aria-label="记忆条目"></ul>`;
export async function requestOwnerMemory(method, path, payload) {
    const response = await fetch(path, {
        method,
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
        credentials: 'same-origin',
        ...(payload === undefined
            ? {}
            : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    });
    if (!response.ok)
        throw Object.assign(Error('MEMORY_REQUEST_FAILED'), { status: response.status });
    if (response.status === 204)
        return null;
    return response.json();
}
export function mountOwnerMemory({ root, navigate, request = requestOwnerMemory }) {
    root.innerHTML = markup;
    const node = (key) => {
        const element = root.querySelector('[data-memory="' + key + '"]');
        if (!element)
            throw Error('MISSING_MEMORY_CONTROL: ' + key);
        return element;
    };
    const form = node('form'), body = node('body'), enabled = node('enabled');
    let scope, epoch = 0, rows = [], editor = null, current = null, conflict = false, busy = false, visible = false, ready = false;
    const label = (value) => (value ? '已启用' : '已停用');
    const status = (text) => {
        node('status').textContent = text;
    };
    const address = (id) => PATH + '/' + encodeURIComponent(id);
    function valid(row, id) {
        return (isRecord(row) &&
            typeof row.id === 'string' &&
            (id === undefined || row.id === id) &&
            typeof row.body === 'string' &&
            typeof row.enabled === 'boolean' &&
            (Number.isSafeInteger(row.version) || typeof row.version === 'string'));
    }
    function unavailable() {
        status('暂时无法访问记忆管理，请返回并重新登录。');
        rows = [];
        editor = null;
        current = null;
        conflict = false;
        ready = false;
        scope = null;
        busy = false;
        epoch++;
        body.value = '';
        enabled.checked = false;
        node('current-body').textContent = '';
        render();
    }
    function failure(error, text) {
        if (errorStatus(error) === 401 || errorStatus(error) === 403) {
            unavailable();
            return;
        }
        status(text);
    }
    async function perform(work) {
        if (!scope || busy)
            return;
        const revision = epoch;
        const active = () => revision === epoch;
        busy = true;
        render(false);
        try {
            await work(active);
        }
        finally {
            if (active()) {
                busy = false;
                render();
            }
        }
    }
    function render(redraw = true) {
        root.setAttribute('aria-busy', String(busy));
        node('refresh').disabled = busy || !scope;
        node('add').disabled = busy || !ready || Boolean(editor);
        node('editor').hidden = !editor;
        node('editor-title').textContent = editor?.id ? '编辑记忆' : '新增记忆';
        body.readOnly = busy;
        enabled.disabled = busy;
        node('cancel').disabled = busy;
        node('save').disabled = busy || conflict;
        node('conflict').hidden = !conflict;
        node('load-current').disabled = busy;
        node('keep').disabled = busy;
        node('use-current').disabled = busy;
        node('compare').hidden = !current;
        node('current-body').textContent = current?.body ?? '';
        node('current-status').textContent = current ? '最新版本 · ' + label(current.enabled) : '';
        const list = node('list');
        if (!redraw) {
            for (const button of list.querySelectorAll('button'))
                button.disabled = busy || Boolean(editor);
            return;
        }
        const make = (tag, text, cls) => {
            const result = document.createElement(tag);
            result.textContent = text;
            if (cls)
                result.className = cls;
            return result;
        };
        list.replaceChildren(...rows.map((row) => {
            const item = make('li', ''), actions = make('div', '', 'memory-page-actions');
            const edit = make('button', '编辑', 'secondary'), remove = make('button', '删除', 'secondary');
            for (const button of [edit, remove]) {
                button.type = 'button';
                button.disabled = busy || Boolean(editor);
            }
            edit.addEventListener('click', () => void editEntry(row.id));
            remove.addEventListener('click', () => void deleteEntry(row));
            actions.append(edit, remove);
            item.append(make('p', label(row.enabled), 'memory-badge'), make('p', row.body, 'memory-copy'), actions);
            return item;
        }));
    }
    function update(row) {
        const index = rows.findIndex((entry) => entry.id === row.id);
        if (index < 0)
            rows = [row, ...rows];
        else
            rows = rows.map((entry) => (entry.id === row.id ? row : entry));
    }
    function setEditor(row, focus = true) {
        editor = row ?? { id: null, enabled: true, body: '' };
        current = null;
        conflict = false;
        body.value = editor.body;
        enabled.checked = editor.enabled;
        render(false);
        if (focus)
            body.focus();
    }
    function clearEditor() {
        editor = null;
        current = null;
        conflict = false;
        body.value = '';
        enabled.checked = false;
        render();
    }
    function refresh() {
        return perform(async (active) => {
            status('正在读取记忆…');
            try {
                const data = await request('GET', PATH);
                if (!active())
                    return;
                if (!isRecord(data) ||
                    !Array.isArray(data.memories) ||
                    !data.memories.every((row) => valid(row)))
                    throw Error('INVALID_MEMORY_LIST');
                rows = data.memories;
                ready = true;
                status(rows.length ? `共 ${rows.length} 条记忆。` : '还没有保存的记忆。');
            }
            catch (error) {
                if (active())
                    failure(error, '暂时读不到记忆列表，请重试。');
            }
        });
    }
    function editEntry(id) {
        return perform(async (active) => {
            try {
                const row = await request('GET', address(id));
                if (!active())
                    return;
                if (!valid(row, id))
                    throw Error('INVALID_MEMORY');
                update(row);
                setEditor(row);
                status('');
            }
            catch (error) {
                if (active())
                    failure(error, '未能打开该条记忆，请刷新列表。');
            }
        });
    }
    function deleteEntry(row) {
        if (!scope || busy || editor || !window.confirm('确定删除这条记忆？删除后将不再参与检索。'))
            return;
        return perform(async (active) => {
            try {
                await request('DELETE', address(row.id), { version: row.version });
                if (!active())
                    return;
                rows = rows.filter((entry) => entry.id !== row.id);
                status('已删除记忆。' + (rows.length ? '' : '还没有保存的记忆。'));
            }
            catch (error) {
                if (active())
                    failure(error, errorStatus(error) === 409
                        ? '这条记忆已变化或已删除。请先刷新列表，再决定是否删除。'
                        : '未确认删除，请先刷新列表核对。');
            }
        });
    }
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!editor || conflict || busy || !scope)
            return;
        const text = body.value.trim(), activeFlag = enabled.checked;
        if (!text || new TextEncoder().encode(text).length > LIMIT) {
            status(text ? '记忆正文不能超过 8 KiB。' : '请输入记忆内容。');
            return;
        }
        const { id, version } = editor;
        if (id && text === editor.body && activeFlag === editor.enabled) {
            status('没有需要保存的更改。');
            return;
        }
        void perform(async (active) => {
            try {
                const row = await request(id ? 'PATCH' : 'POST', id ? address(id) : PATH, {
                    ...(id ? { version } : {}),
                    body: text,
                    enabled: activeFlag
                });
                if (!active())
                    return;
                if (!valid(row, id || undefined))
                    throw Error('INVALID_MEMORY');
                update(row);
                clearEditor();
                status(id ? '已更新记忆。' : '已新增记忆。');
                node('add').focus();
            }
            catch (error) {
                if (!active())
                    return;
                if (id && errorStatus(error) === 409) {
                    conflict = true;
                    current = null;
                    status('未保存：版本已变化。');
                }
                else
                    failure(error, '未确认保存。草稿已保留，请先刷新列表核对。');
            }
        });
    });
    node('load-current').addEventListener('click', () => {
        if (!conflict || !editor?.id)
            return;
        const id = editor.id;
        void perform(async (active) => {
            try {
                const row = await request('GET', address(id));
                if (!active())
                    return;
                if (!valid(row, id))
                    throw Error('INVALID_MEMORY');
                current = row;
                update(row);
                status('可以保留草稿并继续编辑，或采用最新版本。');
            }
            catch (error) {
                if (!active())
                    return;
                if (errorStatus(error) === 404)
                    rows = rows.filter((entry) => entry.id !== id);
                failure(error, errorStatus(error) === 404
                    ? '原记忆已删除。可复制当前草稿，再新增一条。'
                    : '暂时读不到最新版本。');
            }
        });
    });
    node('keep').addEventListener('click', () => {
        if (!current || busy)
            return;
        editor = current;
        current = null;
        conflict = false;
        render();
        status('保留了当前草稿。确认后再保存。');
        body.focus();
    });
    node('use-current').addEventListener('click', () => {
        if (!current || busy)
            return;
        setEditor(current);
        status('草稿已替换为最新版本。');
    });
    node('cancel').addEventListener('click', () => {
        if (!busy) {
            clearEditor();
            status('已取消编辑。');
            node('add').focus();
        }
    });
    node('add').addEventListener('click', () => {
        if (ready && !busy && !editor) {
            setEditor(null);
            status('');
        }
    });
    node('refresh').addEventListener('click', () => void refresh());
    node('back').addEventListener('click', () => {
        hide();
        document.getElementById('history-toggle')?.focus();
    });
    function hide() {
        if (!visible)
            return;
        visible = false;
        root.hidden = true;
        navigate(false);
    }
    return {
        setScope(next) {
            if (next === scope)
                return;
            scope = next;
            epoch++;
            rows = [];
            busy = false;
            ready = false;
            clearEditor();
            status('');
            if (!scope && visible)
                hide();
        },
        show() {
            if (!scope)
                return false;
            visible = true;
            root.hidden = false;
            navigate(true);
            root.querySelector('h1')?.focus();
            if (!editor)
                void refresh();
            return true;
        },
        hide
    };
}
