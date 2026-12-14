import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createServer } from 'node:http';
import { createOwnerPortfolioHttp } from '../src/portfolio-ledger/owner-http.mts';

const route = '/api/owner/portfolio/overview',
  origin = 'https://owner.example.invalid';
test('owner HTTP reads only protected aggregates; guests and forged roles never receive them', async (t) => {
  const dir = await mkdtemp(resolve('.owner-http-')),
    path = join(dir, 'test.json');
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 'fund-valuation-statement@1',
      asOf: '2030-01-01',
      currency: 'CNY',
      declaredTotalCents: 5,
      holdings: [
        { bucket: 'equity', fundCode: '000123', valueCents: 4, navDate: '2030-01-01' },
        { bucket: 'cash', fundCode: '000456', valueCents: 1, navDate: '2029-12-31' }
      ]
    }),
    { mode: 0o600 }
  );
  let auth = 0;
  const handler = createOwnerPortfolioHttp({
    resolveSession: (req) => {
      auth++;
      if (req.headers.cookie === 'synthetic=owner') return { kind: 'owner', portfolioAccess: true };
      if (req.headers.cookie === 'synthetic=other')
        return { kind: 'owner', portfolioAccess: false };
      if (req.headers.cookie === 'synthetic=guest') return { kind: 'guest', portfolioAccess: true };
      return null;
    },
    snapshotFile: path,
    origin,
    now: () => Date.parse('2030-01-02')
  });
  const server = createServer((req, res) =>
    handler(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    })
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const get = (opts, path = route) =>
    fetch('http://127.0.0.1:' + server.address().port + path, opts);
  for (const [options, path, code] of [
    [
      { headers: { cookie: 'synthetic=owner', origin: 'https://other.example.invalid' } },
      route,
      403
    ],
    [{ headers: { cookie: 'synthetic=owner', 'sec-fetch-site': 'same-site' } }, route, 403],
    [{ method: 'POST', headers: { cookie: 'synthetic=owner' } }, route, 405],
    [{ headers: { cookie: 'synthetic=owner' } }, route + '?file=anything', 400],
    [{}, '/api/elsewhere', 404]
  ])
    assert.equal((await get(options, path)).status, code);
  assert.equal(auth, 0);
  for (const cookie of [undefined, 'synthetic=guest', 'synthetic=other']) {
    const r = await get({ headers: { ...(cookie ? { cookie } : {}), 'x-owner-role': 'owner' } });
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { status: 'denied' });
  }
  const r = await get({ headers: { cookie: 'synthetic=owner', origin } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store, private');
  const body = await r.text();
  assert.ok(!/000123|000456|valueCents|declaredTotalCents/.test(body));
  assert.deepEqual(JSON.parse(body).buckets, [
    { id: 'cash', actualBps: 2000 },
    { id: 'equity', actualBps: 8000 }
  ]);
  await rm(path);
  const unavailable = await get({ headers: { cookie: 'synthetic=owner' } });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: 'unavailable' });
});
