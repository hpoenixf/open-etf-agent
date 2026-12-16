import { renderMarkdown } from './markdown.mts';

type Turn = {
  conversationId: string;
  messageId: string;
  submittedAt: string;
  question: string;
  status: string;
  working: boolean;
  detailHref: string;
  answerHref: string;
};
type Page = { items: Turn[]; nextCursor: string | null };
type Answer = Pick<Turn, 'conversationId' | 'messageId' | 'status'> & {
  body?: { text: string };
};

const list = document.querySelector<HTMLOListElement>('#timeline-items')!;
const notice = document.getElementById('timeline-status')!;
const more = document.querySelector<HTMLButtonElement>('#timeline-more')!;
const retry = document.querySelector<HTMLButtonElement>('#timeline-retry')!;
const reset = document.querySelector<HTMLButtonElement>('#timeline-reset')!;
const pageSize = 20;
const scopeHeader = 'x-owner-timeline-workspace';
const validScope = /^[a-f0-9]{64}$/u;
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const validId = /^[A-Za-z0-9_-]{1,48}$/u;
const validCursor = /^[A-Za-z0-9_-]{1,320}$/u;
const statusLabel = new Map([
  ['admission-pending', '等待确认'],
  ['active', '进行中'],
  ['completed', '已完成'],
  ['failed', '未完成'],
  ['cancelled', '已停止']
]);
const label = (status: string) => statusLabel.get(status) ?? '状态未确认';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, value = '') =>
  Object.assign(document.createElement(tag), { textContent: value });
const pending = new Set<AbortController>();
const pairs = new Set<string>();
let listRequest: AbortController | undefined;
let workspaceScope: string | undefined;
let next: string | null = null;
let retryCursor: string | null = null;

function forget() {
  listRequest?.abort();
  listRequest = undefined;
  for (const request of pending) request.abort();
  pending.clear();
  pairs.clear();
  list.replaceChildren();
  more.hidden = retry.hidden = reset.hidden = true;
  more.disabled = false;
  next = retryCursor = null;
  workspaceScope = undefined;
}
function signedOut() {
  forget();
  notice.textContent = '请返回工作台登录后查看。';
}
function workspaceChanged() {
  forget();
  notice.textContent = '工作台已切换，原时间线已清除。';
  reset.hidden = false;
}
async function get(path: string, signal: AbortSignal, scope?: string) {
  return await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    ...(scope ? { headers: { [scopeHeader]: scope } } : {}),
    signal
  });
}

function turnCard(turn: Turn, scope: string) {
  const { conversationId, messageId } = turn;
  const details = node('details');
  const summary = node('summary', '查看原回答');
  const feedback = node('p');
  feedback.className = 'timeline-answer-status muted';
  feedback.setAttribute('role', 'status');
  const body = node('div');
  const again = node('button', '重试读取原回答');
  again.type = 'button';
  again.className = 'secondary';
  again.hidden = true;
  let reading: AbortController | undefined;
  async function openAnswer() {
    const scope = workspaceScope;
    if (!details.open || reading || !scope) return;
    const controller = new AbortController();
    reading = controller;
    pending.add(controller);
    body.replaceChildren();
    again.hidden = true;
    feedback.textContent = '正在读取原回答…';
    try {
      const response = await get(turn.answerHref, controller.signal, scope);
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) return signedOut();
      if (
        response.status === 412 ||
        ((response.ok || response.status === 409 || response.status === 404) &&
          response.headers.get(scopeHeader) !== scope)
      )
        return workspaceChanged();
      if (response.status === 409) {
        feedback.textContent = '原回答尚未发布。';
        again.hidden = false;
        return;
      }
      if (response.status === 404) {
        feedback.textContent = '找不到原回答，可前往原会话核对。';
        return;
      }
      if (!response.ok) throw new Error('Answer unavailable');
      const answer = (await response.json()) as Answer;
      if (controller.signal.aborted) return;
      if (
        answer.conversationId !== conversationId ||
        answer.messageId !== messageId ||
        typeof answer.body?.text !== 'string'
      )
        throw new Error('Answer binding mismatch');
      body.append(renderMarkdown(document, answer.body.text));
      feedback.textContent =
        answer.status === 'completed' ? '' : '已发布内容 · ' + label(answer.status);
    } catch {
      if (controller.signal.aborted) return;
      feedback.textContent = '暂时无法读取原回答。';
      again.hidden = false;
    } finally {
      pending.delete(controller);
      if (reading === controller) reading = undefined;
    }
  }
  details.addEventListener('toggle', () => {
    if (details.open) void openAnswer();
    else {
      reading?.abort();
      reading = undefined;
      body.replaceChildren();
      feedback.textContent = '';
      again.hidden = true;
    }
  });
  again.addEventListener('click', () => void openAnswer());
  details.append(summary, feedback, body, again);

  const card = node('li');
  card.className = 'timeline-turn';
  const meta = node('p');
  meta.className = 'timeline-meta muted';
  const time = node('time', date.format(Date.parse(turn.submittedAt)));
  time.dateTime = turn.submittedAt;
  const status = node('span', label(turn.status));
  status.className = 'timeline-state';
  if (turn.status === 'active' && turn.working) status.textContent = '正在处理';
  meta.append(time, status);
  const question = node('p', turn.question);
  question.className = 'timeline-question';
  const original = node('a', '打开原会话');
  original.className = 'timeline-original';
  original.href = '/?timelineOriginal=' + scope + '#' + conversationId + '~' + messageId;
  card.append(meta, question);
  if (turn.status !== 'admission-pending') card.append(details);
  card.append(original);
  return card;
}

