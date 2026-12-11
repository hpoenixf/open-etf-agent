import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calendarDays,
  refreshOwnerRecap,
  projectOwnerRecap
} from '../src/recent-context/daily.mts';

const scope = { workspaceId: 'fixture-space', ownerId: 'fixture-owner' };
const route = 'fixture-private';
const zone = 'Asia/Shanghai';
const now = Date.parse('2026-12-11T17:00:00Z'); // Saturday 01:00 locally.
const dates = calendarDays(now, zone);
function row(id, at, text, extra = {}) {
  return {
    ...scope,
    id,
    at,
    text,
    visible: true,
    kind: 'owner-chat',
    temporary: false,
    role: 'user',
    ...extra
  };
}
const entry = (bound, items, state = 'produced', privacyEpoch = 'e1') => ({
  bound,
  items,
  state,
  privacyEpoch
});
const item = (id, text, kind = 'decision', continuing = false) => ({
  text,
  kind,
  continuing,
  sourceIds: [id]
});
function fixture() {
  const entries = new Map();
  const claims = new Map();
  const tag = (s, d) => JSON.stringify([s.workspaceId, s.ownerId, d]);
  const state = { all: [], requests: [], reads: [], epoch: 'e1', zone };
  const host = {
    async authorize(s, _, currentRoute) {
      return {
        ...s,
        role: 'owner',
        temporary: false,
        privateScope: true,
        routeId: currentRoute,
        privacyEpoch: state.epoch,
        zone: state.zone
      };
    },
    async originals(s, q) {
      state.reads.push(q);
      return state.all.filter(
        (r) =>
          r.ownerId === s.ownerId &&
          r.workspaceId === s.workspaceId &&
          r.visible &&
          r.kind === 'owner-chat' &&
          !r.temporary &&
          ['user', 'assistant'].includes(r.role) &&
          !q.excludeIds.includes(r.id) &&
          r.at >= q.bound.startAt &&
          r.at < q.bound.endAt &&
          r.at <= q.throughInclusive
      );
    },
    fits() {
      return true;
    },
    async summarize(q) {
      state.requests.push(q);
      return [
        {
          kind: 'decision',
          text: 'synthetic decision',
          continuing: true,
          refs: [0]
        }
      ];
    },
    store: {
      async claim(s, c) {
        const id = tag(s, c.bound.date);
        if (entries.has(id)) return false;
        claims.set(id, c.token);
        entries.set(id, entry(c.bound, [], 'pending', c.privacyEpoch));
        return true;
      },
      async finish(s, c, status, items) {
        const id = tag(s, c.bound.date);
        const old = entries.get(id);
        if (
          old?.state !== 'pending' ||
          old.privacyEpoch !== c.privacyEpoch ||
          claims.get(id) !== c.token
        )
          return false;
        entries.set(id, entry(c.bound, items, status, c.privacyEpoch));
        return true;
      },
      async read(s, dates) {
        return dates.map((d) => entries.get(tag(s, d))).filter(Boolean);
      },
      async prune(s, keepFrom) {
        for (const [key, v] of entries) {
          if (key === tag(s, v.bound.date) && v.bound.date < keepFrom)
            entries.set(key, { ...v, state: 'expired', items: [] });
        }
      },
      async invalidate(s, epoch) {
        for (const [key, v] of entries) {
          if (key === tag(s, v.bound.date) && v.privacyEpoch === epoch)
            entries.set(key, { ...v, state: 'invalidated', items: [] });
        }
      }
    }
  };
  return { state, host, seed: (e) => entries.set(tag(scope, e.bound.date), e) };
}
const project = (h, ids = [], when = now, purpose = 'normal-chat') =>
  projectOwnerRecap(h, scope, purpose, route, when, ids);
const tick = (h, when = now) => refreshOwnerRecap(h, scope, route, when);

