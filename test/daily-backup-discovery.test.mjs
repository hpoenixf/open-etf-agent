import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailyBackupDiscovery } from '../src/schedule/backup-discovery.mts';
import { createTavilyBackupSearch } from '../src/schedule/tavily-discovery.mts';

const window = {
  start: '2026-12-16T09:30:00+08:00',
  end: '2026-12-17T08:30:00+08:00',
  endInclusive: true
};
const input = {
  topic: 'us-macro',
  window,
  officialLookupSettled: true,
  qualifyingSourceCount: 0,
  failedFirstReads: 2,
  remainingMs: 1000
};
const authorization = {
  watchAllowsBackup: true,
  effectiveAccountTermsPermitDiscovery: true,
  maxSearchCredits: 1
};
const allowed = { ...authorization, effectiveAccountTermsPermitExcerpt: true };
const fed = 'https://www.federalreserve.gov/newsevents/pressreleases/notice.htm';
const treasury = 'https://home.treasury.gov/news/press-releases/notice';
const date = 'Wed, 16 Dec 2026 20:00:00 GMT';
const iso = '2026-12-16T20:00:00.000Z';
const key = 'fixture-not-a-real-key';
const secret = 'untrusted-provider-packet-marker';
const response = (results) =>
  Response.json({
    results,
    answer: secret,
    request_id: secret,
    usage: { credits: 1 }
  });
const hit = (url = fed, extra) => ({
  url,
  published_date: date,
  title: secret,
  content: secret,
  raw_content: secret,
  score: 1,
  ...extra
});
function fixture(fetchImpl, auth = authorization, reviewExcerpt) {
  return createDailyBackupDiscovery({
    authorization: auth,
    reviewExcerpt,
    search: createTavilyBackupSearch({ existingKey: key, fetchImpl })
  });
}

test('backup is disabled without an explicit existing key, Watch approval, terms and one-credit grant', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return response([hit()]);
  };
  const configured = createTavilyBackupSearch({ existingKey: key, fetchImpl });
  for (const options of [
    {},
    { search: configured },
    { authorization },
    { search: configured, authorization: { ...authorization, watchAllowsBackup: false } },
    {
      search: configured,
      authorization: { ...authorization, effectiveAccountTermsPermitDiscovery: false }
    },
    { search: configured, authorization: { ...authorization, maxSearchCredits: 0 } },
    {
      search: createTavilyBackupSearch({ existingKey: 'invalid\r\nkey', fetchImpl }),
      authorization
    }
  ]) {
    assert.deepEqual(await createDailyBackupDiscovery(options)(input), {
      status: 'disabled',
      candidates: []
    });
  }
  assert.equal(calls, 0);
});

test('skip healthy, not-yet-settled or unconfigured topics without using a search', async () => {
  let calls = 0;
  const run = fixture(async () => {
    calls++;
    return response([hit()]);
  });
  for (const state of [
    { qualifyingSourceCount: 1 },
    { failedFirstReads: 0 },
    { officialLookupSettled: false },
    { remainingMs: 0 },
    { window: { ...window, start: '2026-02-31T00:00:00Z' } },
    { window: { ...window, start: '2026-12-16' } },
    { excludedPublishers: ['federal-reserve', 'bls', 'bea', 'us-treasury'] },
    { topic: 'some private Watch sentence', ownerProfile: secret },
    { signal: AbortSignal.abort() }
  ]) {
    assert.equal((await run({ ...input, ...state })).status, 'not-needed');
  }
  assert.equal(calls, 0);
  assert.equal((await run(input)).status, 'complete');
  assert.equal(calls, 1);
});

test('Tavily posts a bounded fixed-publisher public query and exposes only a pointer by default', async () => {
  let calls = 0;
  let reviewed = 0;
  const run = fixture(
    async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.tavily.com/search');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.authorization, 'Bearer ' + key);
      assert.equal(options.signal.aborted, false);
      const body = JSON.parse(options.body);
      assert.match(body.query, /Federal Reserve, Treasury/);
      assert.ok(!options.body.includes(secret));
      assert.ok(!options.body.includes(key));
      assert.equal(body.search_depth, 'basic');
      assert.equal(body.auto_parameters, false);
      assert.equal(body.max_results, 3);
      assert.equal(body.start_date, '2026-12-16');
      assert.equal(body.end_date, '2026-12-18');
      assert.equal(body.include_answer, false);
      assert.equal(body.include_raw_content, false);
      assert.equal(body.include_images, false);
      assert.equal(body.include_domains_mode, 'restrict');
      assert.ok(body.include_domains.includes('www.federalreserve.gov'));
      return response([hit(fed + '?utm_source=ignored&utm_campaign=ignored#heading')]);
    },
    authorization,
    () => {
      reviewed++;
    }
  );
  const result = await run({ ...input, previousReport: secret, positions: [{ symbol: secret }] });
  assert.deepEqual(result, {
    status: 'complete',
    candidates: [
      {
        kind: 'discovery-only',
        publisher: 'federal-reserve',
        url: fed,
        estimatedPublishedOrUpdatedAt: iso
      }
    ]
  });
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(reviewed, 0);
  assert.equal((await run(input)).status, 'exhausted');
  assert.equal(calls, 1);
});

