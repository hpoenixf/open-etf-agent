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

// Host context is not a tool argument. Confirmation binds both the draft and
// the reviewed digest; a query never supplies a path, role or writer.
import { createPortfolioLedger } from '../../src/portfolio-ledger/store.mts';
import { createPortfolioConversationTool } from '../../src/portfolio-ledger/query.mts';

type Context = { subject: string };
declare const ledger: ReturnType<typeof createPortfolioLedger<Context>>;
declare const context: Context;

const query = createPortfolioConversationTool({ ledger });
query.execute(context, { question: 'history' });
// @ts-expect-error Caller-selected owner is not part of the query shape.
query.execute(context, { question: 'history', ownerId: 'other' });
// @ts-expect-error The tool preserves the host's typed authorization context.
query.execute({ role: 'owner' }, { question: 'history' });
// @ts-expect-error A draft cannot be confirmed without its review digest.
ledger.confirm(context, { draftId: 'draft', inputSha256: 'digest' });
// @ts-expect-error An immutable version selector and a date are mutually exclusive.
ledger.overview(context, { asOf: '2030-01-31', versionId: 'v' });
const overview = await ledger.overview(context);
if (overview.status === 'available') {
  const cents: number = overview.reconciliation.knownTotalCents;
  void cents;
} else {
  // @ts-expect-error Denied and empty responses do not carry portfolio rows.
  void overview.rows;
}