test('owner-local midnight, DST 23/25-hour days, and skipped civil date', () => {
  assert.equal(dates[0].date, '2026-12-12');
  assert.equal(new Date(dates[0].startAt).toISOString(), '2026-12-11T16:00:00.000Z');
  const spring = calendarDays(Date.parse('2026-03-09T15:00:00Z'), 'America/New_York')[1];
  const fall = calendarDays(Date.parse('2026-11-02T15:00:00Z'), 'America/New_York')[1];
  assert.equal((spring.endAt - spring.startAt) / 3600000, 23);
  assert.equal((fall.endAt - fall.startAt) / 3600000, 25);
  const skipped = calendarDays(Date.parse('2011-12-30T13:00:00Z'), 'Pacific/Apia')[1];
  assert.equal(skipped.date, '2011-12-30');
  assert.equal(skipped.startAt, skipped.endAt);
});

test('more than 50 ordinary same-day messages are sent verbatim when they fit; no duplicate, foreign or unsafe source', async () => {
  const { host, state } = fixture();
  const long = '\n  原样长文本😀\r\n'.repeat(1100);
  state.all = [
    row('yesterday', dates[0].startAt - 1, 'never this raw text'),
    row('thread', dates[0].startAt, 'already in active thread'),
    ...Array.from({ length: 51 }, (_, i) =>
      row('today-' + i, dates[0].startAt + 1 + i, i === 1 ? long : ' ' + i)
    ),
    row('guest', now - 10, 'guest', { kind: 'guest' }),
    row('temp', now - 9, 'temp', { temporary: true }),
    row('early', now - 8, 'early', { kind: 'scheduled-report' }),
    row('late', now - 7, 'late', { kind: 'scheduled-report' }),
    row('system', now - 6, 'system', { role: 'system' }),
    row('tool', now - 5, 'tool', { role: 'tool' }),
    row('deleted', now - 4, 'deleted', { visible: false }),
    row('other', now - 3, 'other', { ownerId: 'other' }),
    row('future', now + 1, 'not yet')
  ];
  const result = await project(host, ['thread']);
  assert.equal(result.context.today.messages.length, 51);
  assert.equal(result.context.today.messages[1].text, long);
  assert.equal(result.context.today.messages[0].text, ' 0');
  assert.equal(result.context.prior.length, 0);
  assert.equal(result.gaps[0].reason, 'not-produced');
  assert.equal(state.requests.length, 0);
  assert.deepEqual(result.context.grants, []);
});

test('deterministic composition: two completed recent days in full, four older continuing items only, shared transcript refs excluded', async () => {
  const { host, state, seed } = fixture();
  for (let age = 1; age <= 6; age++) {
    seed(
      entry(dates[age], [
        item('ongoing-' + age, 'ongoing' + age, 'open-project', true),
        item('active-decision', 'duplicate' + age),
        item('progress-' + age, 'progress' + age, 'progress')
      ])
    );
  }
  const { context, gaps } = await project(
    host,
    ['active-decision'],
    now,
    'recommendation-generation'
  );
  assert.deepEqual(
    context.prior.map((v) => v.date),
    dates
      .slice(1)
      .reverse()
      .map((d) => d.date)
  );
  assert.deepEqual(
    context.prior.map((v) => v.items.map((i) => i.text)),
    [
      ['ongoing6'],
      ['ongoing5'],
      ['ongoing4'],
      ['ongoing3'],
      ['ongoing2', 'progress2'],
      ['ongoing1', 'progress1']
    ]
  );
  assert.deepEqual(gaps, []);
  assert.equal(state.requests.length, 0);
});

test('route fit checks the complete candidate, excludes today explicitly with no fallback or truncation', async () => {
  const { host, state, seed } = fixture();
  seed(entry(dates[1], [item('prior', 'real yesterday capsule')]));
  const raw = '大'.repeat(3000);
  state.all = [row('large', now - 1, raw)];
  const fits = [];
  host.fits = (_, q) => {
    fits.push(q);
    return q.today.messages.length === 0;
  };
  const { context, gaps } = await project(host);
  assert.equal(fits[0].today.messages[0].text, raw);
  assert.equal(context.today.messages.length, 0);
  assert.equal(context.prior[0].items[0].text, 'real yesterday capsule');
  assert.deepEqual(gaps[0], {
    date: dates[0].date,
    reason: 'context-window-exceeded'
  });
  assert.equal(state.requests.length, 0);
});