test('ignore stale or unpublished-at-cutoff estimates, previously attempted URLs, and syndicated duplicates', async () => {
  const run = fixture(async () =>
    response([
      hit(fed + '?utm_source=copy'),
      hit('https://www.bea.gov/news/older-release', { published_date: '2026-12-15T00:00:00Z' }),
      hit('https://wire.example/copy')
    ])
  );
  assert.deepEqual(await run({ ...input, seenUrls: [fed] }), {
    status: 'complete',
    candidates: []
  });
  const next = fixture(async () =>
    response([
      hit('https://www.bea.gov/news/after-freeze', { published_date: '2026-12-17T00:30:01Z' }),
      hit('https://www.bls.gov/news.release/recent.htm', { published_date: null }),
      hit(treasury + '?session=must-not-leak')
    ])
  );
  assert.deepEqual((await next(input)).candidates, [
    {
      kind: 'discovery-only',
      publisher: 'bls',
      url: 'https://www.bls.gov/news.release/recent.htm'
    }
  ]);
  const primary = fixture(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.ok(!payload.include_domains.includes('www.federalreserve.gov'));
    assert.ok(payload.include_domains.includes('home.treasury.gov'));
    return response([hit(fed), hit(treasury)]);
  });
  assert.deepEqual(
    (await primary({ ...input, excludedPublishers: ['federal-reserve'] })).candidates.map(
      (c) => c.url
    ),
    [treasury]
  );
});

test('one attributed dated summary can support a low-stakes fact without implying a full read', async () => {
  const excerpt = 'The Federal Reserve announced an open public meeting. '.repeat(11);
  const fact = 'The Federal Reserve announced an open public meeting.';
  const run = fixture(
    async () => response([hit(fed, { content: excerpt }), hit(treasury, { content: excerpt })]),
    allowed,
    (row) => {
      assert.ok(row.url === fed || row.url === treasury);
      assert.equal(row.transientExcerpt, excerpt.trim());
      return {
        rights: 'publisher-permitted',
        support: 'direct-low-stakes',
        publishedAt: '2026-12-16T15:00:00-05:00',
        fact,
        disclosureId: 'event:public-meeting-20261216'
      };
    }
  );
  assert.deepEqual((await run(input)).candidates, [
    { kind: 'provider-excerpt', publisher: 'federal-reserve', url: fed, publishedAt: iso, fact }
  ]);
});

test('missing first-party publication date, rights, disputed or exact facts cannot be admitted by provider date', async () => {
  const base = {
    rights: 'publisher-permitted',
    support: 'direct-low-stakes',
    publishedAt: iso,
    fact: 'A meeting was announced.'
  };
  for (const review of [
    () => ({ ...base, rights: 'not-permitted' }),
    () => ({ ...base, support: 'disputed' }),
    () => ({ ...base, support: 'exact-or-high-impact', fact: 'Exposure fell by 42%.' }),
    () => ({ ...base, publishedAt: '2026-12-16' }),
    () => ({ ...base, publishedAt: '2026-12-16T20:00:00' }),
    () => {
      throw new Error(secret);
    }
  ]) {
    const run = fixture(async () => response([hit()]), allowed, review);
    const result = await run(input);
    assert.equal(result.candidates[0].kind, 'discovery-only');
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  // Even an in-window provider estimate cannot rescue a verified late original.
  const late = fixture(
    async () => response([hit()]),
    allowed,
    () => ({
      ...base,
      publishedAt: '2026-12-17T00:30:01Z'
    })
  );
  assert.deepEqual((await late(input)).candidates, []);
  const exactFreeze = fixture(
    async () => response([hit()]),
    allowed,
    () => ({
      ...base,
      publishedAt: '2026-12-17T00:30:00Z'
    })
  );
  assert.deepEqual(
    (await exactFreeze({ ...input, window: { ...window, endInclusive: false } })).candidates,
    []
  );
});

test('dedupes multiple mentions of the same normalized original across results', async () => {
  const result = await fixture(async () =>
    response([
      hit(fed + '?utm_source=one'),
      hit(fed.replace('www.', '') + '?utm_source=two#section'),
      hit(fed)
    ])
  )(input);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].url, fed);
});

test('rate limits, unauthorized response, redirects, malformed or oversized envelopes do not leak or retry', async () => {
  for (const build of [
    () => new Response(secret, { status: 429 }),
    () => new Response(secret, { status: 401 }),
    () => new Response(secret, { status: 302, headers: { location: 'https://example.invalid/' } }),
    () => new Response(secret, { headers: { 'content-type': 'application/json' } }),
    () => Response.json({ results: null, error: secret }),
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('a'.repeat(65537)));
            c.close();
          }
        }),
        { headers: { 'content-type': 'application/json' } }
      ),
    () => {
      throw new Error(secret);
    }
  ]) {
    let calls = 0;
    const run = fixture(async () => {
      calls++;
      return build();
    });
    assert.deepEqual(await run(input), { status: 'unavailable', candidates: [] });
    assert.deepEqual(await run(input), { status: 'exhausted', candidates: [] });
    assert.equal(calls, 1);
  }
});

test(
  'deadline and concurrent checks cannot retry a possibly sent request',
  { timeout: 2000 },
  async () => {
    let calls = 0;
    let signal;
    const run = fixture(async (_url, options) => {
      calls++;
      signal = options.signal;
      return new Promise(() => {});
    });
    const running = run({ ...input, remainingMs: 25 });
    assert.equal((await run(input)).status, 'exhausted');
    assert.deepEqual(await running, { status: 'unavailable', candidates: [] });
    assert.equal(signal.aborted, true);
    assert.equal(calls, 1);
  }
);