function validateTurn(turn: Turn) {
  if (
    !turn ||
    typeof turn.conversationId !== 'string' ||
    !validId.test(turn.conversationId) ||
    typeof turn.messageId !== 'string' ||
    !validId.test(turn.messageId) ||
    typeof turn.submittedAt !== 'string' ||
    !Number.isFinite(Date.parse(turn.submittedAt)) ||
    typeof turn.question !== 'string' ||
    typeof turn.status !== 'string' ||
    typeof turn.working !== 'boolean'
  )
    throw new Error('Timeline turn invalid');
  const base = '/api/conversations/' + turn.conversationId;
  if (
    turn.answerHref !== base + '/messages/' + turn.messageId + '/body' ||
    turn.detailHref !== base + '?turns=50&through=' + turn.messageId
  )
    throw new Error('Timeline path invalid');
}

async function load(cursor: string | null = null) {
  if (listRequest) return;
  const controller = new AbortController();
  listRequest = controller;
  const scope = workspaceScope;
  const params = new URLSearchParams({ limit: String(pageSize) });
  if (cursor) params.set('cursor', cursor);
  retry.hidden = true;
  more.disabled = true;
  notice.textContent = '正在读取对话…';
  try {
    const response = await get('/api/owner-timeline?' + params, controller.signal, scope);
    if (controller.signal.aborted) return;
    if (response.status === 401 || response.status === 403) return signedOut();
    const confirmedScope = response.headers.get(scopeHeader);
    if (
      response.status === 412 ||
      (scope &&
        (response.ok || response.status === 404 || response.status === 400) &&
        confirmedScope !== scope)
    )
      return workspaceChanged();
    if (cursor && (response.status === 404 || response.status === 400)) {
      next = null;
      more.hidden = true;
      reset.hidden = false;
      notice.textContent = '原分页位置已失效，请刷新到最新。';
      return;
    }
    if (!response.ok || !confirmedScope || !validScope.test(confirmedScope))
      throw new Error('Timeline unavailable');
    const page = (await response.json()) as Page;
    if (controller.signal.aborted) return;
    if (
      !page ||
      !Array.isArray(page.items) ||
      page.items.length > pageSize ||
      (page.nextCursor !== null &&
        (typeof page.nextCursor !== 'string' ||
          !validCursor.test(page.nextCursor) ||
          page.nextCursor === cursor ||
          page.items.length === 0))
    )
      throw new Error('Timeline page invalid');
    page.items.forEach(validateTurn);
    workspaceScope = confirmedScope;
    const fresh = document.createDocumentFragment();
    for (const turn of page.items) {
      const key = turn.conversationId + '/' + turn.messageId;
      if (pairs.has(key)) continue;
      pairs.add(key);
      fresh.append(turnCard(turn, confirmedScope));
    }
    list.append(fresh);
    next = page.nextCursor;
    more.hidden = !next;
    reset.hidden = !list.children.length;
    notice.textContent = list.children.length
      ? next
        ? ''
        : '已显示全部可读对话。'
      : '还没有普通对话。';
  } catch {
    if (controller.signal.aborted) return;
    retryCursor = cursor;
    retry.hidden = false;
    more.hidden = true;
    reset.hidden = !cursor;
    notice.textContent = '暂时无法读取对话，已有内容不受影响。';
  } finally {
    if (listRequest === controller) {
      listRequest = undefined;
      more.disabled = false;
    }
  }
}

more.addEventListener('click', () => {
  if (next) void load(next);
});
retry.addEventListener('click', () => void load(retryCursor));
reset.addEventListener('click', () => {
  if (location.hash === '#workspace-changed' || location.hash === '#original-unavailable')
    history.replaceState(null, '', '/timeline');
  forget();
  void load();
});
window.addEventListener('pagehide', forget);
function openTimeline() {
  if (location.hash === '#workspace-changed') {
    workspaceChanged();
  } else if (location.hash === '#original-unavailable') {
    notice.textContent = '未打开原会话，可刷新并重新选择。';
    reset.hidden = false;
  } else void load();
}
window.addEventListener('pageshow', (event) => {
  if (event.persisted) openTimeline();
});
openTimeline();
