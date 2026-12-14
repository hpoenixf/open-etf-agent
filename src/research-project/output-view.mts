type ReadbackRun = {
  status: string;
  snapshot: { code?: string | null };
};

// Readback warnings describe execution separately from the persisted content.
// A later tool failure never invalidates all earlier source citations by itself.
export function visibleResearchOutput<View extends { report?: unknown }>(
  view: View,
  run: ReadbackRun
): View | (View & { code: string | null; deliveryWarning: string }) {
  const code = run.snapshot.code ?? null;
  if (run.status === 'completed') return view;
  const label = view.report
    ? '报告已保存并保留，可继续阅读和下载。'
    : '已发布回答保留，可继续阅读。';
  return {
    ...view,
    code,
    deliveryWarning:
      label +
      '任务尚未正常完成（' +
      run.status +
      (code ? ' / ' + code : '') +
      '）。执行错误不等于既存内容的引用全部失效；引用核验状态与模型答案质量分别保留。'
  };
}

type PartialDelivery = { status: string; code?: string | null };

export function partialResearchOutput(runId: string, delivery: PartialDelivery) {
  return {
    kind: 'partial-answer' as const,
    runId,
    status: delivery.status,
    code: delivery.code,
    report: null,
    publicationStatus: 'parts-published' as const,
    deliveryWarning: '已提交的分段正文、引用和图表已保留。任务尚未完成；读取内容不会重发外部请求。'
  };
}