test('rollover uses yesterday originals once and then only its capsule; repeated ticks catch up at most one previous day', async () => {
  const { host, state } = fixture();
  state.all = [
    row('stale', dates[3].startAt, 'past allowed catch-up'),
    row('older', dates[2].startAt, 'bounded catch-up'),
    row('yesterday', dates[1].endAt - 1, 'close of date\n'),
    row('today', dates[0].startAt, 'start of date')
  ];
  assert.equal(await tick(host), 'produced');
  assert.deepEqual(state.requests[0].segments, [{ id: 0, role: 'user', text: 'close of date\n' }]);
  assert.equal(state.requests[0].allowFallback, false);
  assert.deepEqual(state.requests[0].tools, []);
  const result = await project(host);
  assert.deepEqual(
    result.context.today.messages.map((r) => r.text),
    ['start of date']
  );
  assert.equal(result.context.prior[0].items[0].text, 'synthetic decision');
  assert.doesNotMatch(JSON.stringify(result), /close of date/);
  assert.equal(await tick(host), 'produced');
  assert.equal(state.requests[1].segments[0].text, 'bounded catch-up');
  assert.equal(await tick(host), 'up-to-date-or-pending');
  assert.equal(state.requests.length, 2);
});

test('unknown, corrupt, and pending draws remain fenced while unattempted adjacent date can catch up', async () => {
  const { host, state } = fixture();
  state.all = [row('y', dates[1].startAt, 'y')];
  host.summarize = async (q) => {
    state.requests.push(q);
    throw Error('ambiguous provider result');
  };
  await assert.rejects(tick(host), /ambiguous/);
  assert.deepEqual((await project(host)).gaps[0], {
    date: dates[1].date,
    reason: 'pending'
  });
  assert.equal(await tick(host), 'produced'); // empty preceding day is recorded without model.
  assert.equal(await tick(host), 'up-to-date-or-pending');
  assert.equal(state.requests.length, 1);
});

test('over-budget completed day is recorded explicitly with no model call and no raw-history fallback', async () => {
  const { host, state } = fixture();
  state.all = [row('y', dates[1].startAt, 'y')];
  host.fits = () => false;
  assert.equal(await tick(host), 'context-window-exceeded');
  assert.deepEqual((await project(host)).gaps[0], {
    date: dates[1].date,
    reason: 'context-window-exceeded'
  });
  assert.equal(state.requests.length, 0);
});

test('lease/authorization is checked again before use; mutation fences up to all prior capsules', async () => {
  const { host, state, seed } = fixture();
  seed(entry(dates[1], [item('revoked', 'old content to never expose')]));
  state.epoch = 'e2';
  const stale = await project(host);
  assert.deepEqual(stale.context.prior, []);
  assert.deepEqual(stale.gaps[0], {
    date: dates[1].date,
    reason: 'invalidated'
  });
  const originalRead = host.originals;
  host.originals = async (...args) => {
    const result = await originalRead(...args);
    state.epoch = 'e3';
    return result;
  };
  assert.equal(await project(host), null);
});

test('invalid audience and route fail before reads; scheduled, temp and guest paths are denied', async () => {
  const { host, state } = fixture();
  for (const s of ['guest', 'temporary', 'early-report', 'late-report'])
    assert.equal(await project(host, [], now, s), null);
  host.authorize = async (s) => ({
    ...s,
    role: 'owner',
    temporary: true,
    privateScope: false,
    routeId: 'wrong',
    zone,
    privacyEpoch: 'e1'
  });
  assert.equal(await project(host), null);
  assert.equal(await tick(host), 'denied');
  assert.equal(state.reads.length, 0);
  assert.equal(state.requests.length, 0);
});

