import type { projectRequestUsage } from '../gui-host/owner-request-usage.mts';

type Usage = ReturnType<typeof projectRequestUsage>;
const names = {
  'chat-completions': 'Chat Completions',
  responses: 'Responses',
  gemini: 'Gemini（输出含思考）'
};
const status = {
  'never-sent': '未发送',
  waiting: '等待发送',
  unknown: '结果或发送状态未知',
  unreported: '请求已结束，用量未知'
};
function counts(tokens: Usage['groups'][number]['tokens']) {
  return ['input', 'output', 'total']
    .map(
      (field, i) =>
        ['输入', '输出', '合计'][i] + ' ' + (tokens[field as keyof typeof tokens] ?? '未知')
    )
    .join(' · ');
}

export function requestUsage(load: () => Promise<Response>) {
  const box = document.createElement('details');
  const title = document.createElement('summary');
  title.textContent = '模型用量';
  const content = document.createElement('div');
  content.setAttribute('aria-live', 'polite');
  box.append(title, content);
  let busy = false;
  box.addEventListener('toggle', async () => {
    if (!box.open || busy) return;
    busy = true;
    content.textContent = '正在读取请求回执…';
    try {
      const response = await load();
      if (!response.ok) throw new Error();
      const { rows, groups, reported }: Usage = await response.json();
      if (!box.isConnected) return;
      const line = (text: string) => {
        const p = document.createElement('p');
        p.textContent = text;
        content.append(p);
      };
      content.replaceChildren();
      if (!rows.length) return line('这次运行还没有模型请求记录。');
      line(
        `${rows.length} 次请求中，${reported} 次有用量回执。按模型分组，仅统计已返回的 Token，不代表实际账单。`
      );
      for (const [i, group] of groups.entries()) {
        const { input, output, total } = group.coverage;
        line(`第 ${i + 1} 组 · ${names[group.protocol]} · ${counts(group.tokens)}`);
        if ([input, output, total].some((n) => n !== group.reported))
          line(
            `本组 ${group.reported} 份回执中，输入、输出、合计分别有 ${input}、${output}、${total} 份提供。`
          );
      }
      for (const row of rows)
        line(
          `请求 ${row.ordinal} · ` +
            (row.state === 'reported'
              ? `第 ${row.group} 组 · ${counts(row.tokens)}`
              : status[row.state])
        );
    } catch {
      content.textContent = '暂时无法读取用量。可收起后重新查看，不会再次请求模型。';
    } finally {
      busy = false;
    }
  });
  return box;
}
