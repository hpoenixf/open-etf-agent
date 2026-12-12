import type { PortfolioInput, PortfolioPosition } from '../../src/portfolio-ledger/model.mts';
import {
  inspectPortfolioInput,
  portfolioDiff,
  portfolioLookThrough,
  roundRatio
} from '../../src/portfolio-ledger/model.mts';

// Run by tsc only. No account data, storage or model is required.
declare const raw: unknown;
const input: PortfolioInput = inspectPortfolioInput(raw).input;
const row: PortfolioPosition = input.accounts[0].positions[0];
// @ts-expect-error A missing NAV must not silently become a decimal value.
const nav: string = row.nav;
// @ts-expect-error Amounts in cents may be missing in partial statements.
const cents: number = row.valueCents;
// @ts-expect-error Fixed-point arithmetic accepts bigint, not floating-point amounts.
roundRatio(0.1, 2n);
// @ts-expect-error A diff must identify both source versions.
portfolioDiff({ input }, { input, versionId: 'b' });
// @ts-expect-error No unreviewed exposure dimensions.
portfolioLookThrough(input, 'a', [], 'country');
const view = portfolioLookThrough(input, 'a', [], 'industry');
if (view.status !== 'unavailable') {
  const coverage: number = view.coverage.mappedBps;
  const weight: number = view.exposures[0].weightBps;
  void [coverage, weight];
}
void [nav, cents];
