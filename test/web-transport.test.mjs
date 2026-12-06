import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireWebPage } from '../src/web-transport.mjs';
import {
  normalizeWebUrl,
  publicAddresses,
  webLimits,
  boundedRobotsText,
  normalizeRobotsOctets
} from '../src/web-policy.mjs';
import { extractWebText } from '../src/web-extraction.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';
const page = 'https://example.org/a',
  robot = 'https://example.org/robots.txt';
const routes = (body) => ({
  [robot]: { body: 'User-agent: *\nAllow: /' },
  [page]: { body: body ?? 'Original UTF-8 page.' }
});
const run = (extra = {}) => acquireWebPage({ url: page, allowedUrls: [page], ...extra });
for (const u of [
  'http://example.org/a',
  'https://u:p@example.org/a',
  'https://example.org/a#',
  'https://127.0.0.1/a',
  'https://[::1]/a',
  'https://example.org:8443/a',
  'https://example.org./a',
  'https://localhost/a',
  'https://example.org/a\\b'
])
  test('Web denies unadmitted URL form ' + u, () =>
    assert.throws(() => normalizeWebUrl(u), /WEB_URL_INVALID/)
  );
test('Web canonicalizes HTTPS host and requires bounded exact authority', async () => {
  assert.equal(normalizeWebUrl('https://EXAMPLE.org:443/a'), 'https://example.org/a');
  await assert.rejects(run({ allowedUrls: ['https://example.org/b'] }), /WEB_URL_NOT_ADMITTED/);
  assert.throws(() => webLimits({ timeoutMs: 999999 }), /WEB_LIMIT_INVALID/);
});
for (const address of [
  '127.0.0.1',
  '10.1.2.3',
  '169.254.169.254',
  '100.64.1.2',
  '192.0.2.1',
  '224.0.0.1',
  '::1',
  'fc00::1',
  'fe80::1',
  '::ffff:93.184.216.34'
])
  test('Web rejects private/special address ' + address, () =>
    assert.throws(
      () => publicAddresses([{ address, family: address.includes(':') ? 6 : 4 }]),
      /WEB_ADDRESS_NOT_PUBLIC/
    )
  );
test('Web rejects mixed public/private DNS answers before any HTTP', async (t) => {
  const m = mockWebNetwork(t, {
    addresses: [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 }
    ]
  });
  await assert.rejects(
    run(),
    (e) =>
      e.code === 'WEB_ADDRESS_NOT_PUBLIC' &&
      e.requestCount === 0 &&
      e.dispatchState === 'not-dispatched'
  );
  assert.equal(m.calls.length, 0);
});
test('Web original production path pins IP, TLS hostname, identity encoding and no credentials', async (t) => {
  const m = mockWebNetwork(t, { routes: routes() });
  const r = await run();
  assert.deepEqual(r.pages, ['Original UTF-8 page.']);
  assert.equal(r.originalMediaType, 'text/plain');
  assert.equal(r.requestCount, 2);
  assert.equal(r.robots[0].status, 200);
  for (const c of m.calls) {
    assert.equal(c.options.rejectUnauthorized, true);
    assert.equal(c.options.agent, false);
    assert.equal(c.options.servername, 'example.org');
    assert.equal(c.options.headers['Accept-Encoding'], 'identity');
    assert.equal(c.options.headers.Authorization, undefined);
    assert.equal(c.options.headers.Cookie, undefined);
    c.options.lookup('example.org', { all: true }, (e, v) =>
      assert.deepEqual(v, [{ address: '93.184.216.34', family: 4 }])
    );
  }
});
test('Web follows only explicitly admitted redirect and rechecks target robots/DNS', async (t) => {
  const next = 'https://other.example/b';
  const m = mockWebNetwork(t, {
    routes: {
      ...routes(),
      [page]: { status: 302, headers: { location: next } },
      'https://other.example/robots.txt': { status: 404 },
      [next]: { body: 'Second page.' }
    }
  });
  const r = await run({ allowedUrls: [page, next] });
  assert.equal(r.finalUrl, next);
  assert.equal(r.redirects.length, 1);
  assert.equal(r.robots.length, 2);
  assert.equal(m.calls.length, 4);
  assert.deepEqual(m.lookups, ['example.org', 'example.org', 'other.example', 'other.example']);
});
test('Web redirect cannot expand selected authority', async (t) => {
  const m = mockWebNetwork(t, {
    routes: {
      ...routes(),
      [page]: { status: 302, headers: { location: 'https://other.example/b' } }
    }
  });
  await assert.rejects(run(), /WEB_REDIRECT_NOT_ADMITTED/);
  assert.equal(m.calls.length, 2);
});
test('Web robots access refusal prevents page dispatch', async (t) => {
  const m = mockWebNetwork(t, { routes: { [robot]: { status: 403 } } });
  await assert.rejects(run(), (e) => e.code === 'WEB_ACCESS_DENIED' && e.httpStatus === 403);
  assert.equal(m.calls.length, 1);
});
test('Web robots disallow and wildcard matching are enforced', async (t) => {
  const m = mockWebNetwork(t, { routes: { [robot]: { body: 'User-agent: *\nDisallow: /a*' } } });
  await assert.rejects(run(), /WEB_ROBOTS_DISALLOWED/);
  assert.equal(m.calls.length, 1);
});
test('Web robots percent-encoded unreserved and reserved octets stay distinct', () => {
  assert.equal(normalizeRobotsOctets('/%7e/%2f/中'), ' /~/%2F/%E4%B8%AD'.trim());
  assert.equal(boundedRobotsText('User-agent: *\nDisallow: /%7e'), 'User-agent: *\ndisallow: /~');
});
test('Web robots matches unreserved decoded page path', async (t) => {
  const target = 'https://example.org/%7Ea';
  const m = mockWebNetwork(t, { routes: { [robot]: { body: 'User-agent: *\nDisallow: /~a' } } });
  await assert.rejects(
    acquireWebPage({ url: target, allowedUrls: [target] }),
    /WEB_ROBOTS_DISALLOWED/
  );
  assert.equal(m.calls.length, 1);
});
test('Web robots pre-expansion guard rejects tiny 32-agent x 32-rule multiplier before page', async (t) => {
  const body =
    Array(32).fill('User-agent: *').join('\n') +
    '\n' +
    Array(32).fill('Disallow: /not-matching').join('\n');
  const m = mockWebNetwork(t, { routes: { [robot]: { body } } });
  await assert.rejects(run(), /WEB_ROBOTS_WORK_LIMIT/);
  assert.equal(m.calls.length, 1);
});
test('Web robots cumulative work cannot reset through groups', () =>
  assert.throws(
    () =>
      boundedRobotsText(
        Array(100)
          .fill('User-agent: *\nDisallow: /' + 'a'.repeat(100))
          .join('\n')
      ),
    /WEB_ROBOTS_WORK_LIMIT/
  ));
