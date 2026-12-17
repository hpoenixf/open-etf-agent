import type { Clarification } from '../gui-host/owner-clarification.mts';

export function clarificationPanel(
  original: Clarification,
  submit: (text: string) => Promise<Response>,
  reload: () => Promise<void>
) {
  const panel = document.createElement('section');
  panel.className = 'research-context';
  panel.setAttribute('aria-label', '研究补充');
  function line(text: string, muted = false) {
    const p = document.createElement('p');
    p.textContent = text;
    if (muted) p.className = 'muted';
    panel.append(p);
    return p;
  }
  line('研究助手追问：' + original.question);
  if (original.answer !== undefined) line('你的补充：' + original.answer);
  if (!original.canAnswer) {
    line(
      original.state === 'expired'
        ? '补充时间已过。'
        : original.state === 'adopted'
          ? '已用于这次研究。'
          : original.state === 'received'
            ? '已收到补充，等待原任务继续。'
            : original.state === 'closed'
              ? '该任务已结束。'
              : '暂时不能提交，请稍后重新打开原任务。',
      true
    );
    return panel;
  }
  const label = document.createElement('label');
  label.textContent = '补充信息';
  const input = document.createElement('textarea');
  input.rows = 2;
  input.maxLength = 8000;
  label.append(input);
  panel.append(label);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '提交补充并继续';
  button.disabled = true;
  panel.append(button);
  const hint =
    '在 ' +
    new Date(original.deadlineAt).toLocaleString() +
    ' 前提交。将继续原研究，可能产生模型费用。';
  const status = line(hint, true);
  status.setAttribute('role', 'status');
  input.addEventListener('input', () => {
    const large = new TextEncoder().encode(input.value).length > 8000;
    button.disabled = large || !input.value.trim();
    status.textContent = large ? '补充内容过长，请缩短到 8000 字节以内。' : hint;
  });
  button.addEventListener('click', async () => {
    if (button.disabled || !panel.isConnected) return;
    button.disabled = true;
    input.readOnly = true;
    status.textContent = '正在提交给原任务…';
    try {
      const response = await submit(input.value);
      if (!response.ok) {
        status.textContent =
          response.status === 409
            ? '补充已收到或任务状态已变化，请重新打开原任务查看。'
            : [401, 404, 412].includes(response.status)
              ? '账号或任务已变化，请重新打开原任务。'
              : '提交未确认，请先重新打开原任务查看。';
        return;
      }
      const saved = await response.json();
      if (saved?.text !== input.value || !Number.isSafeInteger(saved.receivedAt))
        throw Error('INVALID_RECEIPT');
      status.textContent = '已收到补充。';
      await reload();
    } catch {
      // Do not replay the write on an unknown result.
      status.textContent = '未能读回结果，请重新打开原任务确认。';
    }
  });
  return panel;
}
