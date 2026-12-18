import type { AnswerTarget, WorkspaceFeedback } from '../feedback/workspace.mts';

const choices = [
  [5, '有帮助'],
  [3, '一般'],
  [1, '没帮助'],
  [null, '撤回评价']
] as const;
export function answerFeedback(
  target: AnswerTarget,
  request: (change?: WorkspaceFeedback) => Promise<Response>
) {
  const panel = document.createElement('details');
  const caption = document.createElement('summary');
  caption.textContent = '评价这条回答';
  const state = document.createElement('p');
  state.className = 'muted';
  state.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'turn-actions';
  panel.append(caption, state, actions);
  let pending = false;
  function button(label: string, click: () => void) {
    const control = document.createElement('button');
    control.className = 'secondary';
    control.type = 'button';
    control.textContent = label;
    control.addEventListener('click', click);
    actions.append(control);
    return control;
  }
  async function load(change?: WorkspaceFeedback) {
    if (pending) return;
    pending = true;
    actions.replaceChildren();
    state.textContent = change ? '正在保存评价…' : '正在读取评价…';
    try {
      const response = await request(change);
      if (response.status === 412 || response.status === 401 || response.status === 404) {
        state.textContent = '账号或会话已变化，请重新打开原回答。';
        return;
      }
      if (response.status === 409) {
        state.textContent = '回答或评价已更新，请重新核对后再评价。';
        button('重新读取', () => void load());
        return;
      }
      if (!response.ok) throw new Error();
      const value: WorkspaceFeedback = await response.json();
      if (value.revision !== target.revision || value.bodySha256 !== target.bodySha256) {
        state.textContent = '原回答已更新，请刷新会话后再评价。';
        return;
      }
      if (
        !Number.isSafeInteger(value.version) ||
        value.version < 0 ||
        !choices.some(([rating]) => rating === value.rating)
      )
        throw new Error();
      state.textContent =
        value.rating === null
          ? value.version
            ? '评价已撤回。'
            : '还没有评价。'
          : '已保存：' + choices.find(([rating]) => rating === value.rating)![1] + '。';
      for (const [rating, label] of choices) {
        if (rating === null && value.rating === null) continue;
        const control = button(
          label,
          () => void load({ ...target, version: value.version, rating })
        );
        if (rating !== null) {
          control.setAttribute('aria-pressed', String(value.rating === rating));
          control.disabled = value.rating === rating;
        }
      }
    } catch {
      // A dropped response is not permission to resend the write.
      state.textContent = change ? '保存结果未知，请重新读取评价。' : '暂时无法读取评价。';
      button('重新读取', () => void load());
    } finally {
      pending = false;
    }
  }
  panel.addEventListener('toggle', () => {
    if (panel.open) void load();
  });
  return panel;
}
