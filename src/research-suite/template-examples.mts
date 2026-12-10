import type { ResearchTemplate, TemplateParameter } from './templates.mts';

const parameter = (
  key: string,
  label: string,
  type: TemplateParameter['type'],
  value: string
): TemplateParameter => ({
  key,
  label,
  type,
  required: true,
  default: value
});

/** Synthetic examples contain no portfolio, account, provider or private data. */
export const RESEARCH_TEMPLATE_EXAMPLES: { id: string; template: ResearchTemplate }[] = [
  {
    id: 'etf-comparison',
    template: {
      name: 'ETF 对比研究',
      description: '固定比较口径，再核对费率、跟踪误差、风险和证据缺口。默认数据仅供合成演练。',
      enabled: true,
      parameters: [
        parameter('symbols', '对比标的', 'text', 'Alpha ETF、Beta ETF（合成标的）'),
        parameter('start_date', '区间开始', 'date', '2025-01-01'),
        parameter('end_date', '区间结束', 'date', '2025-12-31'),
        parameter('benchmark', '比较基准', 'text', '合成宽基指数 X'),
        parameter(
          'sections',
          '输出章节（每行一项）',
          'multiline',
          '结论与适用条件\n比较口径\n费率与跟踪表现\n主要风险和差异\n来源与待核对问题'
        ),
        parameter(
          'materials',
          '本轮资料与数据',
          'multiline',
          '合成资料：Alpha ETF 年管理费率 0.20%，Beta ETF 0.35%。同一币种、同一区间总回报分别为 8.2%、7.9%，基准为 8.5%。波动率、最大回撤、分红再投资细节及跟踪误差未提供。'
        )
      ],
      request:
        '请对比 {{symbols}}。\n研究区间：{{start_date}} 至 {{end_date}}。比较基准：{{benchmark}}。\n\n本轮资料：\n{{materials}}\n\n请按以下章节输出：\n{{sections}}\n\n先说明币种、收益口径与区间是否可比；只计算资料足够支持的差异。将已知事实、计算结果和判断分开，保留来源定位。资料中缺失的波动率、最大回撤或跟踪误差请列为未知，不能用收益差代替跟踪误差。若使用合成资料，请在结论中清楚标注演练，不把它描述为真实基金表现。'
    }
  },
  {
    id: 'earnings-review',
    template: {
      name: '财报研究',
      description: '围绕收入、利润、现金流和质量检查财报，保留口径与缺失项。默认资料为合成财报。',
      enabled: true,
      parameters: [
        parameter('symbols', '公司或标的', 'text', 'Example Devices（合成公司）'),
        parameter('period', '报告期与对比期', 'text', '2025 财年，对比 2024 财年'),
        parameter('benchmark', '分析基准', 'text', '同币种、同会计准则的上年同期；行业数据未提供'),
        parameter(
          'sections',
          '输出章节（每行一项）',
          'multiline',
          '主要变化\n收入与利润\n经营现金流及盈利质量\n风险与需要补充的资料\n来源和计算口径'
        ),
        parameter(
          'materials',
          '财报摘要或资料说明',
          'multiline',
          '合成财报，单位为百万元人民币：2025/2024 收入 1200/1000，净利润 96/80，经营现金流 110/70，资本开支 35/30。现金、债务、股份数量和分部信息未提供。未提供真实公告链接。'
        )
      ],
      request:
        '分析 {{symbols}} 的 {{period}} 财报。基准：{{benchmark}}。\n\n选定资料：\n{{materials}}\n\n请按以下章节组织报告：\n{{sections}}\n\n核对单位、同比区间与会计口径后再计算增长率、利润率、经营现金流与利润的比率。明确区分公司披露、由输入计算的指标及分析判断。不得在缺少股本、价格或债务资料时猜测每股收益、估值或偿债能力。合成数据必须标为合成演练；没有真实公告来源时不得虚构引用。'
    }
  }
];
