import type { IncomingMessage, ServerResponse } from 'node:http';
import { createOwnerPortfolioHttp } from '../../src/portfolio-ledger/owner-http.mts';
import {
  createOwnerPortfolioTool,
  readPrivatePortfolioJson
} from '../../src/portfolio-ledger/statement.mts';

declare const req: IncomingMessage;
declare const res: ServerResponse;
const route = createOwnerPortfolioHttp({
  origin: 'https://portfolio.example.invalid',
  snapshotFile: '/private/example.json',
  resolveSession: () => ({ kind: 'owner', portfolioAccess: true })
});
await route(req, res);

type Context = { identity: string };
const read = createOwnerPortfolioTool<Context>({
  authorize: (context) => (context.identity === 'owner' ? 'owner' : null),
  snapshotFile: '/private/example.json'
});
// @ts-expect-error Model input is not a request context.
await read({ role: 'owner' });
const json = await readPrivatePortfolioJson('/private/example.json');
// @ts-expect-error Arbitrary JSON must be validated before treating it as a statement.
void json.holdings;