test('bad adapter source and fabricated model provenance fail closed without publishing or replaying', async () => {
  const { host } = fixture();
  host.originals = async () => [row('foreign', now, 'foreign', { ownerId: 'other' })];
  await assert.rejects(project(host), /RECENT_SOURCE_INVALID/);
  const { host: h, state } = fixture();
  state.all = [row('y', dates[1].startAt, 'unique fact')];
  h.summarize = async () => [
    { kind: 'progress', text: 'fabrication', continuing: false, refs: [20] }
  ];
  await assert.rejects(tick(h), /RECENT_SUMMARY_INVALID/);
  assert.equal((await project(h)).gaps[0].reason, 'pending');
  assert.equal(await tick(h), 'produced'); // empty preceding day only.
});

test('today wins the shared route window; older capsules omitted are recorded as gaps', async () => {
  const { host, state, seed } = fixture();
  state.all = [row('today', now, 'today still fits unchanged')];
  seed(entry(dates[1], [item('y', 'yesterday still fits')]));
  seed(entry(dates[2], [item('before', 'would not fit alongside higher priority history')]));
  host.fits = (_, q) => q.today.messages.length + q.prior.length <= 2;
  const { context, gaps } = await project(host);
  assert.equal(context.today.messages[0].text, 'today still fits unchanged');
  assert.deepEqual(
    context.prior.map((d) => d.date),
    [dates[1].date]
  );
  assert.deepEqual(gaps[0], {
    date: dates[2].date,
    reason: 'context-window-exceeded'
  });
});

test('privacy changes while summarizer is in progress prevent old data publication and repeat compression', async () => {
  const { host, state } = fixture();
  state.all = [row('y', dates[1].startAt, 'a fact removed on another device')];
  const original = host.summarize;
  host.summarize = async (q) => {
    const result = await original(q);
    state.epoch = 'e2';
    await host.store.invalidate(scope, 'e1');
    return result;
  };
  assert.equal(await tick(host), 'revoked');
  const projected = await project(host);
  assert.equal(projected.gaps[0].reason, 'invalidated');
  assert.equal(projected.context.prior.length, 0);
  assert.equal(await tick(host), 'produced'); // only the unattempted empty date.
  assert.equal(await tick(host), 'up-to-date-or-pending');
  assert.equal(state.requests.length, 1);
});

test('one scheduled tick per local calendar day does not silently recover or replay a missed date', async () => {
  const { host, state } = fixture();
  const dayMillis = 24 * 60 * 60 * 1000; // This fixture uses a fixed offset Shanghai calendar.
  const missed = dates[2];
  const missedRaw = 'fixture from the day whose rollover was skipped';
  state.all = [
    row('before-outage', dates[3].startAt, 'before outage'),
    row('missed', missed.startAt, missedRaw),
    row('after-outage', dates[1].startAt, 'after outage'),
    row('latest', dates[0].startAt, 'newest closed day on third tick')
  ];

  assert.equal(await tick(host, now - 2 * dayMillis), 'produced');
  // Deliberately omit the scheduled tick at now - dayMillis. On resumption the
  // newer closed day wins the only attempt available at the regular cadence.
  assert.equal(await tick(host, now), 'produced');
  const resumed = await project(host);
  assert.ok(resumed.gaps.some((g) => g.date === missed.date && g.reason === 'not-produced'));
  assert.ok(!resumed.context.prior.some((c) => c.date === missed.date));
  assert.ok(!JSON.stringify(resumed.context).includes(missedRaw));

  assert.equal(await tick(host, now + dayMillis), 'produced');
  const nextDay = await project(host, [], now + dayMillis);
  assert.ok(nextDay.gaps.some((g) => g.date === missed.date && g.reason === 'not-produced'));
  assert.deepEqual(
    state.requests.map((q) => q.segments[0].text),
    ['before outage', 'after outage', 'newest closed day on third tick']
  );
  assert.ok(!state.reads.some((q) => q.bound.date === missed.date));

  // It remains a gap only while that date is inside the seven-date projection.
  const agedOut = await project(host, [], now + 5 * dayMillis);
  assert.ok(!agedOut.gaps.some((g) => g.date === missed.date));
  assert.equal(state.requests.length, 3);
});