test('Web unsupported crawl delay conservatively refuses instead of ignoring', async (t) => {
  const m = mockWebNetwork(t, {
    routes: { [robot]: { body: 'User-agent: *\nCrawl-delay: 5\nAllow: /' } }
  });
  await assert.rejects(run(), /WEB_ROBOTS_DELAY_UNSUPPORTED/);
  assert.equal(m.calls.length, 1);
});
test('Web byte bounds apply to streamed chunks without content-length', async (t) => {
  const m = mockWebNetwork(t, {
    routes: { ...routes(), [page]: { chunks: [Buffer.alloc(70), Buffer.alloc(70)] } }
  });
  await assert.rejects(run({ limits: { bodyBytes: 100 } }), /WEB_BODY_LIMIT/);
  assert.equal(m.requests.at(-1).destroyed, true);
});
test('Web content encoding and XML are not silently decoded as supported HTML', async (t) => {
  mockWebNetwork(t, {
    routes: {
      ...routes(),
      [page]: { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' }, body: 'bad' }
    }
  });
  await assert.rejects(run(), /WEB_CONTENT_ENCODING/);
  assert.throws(
    () => extractWebText(Buffer.from('<p>x</p>'), 'application/xhtml+xml'),
    /WEB_CONTENT_TYPE/
  );
});
test('Web cancellation tears down the owned request and keeps unknown outcome', async (t) => {
  const m = mockWebNetwork(t, { routes: { [robot]: { hang: true } } }),
    c = new AbortController();
  const pending = run({ signal: c.signal });
  await new Promise((r) => setImmediate(r));
  c.abort();
  await assert.rejects(
    pending,
    (e) =>
      e.code === 'WEB_CANCELLED' &&
      e.requestCount === 1 &&
      e.responseCount === 0 &&
      e.dispatchState === 'outcome-unknown' &&
      e.automaticReplayAllowed === false
  );
  assert.equal(m.requests[0].destroyed, true);
});
test('Web rate limit is a terminal response, no retry or other route', async (t) => {
  const m = mockWebNetwork(t, { routes: { [robot]: { status: 429 } } });
  await assert.rejects(run(), (e) => e.code === 'WEB_RATE_LIMITED' && e.requestCount === 1);
  assert.equal(m.calls.length, 1);
});
test('Web inert HTML extraction never fetches linked resources or executes scripts', async (t) => {
  const m = mockWebNetwork(t, {
    routes: {
      ...routes(),
      [page]: {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<!doctype html><title>Omitted</title><script>throw Error("must not run")</script><main><h1>Original</h1><p>A &amp; B</p><img src="https://other.example/track"><iframe src="https://other.example/frame"></iframe></main>'
      }
    }
  });
  const r = await run();
  assert.equal(m.calls.length, 2);
  assert.equal(r.text, 'Original\n\nA & B');
  assert.equal(r.extraction.profile, 'static-html-parse5@8.1.0-json-pages@3');
  assert.equal(r.extraction.visualInspection, 'not-performed');
  assert.ok(r.body.includes(Buffer.from('<script>')));
});
test('Web extraction enforces UTF8 and codepoint-safe page boundaries', () => {
  assert.throws(() => extractWebText(Buffer.from([0xff]), 'text/plain'), /WEB_INVALID_UTF8/);
  const r = extractWebText(Buffer.from('中'.repeat(22000)), 'text/plain');
  assert.equal(r.pages.join(''), '中'.repeat(22000));
  assert.ok(r.pages.every((p) => p.isWellFormed() && Buffer.byteLength(p) <= 131072));
  assert.throws(
    () => extractWebText(Buffer.from('abc'), 'text/plain; charset=latin1'),
    /WEB_CONTENT_TYPE/
  );
});
test('Web DNS errors remain pre-dispatch and are not retried', async (t) => {
  const m = mockWebNetwork(t, { lookupError: new Error('SYNTHETIC_DNS') });
  await assert.rejects(run(), (e) => e.code === 'WEB_DNS_UNAVAILABLE' && e.requestCount === 0);
  assert.equal(m.lookups.length, 1);
});
test('Web pre-aborted selection performs no DNS or requests', async (t) => {
  const m = mockWebNetwork(t),
    c = new AbortController();
  c.abort();
  await assert.rejects(
    run({ signal: c.signal }),
    (e) => e.code === 'WEB_CANCELLED' && e.requestCount === 0
  );
  assert.equal(m.lookups.length, 0);
});
test('Web total bytes count robots and page together', async (t) => {
  mockWebNetwork(t, { routes: routes('a'.repeat(100)) });
  await assert.rejects(run({ limits: { totalBytes: 110 } }), /WEB_BODY_LIMIT/);
});
test('Web request budget includes robots and never dispatches excess', async (t) => {
  const m = mockWebNetwork(t, { routes: routes() });
  await assert.rejects(run({ limits: { requests: 1 } }), /WEB_REQUEST_LIMIT/);
  assert.equal(m.calls.length, 1);
});
test('Web refuses off-origin robots redirect without alternate route', async (t) => {
  const m = mockWebNetwork(t, {
    routes: { [robot]: { status: 302, headers: { location: 'https://other.example/robots.txt' } } }
  });
  await assert.rejects(run(), /WEB_ROBOTS_REDIRECT/);
  assert.equal(m.calls.length, 1);
});
test('Web premature response keeps failure and no replay', async (t) => {
  const m = mockWebNetwork(t, {
    routes: { ...routes(), [page]: { body: 'partial', abort: true } }
  });
  await assert.rejects(
    run(),
    (e) => e.code === 'WEB_HTTP_INTERRUPTED' && e.automaticReplayAllowed === false
  );
  assert.equal(m.calls.length, 2);
});
test('Web bounded HTML profile rejects incompatible meta encoding and nodes', () => {
  assert.throws(
    () => extractWebText(Buffer.from('<meta charset="windows-1252"><p>x</p>'), 'text/html'),
    /WEB_CONTENT_ENCODING/
  );
  assert.throws(
    () => extractWebText(Buffer.from('<p>x</p>'), 'text/html', { limits: { nodes: 2 } }),
    /WEB_EXTRACTION_WORK_LIMIT/
  );
});
test('Web same-product groups merge and equal rule allow wins', async (t) => {
  mockWebNetwork(t, {
    routes: {
      ...routes(),
      [robot]: {
        body: 'User-agent: OpenETFResearch\nDisallow: /a\nUser-agent: OpenETFResearch\nAllow: /a'
      }
    }
  });
  assert.equal((await run()).text, 'Original UTF-8 page.');
});

for (const [tag, count] of [
  ['div', 40000],
  ['span', 35000],
  ['template', 21000]
])
  test('Web rejects deeply nested ' + tag + ' during parse construction', () => {
    const body = Buffer.from(('<' + tag + '>').repeat(count) + 'x');
    assert.ok(body.length <= 262144);
    assert.throws(
      () => extractWebText(body, 'text/html'),
      (e) => e.code === 'WEB_EXTRACTION_DEPTH_LIMIT'
    );
  });
test('Web parser accounts for template fragment depth and retains shallow static text', () => {
  assert.throws(
    () => extractWebText(Buffer.from('<template>'.repeat(100) + 'x'), 'text/html'),
    (e) => e.code === 'WEB_EXTRACTION_DEPTH_LIMIT'
  );
  assert.equal(
    extractWebText(
      Buffer.from(
        '<div>'.repeat(20) + 'visible' + '</div>'.repeat(20) + '<template>hidden</template>'
      ),
      'text/html'
    ).text,
    'visible'
  );
});
test('Web parser counts text/comment construction before postparse traversal', () => {
  assert.throws(
    () =>
      extractWebText(Buffer.from('<p>x<!--c--><b>y</b></p>'), 'text/html', {
        limits: { nodes: 6 }
      }),
    (e) => e.code === 'WEB_EXTRACTION_WORK_LIMIT'
  );
});
test('Web parser bounds cumulative malformed-tree repair work', () => {
  assert.throws(
    () => extractWebText(Buffer.from('<b><i>'.repeat(10000) + 'x'), 'text/html'),
    (e) => ['WEB_EXTRACTION_DEPTH_LIMIT', 'WEB_EXTRACTION_WORK_LIMIT'].includes(e.code)
  );
});
