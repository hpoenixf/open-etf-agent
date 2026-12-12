import type { createPortfolioLedger, CompositionReader } from './store.mts';
type Reader<Context> = Pick<
  ReturnType<typeof createPortfolioLedger<Context>>,
  'history' | 'overview' | 'compare' | 'lookThrough'
>;

// Read-only conversational adapter. The host supplies the authenticated context
// and composition reader. Neither natural language nor a tool argument is a path,
// principal, approval, or an import instruction.
export function createPortfolioConversationTool<Context>({
  ledger,
  readCompositions
}: {
  ledger: Reader<Context>;
  readCompositions?: CompositionReader;
}) {
  if (typeof ledger?.overview !== 'function') throw new TypeError('PORTFOLIO_LEDGER_REQUIRED');
  return Object.freeze({
    name: 'portfolio_query',
    description:
      'Read confirmed private portfolio versions, dated changes and disclosed look-through. No trading or import actions.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string', maxLength: 2000 } },
      required: ['question'],
      additionalProperties: false
    },
    async execute(context: Context, args: { question: string }) {
      if (
        !args ||
        Object.keys(args).join(',') !== 'question' ||
        typeof args.question !== 'string' ||
        !args.question.trim() ||
        args.question.length > 2000
      )
        throw new Error('INVALID_PORTFOLIO_QUERY');
      const question = args.question.trim(),
        dates = [...new Set(question.match(/\d{4}-\d\d-\d\d/g) ?? [])];
      const selector = dates[0] ? { asOf: dates[0] } : {};
      if (/导入|确认|买入|卖出|交易|删除|修改|import|confirm|trade|buy|sell|delete/i.test(question))
        return {
          status: 'read-only' as const,
          message: '此工具只读已确认的持仓。导入及异常复核请使用本地 CLI。'
        };
      let result;
      let answer: string | undefined;
      if (/历史|版本|history|versions/i.test(question) && !dates.length) {
        result = await ledger.history(context);
        if (result.status === 'available')
          answer = `已确认 ${result.versions.length} 个持仓版本。按持仓日期排序，旧日期版本仍保留。`;
      } else if (dates.length === 2 || /变化|变动|比较|对比|change|compare|diff/i.test(question)) {
        if (dates.length !== 2)
          return {
            status: 'needs-clarification' as const,
            message: '请提供两个持仓日期，例如 2030-01-31 与 2030-02-28。'
          };
        result = await ledger.compare(context, {
          before: { asOf: dates[0] },
          after: { asOf: dates[1] }
        });
        if (result.status === 'available')
          answer = result.fullyAttributed
            ? `从 ${result.beforeAsOf} 到 ${result.afterAsOf}，金额变动 ${money(result.totalDeltaCents)} 元；份额变动贡献 ${money(result.shareChangeCents)} 元，净值变动贡献 ${money(result.valuationChangeCents)} 元，剩余差额 ${money(result.residualChangeCents)} 元。份额变化不能单独证明交易或现金流。`
            : `从 ${result.beforeAsOf} 到 ${result.afterAsOf}，可核对的已知行金额变动 ${money(result.knownDeltaCents)} 元；${result.scope === 'known-positions-only' ? '快照覆盖范围不完整，整个组合的金额变动与归因保留未知' : '部分份额或净值缺失，整体归因保留未知'}。`;
      } else if (/穿透|行业|成分|exposure|industry|look.?through/i.test(question)) {
        const dimension = /行业|industry/i.test(question) ? 'industry' : 'asset';
        result = await ledger.lookThrough(context, selector, readCompositions, dimension);
        if (result.status === 'available' || result.status === 'partial')
          answer = `${result.holdingsAsOf} 的${dimension === 'industry' ? '行业' : '成分'}穿透以已知金额为分母。已披露 ${result.coverage.mappedBps / 100}%，基金内未披露 ${result.coverage.undisclosedWithinMappedFundsBps / 100}%，未找到适用披露 ${result.coverage.unmappedFundBps / 100}%。`;
      } else if (
        /持仓|总额|金额|配置|份额|净值|portfolio|holding|allocation|total|nav/i.test(question) ||
        /(?:^|\D)\d{6}(?:\D|$)/.test(question)
      ) {
        if (dates.length > 1)
          return { status: 'needs-clarification' as const, message: '历史概览只接受一个日期。' };
        result = await ledger.overview(context, selector);
        const code = question.match(/(?:^|\D)(\d{6})(?:\D|$)/)?.[1];
        if (result.status === 'available') {
          if (code) {
            const rows = result.rows.filter((r) => r.fundCode === code);
            result = {
              status: rows.length ? ('available' as const) : ('not-found' as const),
              versionId: result.versionId,
              asOf: result.asOf,
              fundCode: code,
              rows
            };
            answer = rows.length
              ? `${result.asOf} 的 ${code} 在 ${rows.length} 个账户出现；每行保留份额、金额、净值日与原版本引用。`
              : '该日期的已确认版本没有此基金。';
          } else
            answer = `持仓日期 ${result.asOf}，已知金额 ${money(result.reconciliation.knownTotalCents)} 元，${result.reconciliation.status === 'reconciled' ? '与声明总额对账一致' : '对账尚不完整'}。${result.missingNav} 行缺少净值，${result.missingUnits} 行缺少份额。`;
        }
      } else
        return {
          status: 'needs-clarification' as const,
          message: '可查询持仓总额、指定日期、两个日期的变化、基金代码、行业或成分穿透、版本历史。'
        };
      if (result.status === 'denied') return { status: 'denied' as const };
      return {
        ...result,
        ...(answer ? { answer } : {}),
        semanticScope: 'deterministic-read-only-facts',
        modelCalls: 0
      };
    }
  });
}
function money(cents: number | null) {
  if (cents === null) throw new Error('MISSING_PORTFOLIO_AMOUNT');
  return (cents / 100).toFixed(2);
}
