import { renderMarkdown } from './markdown.mts';

type Item = { ref: string; title: string; savedAt: string; href: string };
type Page = { items: Item[]; nextCursor: string | null };
type Detail = {
  title: string;
  report: { text: string; sha256: string; revisionId: string };
  citations: { id: string; sha256: string; page?: number; excerpt: string }[];
};
const element = (id: string) => document.getElementById(id)!;
const node = <K extends keyof HTMLElementTagNameMap>(kind: K, text: string) =>
  Object.assign(document.createElement(kind), { textContent: text });
const form = element('saved-search') as HTMLFormElement;
const input = element('saved-query') as HTMLInputElement;
const more = element('saved-more') as HTMLButtonElement;
const first = element('saved-first') as HTMLButtonElement;
const list = element('saved-items');
const listStatus = element('saved-list-status');
const title = element('saved-title');
const detailStatus = element('saved-detail-status');
const report = element('saved-report');
const citations = element('saved-citations');
const integrity = element('saved-integrity');
const prefix = '/api/saved-research';
const validRef = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}~[a-f0-9]{64}$/u;
const date = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Shanghai'
});
let next: string | null = null;
let listRead = 0;
let detailRead = 0;
let query = '';
const currentRef = () => location.hash.slice(1);

async function get<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw response.status;
  return (await response.json()) as T;
}

function markSelection() {
  for (const link of list.querySelectorAll('a')) {
    if (link.hash === location.hash) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

async function loadList(cursor?: string) {
  const reading = ++listRead;
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (cursor) params.set('cursor', cursor);
  listStatus.textContent = '正在读取成果…';
  next = null;
  more.hidden = true;
  first.hidden = !cursor;
  list.replaceChildren();
  try {
    const page = await get<Page>(prefix + (params.size ? '?' + params : ''));
    if (reading !== listRead) return;
    for (const item of page.items) {
      if (!validRef.test(item.ref) || item.href !== '/saved-research#' + item.ref) continue;
      const li = node('li', '');
      const link = node('a', item.title);
      link.href = item.href;
      const when = node('time', date.format(new Date(item.savedAt)));
      when.dateTime = item.savedAt;
      link.append(when);
      li.append(link);
      list.append(li);
    }
    next = page.nextCursor;
    more.hidden = !next;
    listStatus.textContent = list.childElementCount
      ? ''
      : next
        ? '这一页没有匹配项，可以查看下一页。'
        : '没有已交付的成果符合当前筛选。';
    markSelection();
  } catch (status) {
    if (reading !== listRead) return;
    listStatus.textContent =
      status === 401 ? '请返回工作台登录后查看。' : '暂时无法读取成果，可以返回第一页或重新搜索。';
  }
}

async function loadDetail(focus = false) {
  const reading = ++detailRead;
  const reference = currentRef();
  markSelection();
  report.replaceChildren();
  report.hidden = citations.hidden = integrity.hidden = true;
  title.textContent = '原报告';
  if (!reference || !validRef.test(reference)) {
    detailStatus.textContent = reference ? '该成果链接已失效。' : '从列表选择一份成果。';
    return;
  }
  detailStatus.textContent = '正在核对原报告…';
  try {
    const result = await get<Detail>(prefix + '/' + reference);
    if (reading !== detailRead) return;
    title.textContent = result.title;
    report.append(renderMarkdown(document, result.report.text));
    report.hidden = false;
    detailStatus.textContent = '';
    citations.hidden = !result.citations.length;
    const items = element('saved-citation-items');
    items.replaceChildren();
    for (const source of result.citations) {
      const row = node('li', '');
      row.append(
        node('strong', source.page === undefined ? '来源摘录' : '原文 · 第 ' + source.page + ' 页'),
        node('p', source.excerpt),
        node('code', source.id + ' · ' + source.sha256)
      );
      items.append(row);
    }
    element('saved-hash').textContent = '报告 SHA-256：' + result.report.sha256;
    element('saved-revision').textContent = '原修订：' + result.report.revisionId;
    integrity.hidden = false;
    if (focus) title.focus();
  } catch (status) {
    if (reading !== detailRead) return;
    detailStatus.textContent =
      status === 401
        ? '请返回工作台登录后查看。'
        : status === 410
          ? '原报告或原始引用不可用。系统没有重新生成。'
          : '这个工作台无法打开该成果。';
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  query = input.value.trim();
  void loadList();
});
more.addEventListener('click', () => {
  if (next) void loadList(next);
});
first.addEventListener('click', () => void loadList());
window.addEventListener('hashchange', () => void loadDetail(true));
void loadList();
void loadDetail();
