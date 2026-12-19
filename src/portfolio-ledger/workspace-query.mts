import { privateHoldingIntent } from '../gui/portfolio-intent.mts';
import { join } from 'node:path';
import { z } from 'zod';
import { readPrivatePortfolioJson } from './statement.mts';
import {
  digest,
  inspectPortfolioInput,
  isDay,
  portfolioDiff,
  portfolioOverview
} from './model.mts';
import { createPortfolioConversationTool } from './query.mts';
import type { Selector } from './store.mts';
import { identity } from './interests.mts';
import { correction } from './restore.mts';

const grant = z.strictObject({
  schemaVersion: z.literal('confirmed-portfolio-read@1'),
  projectId: z.uuid(),
  expiresAt: z.int().positive(),
  identities: z.array(identity).default([]),
  versions: z.array(
    z.strictObject({
      versionId: z.string(),
      revision: z.int().positive(),
      input: z.unknown(),
      correction: correction.optional()
    })
  )
});
export const grantFile = (projectDir: string, projectId: string) =>
  join(projectDir, '..', 'portfolio-' + z.uuid().parse(projectId) + '.json');

function previousMonth(now: number) {
  const [year, month] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit'
  })
    .format(now)
    .split('-')
    .map(Number);
  return new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
}
function local(status: string, message: string) {
  return { status, message, modelCalls: 0, externalCalls: 0 };
}
const denied = () => local('denied', '未获授权或授权已过期，未调用模型。');
const clarify = () =>
  local(
    'needs-clarification',
    '请明确账户和日期，例如“全部账户 2030-01-31 持仓”或“账户 A 对比 2030-01-31 和 2030-02-28 持仓”。'
  );
export async function workspaceQuery(
  projectDir: string,
  projectId: string,
  question: string,
  now = Date.now()
) {
  const q = question.trim();
  if (!q || q.length > 2000 || !privateHoldingIntent(q)) return clarify();
  if (
    /新增|添加|加仓|减仓|清掉|改成|改为|调整|删掉|导入|确认|删除|移除|换掉|替换|修改|更正|恢复|撤销|清空|调仓|买入|卖出|交易|更新|写入|confirm|replace|delete|buy|sell|change my/i.test(
      q
    )
  )
    return local('read-only', '这里只能查询已确认的持仓。未执行任何写入或模型调用。');
  const dates: string[] = q.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  const relative = /上个?月末/.test(q);
  if (relative && dates.length) return clarify();
  if (relative) dates.push(previousMonth(now));
  if (
    dates.length > 2 ||
    dates.some((d) => !isDay(d)) ||
    (dates.length === 2 && dates[0] >= dates[1]) ||
    (/对比|比较|变化|变动|compare/i.test(q) && dates.length !== 2) ||
    /上个?月(?!末)|今天|上周|昨天|上月底|去年|前天|近期|最近|本月|\d+月|\d{4}[年/]|\d{4}-\d{1,2}(?![0-9-])/.test(
      q.replace(/\d{4}-\d{2}-\d{2}/g, '')
    )
  )
    return clarify();
  const explicit = q.replaceAll('全部账户', '').match(/账户\s*([a-zA-Z0-9_.:-]+)/g) ?? [];
  if (/账户[^，。]*?(?:和|与|、|或)\s*[A-Za-z]/.test(q)) return clarify();
  const account = explicit[0]?.replace(/^账户\s*/, '');
  const all = q.includes('全部账户');
  if (
    (account && /^\d{4}-/.test(account)) ||
    explicit.length > 1 ||
    (account && all) ||
    (!account && !all && /账户|账号/.test(q))
  )
    return clarify();
  try {
    const { versions } = await readGrant(projectDir, projectId, now);
    const accounts = new Set(versions.flatMap((v) => v.input.accounts.map((a) => a.accountId)));
    if (account && !accounts.has(account)) return denied();
    if (accounts.size > 1 && !all && !account) return clarify();
    const pick = (s: Selector = {}) => {
      const version = versions.find((v) => !s.asOf || v.input.asOf <= s.asOf);
      if (!version || !account) return version;
      const selected = version.input.accounts.filter((a) => a.accountId === account);
      if (!selected.length) return undefined;
      return {
        ...version,
        input: { ...version.input, accounts: selected, complete: selected[0].complete }
      };
    };
    const tool = createPortfolioConversationTool({
      ledger: {
        async overview(_ctx, s) {
          const v = pick(s);
          return v
            ? {
                status: 'available' as const,
                ...portfolioOverview(v.input, v.versionId),
                revision: v.revision,
                inputSha256: v.versionId.slice(10),
                requestedAsOf: s?.asOf ?? null
              }
            : { status: 'empty' as const };
        },
        async compare(_ctx, { before, after }) {
          const a = pick(before),
            b = pick(after);
          return a && b
            ? { status: 'available' as const, ...portfolioDiff(a, b) }
            : { status: 'empty' as const };
        },
        async history() {
          throw Error();
        },
        async lookThrough() {
          throw Error();
        }
      }
    });
    const result = await tool.execute(null, { question: dates.join(' ') + ' 持仓' });
    if (result.status !== 'available')
      return local('empty', '此日期范围没有已确认的持仓。未读取草稿。');
    const scope = account ?? (all ? '全部授权账户' : [...accounts][0]);
    const snapshots = (dates.length ? dates : ['']).map((asOf) => {
      const v = pick(asOf ? { asOf } : {})!;
      const overview = portfolioOverview(v.input, v.versionId);
      return {
        asOf: overview.asOf,
        versionId: v.versionId,
        currency: overview.currency,
        complete: overview.complete,
        missingValue: overview.reconciliation.missingValues,
        missingNav: overview.missingNav,
        missingUnits: overview.missingUnits
      };
    });
    return { ...result, scopeLabel: scope, snapshots, externalCalls: 0 };
  } catch {
    return denied();
  }
}

export async function readGrant(projectDir: string, projectId: string, now: number) {
  const data = grant.parse(await readPrivatePortfolioJson(grantFile(projectDir, projectId)));
  if (data.projectId !== projectId || now >= data.expiresAt) throw Error('Unauthorized');
  const versions = data.versions
    .map((v) => {
      const { input } = inspectPortfolioInput(v.input);
      if (
        v.versionId !==
        'portfolio:' + digest(v.correction ? { ...input, correction: v.correction } : input)
      )
        throw Error();
      return { ...v, input };
    })
    .sort((a, b) => b.input.asOf.localeCompare(a.input.asOf) || b.revision - a.revision);
  return { versions, identities: data.identities };
}
