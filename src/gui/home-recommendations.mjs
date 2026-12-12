// All suggestions are precomputed. No read or page change invokes a model.
const PER_PAGE = 3;
export function createHomeFeed({ read, consume, onChange = () => {} }) {
  let scope,
    revision = 0,
    requested = 0,
    selected = null,
    batches = [],
    page = 0,
    status = 'idle';
  const cache = new Map(),
    completed = new Set();
  const key = (batchId, id) => JSON.stringify([batchId, id]);
  const items = () =>
    (cache.get(selected) ?? []).filter((x) => !completed.has(key(selected, x.id)));
  const snapshot = () => {
    const all = items(),
      pages = Math.ceil(all.length / PER_PAGE);
    const index = Math.min(page, Math.max(0, pages - 1));
    return {
      batches,
      selected,
      status,
      page: index,
      pages,
      count: all.length,
      cards: all.slice(index * PER_PAGE, (index + 1) * PER_PAGE)
    };
  };
  function setScope(next) {
    if (scope === next) return;
    scope = next;
    revision++;
    requested++;
    selected = null;
    batches = [];
    page = 0;
    status = 'idle';
    cache.clear();
    completed.clear();
    onChange();
  }
  async function show(batchId = null) {
    if (!scope) return;
    const ticket = ++requested;
    if (batchId && cache.has(batchId)) {
      selected = batchId;
      page = 0;
      status = 'ready';
      onChange();
      return;
    }
    if (batchId && !batches.some((b) => b.batchId === batchId)) return;
    status = 'loading';
    onChange();
    try {
      const result = await read(batchId);
      if (ticket !== requested) return;
      if (
        !result ||
        !Array.isArray(result.batches) ||
        !Array.isArray(result.items) ||
        result.items.length > 15 ||
        (batchId && result.batchId !== batchId)
      )
        throw Error('INVALID_BATCH');
      const metadata = result.batches.slice(0, 2);
      if (result.batchId !== null && !metadata.some((x) => x.batchId === result.batchId))
        throw Error('INVALID_BATCH');
      batches = metadata;
      selected = result.batchId;
      page = 0;
      for (const id of cache.keys()) if (!batches.some((x) => x.batchId === id)) cache.delete(id);
      if (selected)
        cache.set(
          selected,
          result.items.filter(
            (x) =>
              x &&
              x.id &&
              typeof x.prompt === 'string' &&
              x.prompt.trim() &&
              x.prompt.length <= 3000 &&
              ['chat', 'schedule'].includes(x.action)
          )
        );
      status = 'ready';
    } catch {
      if (ticket !== requested) return;
      status = 'error';
    }
    onChange();
  }
  function nextPage() {
    const view = snapshot();
    if (view.pages > 1) {
      page = (view.page + 1) % view.pages;
      onChange();
    }
  }
  function source(id) {
    if (!scope || status !== 'ready' || !snapshot().cards.some((x) => x.id === id)) return null;
    return { batchId: selected, id, revision };
  }
  async function acknowledged(ref, receipt) {
    if (!ref || ref.revision !== revision || !scope || !receipt) return false;
    const id = key(ref.batchId, ref.id);
    if (completed.has(id)) return true;
    // A confirmed action must never be sent a second time just because
    // the separate consume receipt was lost.
    completed.add(id);
    onChange();
    try {
      const result = await consume({ batchId: ref.batchId, id: ref.id, receipt });
      if (result?.consumed !== true) throw Error('HOME_RECEIPT_UNCONFIRMED');
      return true;
    } catch (error) {
      // A known refusal preserves the card. An ambiguous response must not
      // reoffer an action that this tab already saw accepted.
      if (error?.message === 'HOME_ACTION_UNCONFIRMED') {
        completed.delete(id);
        onChange();
      }
      return false;
    }
  }
  return { setScope, show, snapshot, nextPage, source, acknowledged };
}

export function mountHomeRecommendations({ api, byId, chat, schedule }) {
  let visible = false,
    scope = null,
    blocked = false,
    scheduleAvailable = false;
  const box = byId('home-recommendations'),
    list = byId('home-feed-cards');
  const cycle = byId('home-feed-cycle'),
    next = byId('home-feed-next'),
    retry = byId('home-feed-retry');
  const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const model = createHomeFeed({
    read: (id) =>
      api('/api/home-recommendations' + (id ? '?batchId=' + encodeURIComponent(id) : '')),
    consume: (ref) => api('/api/home-recommendations/consume', ref),
    onChange: paint
  });
  function paint() {
    box.hidden = !visible;
    if (!visible) {
      list.replaceChildren();
      return;
    }
    const { batches, selected, status, cards, page, pages, count } = model.snapshot();
    const data = batches.find((b) => b.batchId === selected),
      date = data ? new Date(data.generatedAt) : null;
    byId('home-feed-updated').textContent =
      date && Number.isFinite(+date)
        ? '更新于 ' +
          new Intl.DateTimeFormat('zh-CN', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }).format(date)
        : '';
    const busy = status === 'loading';
    box.setAttribute('aria-busy', String(busy));
    byId('home-feed-status').textContent = busy
      ? '正在读取推荐…'
      : status === 'error'
        ? '暂时读不到推荐。你仍可以直接提问。'
        : count
          ? ''
          : '暂无新的推荐。你可以直接提问。';
    const show = status === 'ready';
    byId('home-feed-position').textContent =
      show && pages ? '第 ' + (page + 1) + ' / ' + pages + ' 组' : '';
    next.hidden = !show || pages < 2;
    cycle.hidden = batches.length < 2;
    cycle.disabled = busy;
    cycle.textContent = selected === batches[0]?.batchId ? '上一轮推荐' : '返回最新一轮';
    retry.hidden = status !== 'error';
    list.replaceChildren(
      ...(show ? cards : []).map((card) => {
        const button = el('button', '');
        button.type = 'button';
        button.className = 'home-feed-card';
        button.dataset.action = card.action;
        button.disabled = blocked || (card.action === 'schedule' && !scheduleAvailable);
        button.append(
          el('strong', card.title),
          el('small', card.action === 'chat' ? '发起对话' : '创建定时任务'),
          el('span', card.description)
        );
        button.addEventListener('click', () => {
          if (!visible || blocked || button.disabled) return;
          const ref = model.source(card.id);
          if (ref) (card.action === 'chat' ? chat : schedule)(card.prompt, ref);
        });
        return button;
      })
    );
  }
  next.addEventListener('click', model.nextPage);
  cycle.addEventListener('click', () => {
    const { batches, selected } = model.snapshot();
    const other = batches.find((b) => b.batchId !== selected);
    if (other) void model.show(other.batchId);
  });
  retry.addEventListener('click', () => void model.show());
  return {
    update(options) {
      const changed = visible !== options.visible || scope !== options.scope;
      visible = options.visible;
      blocked = options.blocked;
      scheduleAvailable = options.scheduleAvailable;
      if (scope !== options.scope) {
        scope = options.scope;
        model.setScope(scope);
      }
      if (changed) {
        paint();
        if (visible && model.snapshot().status === 'idle') void model.show();
      } else if (visible) {
        for (const button of list.children)
          button.disabled = blocked || (button.dataset.action === 'schedule' && !scheduleAvailable);
      }
    },
    acknowledged: model.acknowledged
  };
}
