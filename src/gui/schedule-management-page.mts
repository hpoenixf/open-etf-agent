const kindNames = {
  once: '单次任务',
  'daily-watch': '每日追踪',
  'daily-digest': '邮件摘要'
};
const stateNames = {
  confirmed: '待执行',
  enabled: '已启用',
  running: '执行中',
  submitted: '已提交',
  paused: '已暂停',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
  'needs-review': '需要确认',
  'autorun-off': '未开启自动执行',
  'delivery-unavailable': '暂不能发送'
};

type ScheduleItem = {
  id: string;
  kind: keyof typeof kindNames;
  state: string;
  title?: string;
  localTime?: string;
  scheduledAt?: string;
  timeZone?: string;
  latest?: { date: string; state: string } | null;
  capabilities?: { edit?: boolean; cancel?: boolean };
};
type ScheduleView = {
  schemaVersion: 'schedule-management-view@1';
  items: ScheduleItem[];
  detailsUnavailable?: boolean;
};
type WatchDetails = {
  items?: { id: string; question: string }[];
  digest?: { available?: boolean };
};
type ScheduleReadOptions = {
  readMain: () => Promise<ScheduleView>;
  readDetails?: (() => Promise<WatchDetails | null>) | null;
  isCurrent?: () => boolean;
};
type ManagementOptions = {
  root: HTMLElement;
  read: () => Promise<ScheduleView | null>;
  openEditor: (action: { mode: 'create' } | { mode: 'edit'; item: ScheduleItem }) => void;
  mayCreate?: () => boolean;
  back: () => void;
};
function stateLabel(state: string): string {
  return Object.hasOwn(stateNames, state)
    ? stateNames[state as keyof typeof stateNames]
    : '等待更新';
}

export function scheduleRows(view: ScheduleView | null) {
  if (view?.schemaVersion !== 'schedule-management-view@1' || !Array.isArray(view.items)) {
    throw new TypeError('无法读取定时任务');
  }
  return view.items.map((item) => {
    if (!item || !Object.hasOwn(kindNames, item.kind) || typeof item.id !== 'string') {
      throw new TypeError('无法读取定时任务');
    }
    return {
      ...item,
      title:
        typeof item.title === 'string' && item.title.trim() ? item.title : kindNames[item.kind],
      stateLabel: stateLabel(item.state),
      when: [item.localTime ?? item.scheduledAt, item.timeZone].filter(Boolean).join(' · '),
      lastRun: item.latest
        ? [item.latest.date, stateLabel(item.latest.state)].filter(Boolean).join(' · ')
        : '还没有执行记录'
    };
  });
}

// Mounts into the workspace's main region, not into a dialog. The host keeps
// ownership and mutation authority; callbacks connect to the existing editor.
export function mountScheduleManagementPage({
  root,
  read,
  openEditor,
  back,
  mayCreate = () => true
}: ManagementOptions) {
  const doc = root.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    value?: string,
    className?: string
  ) => {
    const node = doc.createElement(tag);
    if (value) node.textContent = value;
    if (className) node.className = className;
    return node;
  };
  const button = (label: string, onClick: () => void) => {
    const node = make('button', label, 'secondary');
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  };
  const heading = make('h1', '定时任务');
  heading.tabIndex = -1;
  const header = make('header', '', 'schedule-management-header workspace-page-header');
  const title = make('div');
  title.append(heading, make('p', '管理定时研究和邮件摘要，查看最近一次执行。', 'muted'));
  const create = button('新建定时任务', () => openEditor({ mode: 'create' }));
  create.className = 'workspace-page-primary';
  header.append(title, create);
  const status = make('p', '', 'muted');
  status.setAttribute('role', 'status');
  const retry = button('重新加载', () => void refresh());
  retry.hidden = true;
  const rows = make('div', '', 'schedule-management-list');
  rows.setAttribute('aria-label', '任务列表');
  root.classList.add('schedule-management-page');
  const returnButton = button('返回工作台', back);
  returnButton.className += ' workspace-page-back';
  root.replaceChildren(returnButton, header, status, retry, rows);
  let revision = 0;
  async function refresh() {
    const latest = ++revision;
    create.hidden = !mayCreate();
    status.textContent = '正在加载定时任务…';
    retry.hidden = true;
    rows.setAttribute('aria-busy', 'true');
    try {
      const view = await read();
      if (latest !== revision) return;
      const list = scheduleRows(view);
      rows.replaceChildren();
      status.textContent = list.length ? `共 ${list.length} 项任务` : '还没有定时任务。';
      if (view?.detailsUnavailable) status.textContent += ' 暂时无法读取追踪详情。';
      for (const item of list) {
        const row = make('article', '', 'schedule-management-row');
        const detail = make('div');
        detail.append(
          make('h2', item.title),
          make('p', [item.when, kindNames[item.kind]].filter(Boolean).join(' · '), 'muted'),
          make('p', '最近执行：' + item.lastRun, 'muted')
        );
        const actions = make('div', '', 'schedule-management-row-actions');
        actions.append(make('span', item.stateLabel, 'schedule-management-state'));
        if (item.capabilities?.edit === true) {
          actions.append(button('编辑', () => openEditor({ mode: 'edit', item })));
        }
        row.append(detail, actions);
        rows.append(row);
      }
    } catch {
      if (latest !== revision) return;
      status.textContent = rows.childElementCount
        ? '暂时读不到最新状态。下方是上次读到的任务。'
        : '暂时读不到定时任务。请稍后重试。';
      retry.hidden = false;
    } finally {
      if (latest === revision) rows.setAttribute('aria-busy', 'false');
    }
  }
  return {
    refresh,
    focus: () => heading.focus(),
    close: () => {
      revision++;
      rows.replaceChildren();
      status.textContent = '';
      retry.hidden = true;
    }
  };
}

// The management list and optional Watch labels share a database role.
// Fetch labels only after the management request has released its connection.
export async function readScheduleManagement({
  readMain,
  readDetails,
  isCurrent = () => true
}: ScheduleReadOptions): Promise<{ data: ScheduleView; digestAvailable: boolean }> {
  const data = await readMain();
  if (!readDetails || !isCurrent()) return { data, digestAvailable: false };
  try {
    const watch = await readDetails();
    const labels = new Map((watch?.items ?? []).map((item) => [item.id, item.question]));
    return {
      data: {
        ...data,
        items: data.items.map((item) =>
          item.kind === 'daily-watch' && labels.has(item.id)
            ? { ...item, title: labels.get(item.id) }
            : item
        )
      },
      digestAvailable: watch?.digest?.available === true
    };
  } catch {
    return {
      data: { ...data, detailsUnavailable: true },
      digestAvailable: false
    };
  }
}
