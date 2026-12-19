import { z } from 'zod';
import {
  digest,
  inspectPortfolioInput,
  portfolioDiff,
  type PortfolioAccount,
  type PortfolioVersion
} from './model.mts';

const versionId = z.string().regex(/^portfolio:[a-f0-9]{64}$/);
export const selection = z.strictObject({
  accountId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
  source: versionId,
  reason: z.string().trim().min(1).max(240)
});
export const approval = selection.extend({
  confirm: z.literal(true),
  preview: z.string().regex(/^[a-f0-9]{64}$/)
});
export const correction = selection.extend({ replaced: versionId });
function cash(account: PortfolioAccount) {
  const rows = account.positions.filter((r) => r.bucket === 'cash');
  return !rows.length || rows.some((r) => r.valueCents === null)
    ? null
    : rows.reduce((n, r) => n + r.valueCents!, 0);
}
export function restoration(
  request: z.infer<typeof selection>,
  source: PortfolioVersion,
  current: PortfolioVersion
) {
  const before = current.input.accounts.find((a) => a.accountId === request.accountId);
  const after = source.input.accounts.find((a) => a.accountId === request.accountId);
  if (
    !before ||
    !after ||
    source.input.asOf !== current.input.asOf ||
    source.versionId !== request.source
  )
    throw Error('PORTFOLIO_RESTORE_SCOPE');
  const provenance = { ...selection.parse(request), replaced: current.versionId };
  const { input, anomalies } = inspectPortfolioInput({
    ...current.input,
    accounts: current.input.accounts.map((a) => (a === before ? after : a))
  });
  const stored = { ...input, correction: provenance };
  const sha = digest(stored);
  const diff = portfolioDiff(current, { versionId: 'portfolio:' + sha, input });
  const rows = diff.changes
    .filter((r) => r.rowId.startsWith(before.accountId + '/'))
    .map((r) => {
      const code = r.rowId.split('/')[1];
      const old = before.positions.find((p) => p.fundCode === code) ?? null;
      const restored = after.positions.find((p) => p.fundCode === code) ?? null;
      return {
        code,
        change: !old
          ? 'added'
          : !restored
            ? 'removed'
            : digest(old) === digest(restored)
              ? 'unchanged'
              : 'changed',
        before: old,
        after: restored,
        shareDelta: r.shareDelta,
        amountDeltaCents: r.totalDeltaCents
      };
    });
  const preview = {
    ...provenance,
    asOf: input.asOf,
    rows,
    cashBeforeCents: cash(before),
    cashAfterCents: cash(after),
    completeBefore: before.complete,
    completeAfter: after.complete,
    unknown: anomalies.filter(
      (a) => a.path === before.accountId || a.path.startsWith(before.accountId + '/')
    )
  };
  return { stored, sha, preview: { ...preview, preview: digest(preview) } };
}
