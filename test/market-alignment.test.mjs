import test from 'node:test';
import assert from 'node:assert/strict';
import {alignMarketComparison, validateMarketSeries, marketAlignmentCsv} from '../src/market-alignment.mjs';
import {sealDataset} from '../src/financial-chart-input.mjs';
import {crossMarket, sameMarket, lateQuote, missingNav} from '../fixtures/market-alignment/scenarios.mjs';

test('overnight US and next-day China keep economic time, arrival time and market session distinct', () => {
  const input = crossMarket();
  const before = structuredClone(input);
  const result = alignMarketComparison(input);
  assert.deepEqual(input, before);
  assert.equal(result.frames[0].date, '2026-11-24');
  assert.equal(result.frames[0].left.observation.tradingDate, '2026-11-23');
  assert.equal(result.frames[0].right.observation.tradingDate, '2026-11-24');
  assert.equal(result.frames[0].left.observation.observedAt, '2026-11-23T21:00:00.000Z');
  assert.equal(result.frames[0].right.observation.receivedAt, '2026-11-24T07:30:00.000Z');
  assert.equal(result.frames[0].closeSkewMs, 10 * 3600000);
  assert.equal(result.comparison.status, 'qualified');
  assert.deepEqual(result.comparison.returns.inputs, {left: {start: 100, end: 102}, right: {start: 1, end: 1.025}});
  assert.equal(result.comparison.returns.left, 0.02);
  assert.equal(result.comparison.returns.right, 0.025);
  assert.equal(result.comparison.returns.difference, -0.005);
  assert.equal(result.comparison.returns.meaning, 'left-period-return-minus-right-period-return');
  assert.ok(result.notices.includes('non-synchronous-market-closes'));
  assert.ok(result.notices.includes('different-trading-dates'));
  assert.equal(result.relationship.status, 'matched');
  assert.equal(result.provenance.independentVerification, false);
});

test('cross-market holiday carries only the resolved completed session and records the repeated quote', () => {
  const result = alignMarketComparison(crossMarket());
  assert.equal(result.frames[2].left.calendar.phase, 'closed');
  assert.equal(result.frames[3].left.observation.tradingDate, '2026-11-25');
  assert.equal(result.frames[3].right.observation.tradingDate, '2026-11-27');
  assert.equal(result.frames[3].left.value, 102);
  assert.ok(result.frames[3].warnings.includes('left:same-session-carried-forward'));
  assert.equal(result.frames[3].closeSkewMs, 34 * 3600000);
  assert.deepEqual(result.chart.dataset.series[0].values, [0, 1, 2, 2]);
  assert.equal(result.chart.status, 'ready');
});

test('a separate explicit temporal policy is required; strict mode does not compare mismatched closes', () => {
  const input = crossMarket();
  input.policy.timeAlignment = 'strict';
  const result = alignMarketComparison(input);
  assert.equal(result.comparison.status, 'unavailable');
  assert.ok(result.comparison.reasons.includes('time-alignment-required'));
  assert.equal(result.comparison.returns, null);
  assert.equal(result.chart.dataset, null);
  const same = alignMarketComparison(sameMarket());
  assert.equal(same.comparison.status, 'comparable');
  assert.deepEqual(same.notices, []);
});

test('currency and gross/net/price bases cannot be acknowledged away or normalized into comparability', () => {
  for (const mutate of [request => request.right.instrument.currency = 'CNY',
    request => request.right.instrument.returnType = 'gross-total-return']) {
    const input = crossMarket(); mutate(input);
    const result = alignMarketComparison(input);
    assert.equal(result.comparison.status, 'incomparable');
    assert.equal(result.comparison.returns, null);
    assert.equal(result.chart.dataset, null);
  }
  const grossNet = crossMarket();
  grossNet.left.instrument.returnType = 'gross-total-return';
  grossNet.right.instrument.trackingTarget.returnType = 'gross-total-return';
  grossNet.right.instrument.returnType = 'net-total-return';
  assert.deepEqual(alignMarketComparison(grossNet).comparison.reasons, ['return-type-mismatch']);
  grossNet.right.instrument.returnType = 'gross-total-return';
  assert.equal(alignMarketComparison(grossNet).comparison.returns.returnType, 'gross-total-return');
});

test('ETF tracking target identity includes market, currency and return type', () => {
  for (const [key, value] of [['instrumentId', 'OTHER-INDEX'], ['market', 'OTHER-MARKET'], ['currency', 'EUR'], ['returnType', 'net-total-return']]) {
    const input = crossMarket(); input.right.instrument.trackingTarget[key] = value;
    const result = alignMarketComparison(input);
    assert.equal(result.relationship.status, 'tracking-target-mismatch');
    assert.equal(result.chart.dataset, null);
  }
  const input = sameMarket(); input.right.instrument.valueType = 'market-close';
  assert.ok(alignMarketComparison(input).notices.includes('etf-market-price-includes-premium-discount'));
});

test('late quotes do not enter an earlier cutoff, including backdated corrections', () => {
  const request = lateQuote();
  const result = alignMarketComparison(request);
  assert.equal(result.frames[1].right.value, null);
  assert.equal(result.frames[1].right.reason, 'quote-not-known-at-cutoff');
  assert.equal(result.frames[1].right.observation, null);
  assert.equal(result.chart.status, 'partial');
  assert.deepEqual(result.chart.dataset.series[1].values, [0, null, 2, 2.5]);
  request.right.observations.push({...request.right.observations[0], observationId: 'etf-24-v2', revision: 2,
    receivedAt: '2026-11-24T09:00:00.000Z', value: 2});
  assert.equal(alignMarketComparison(request).frames[0].right.value, 1);
  request.anchors[0] = '2026-11-24T10:00:00.000Z';
  const corrected = alignMarketComparison(request);
  assert.equal(corrected.frames[0].right.value, 2);
  assert.equal(corrected.frames[0].right.observation.revision, 2);
});

test('missing NAV stays missing, never falls back to a previous NAV, price or zero', () => {
  const request = missingNav();
  const result = alignMarketComparison(request);
  assert.equal(result.frames[1].right.reason, 'nav-not-published');
  assert.equal(result.frames[1].right.value, null);
  assert.equal(result.chart.dataset.series[1].values[1], null);
  assert.equal(result.chart.dataset.series[0].values[1], null); // comparison point has a gap on both sides
  request.right.observations.pop();
  const endpoint = alignMarketComparison(request);
  assert.equal(endpoint.comparison.returns, null);
  assert.ok(endpoint.comparison.reasons.includes('right:nav-missing'));
  request.right.observations.shift();
  assert.equal(alignMarketComparison(request).chart.dataset, null);
});

test('unknown calendar coverage, stale sessions and excessive close skew are explicit gaps', () => {
  const gap = crossMarket();
  gap.calendars[0].rows = gap.calendars[0].rows.filter(row => row.date !== '2026-11-26');
  const noCalendar = alignMarketComparison(gap);
  assert.equal(noCalendar.frames[3].left.reason, 'calendar-coverage-gap');
  assert.equal(noCalendar.frames[3].left.value, null);
  const stale = crossMarket(); stale.policy.maxSessionAgeMs = 24 * 3600000;
  assert.equal(alignMarketComparison(stale).frames[3].left.reason, 'session-too-old');
  const skew = crossMarket(); skew.policy.maxCloseSkewMs = 24 * 3600000;
  assert.ok(alignMarketComparison(skew).frames[3].blockers.includes('close-skew-limit'));
  const outside = crossMarket(); outside.anchors.push('2026-11-28T08:00:00.000Z');
  assert.equal(alignMarketComparison(outside).frames.at(-1).left.reason, 'calendar-coverage-outside-venue-date');
});

test('effective observation timestamps must identify the supplied session close', () => {
  for (const timestamp of ['2026-11-24T06:00:00.000Z', '2026-11-24T07:00:01.000Z']) {
    const input = crossMarket(); input.right.observations[0].observedAt = timestamp;
    const result = alignMarketComparison(input);
    assert.equal(result.frames[0].right.reason, 'observation-not-session-close');
    assert.equal(result.comparison.returns, null);
  }
});

test('identical replay events deduplicate; conflicting IDs/revisions fail, regardless of input order', () => {
  const request = crossMarket();
  const original = alignMarketComparison(request);
  request.right.observations.push(structuredClone(request.right.observations[0]));
  request.right.observations.reverse(); request.calendars.reverse();
  assert.deepEqual(alignMarketComparison(request), original);
  request.right.observations[0].value = 9;
  assert.throws(() => alignMarketComparison(request), /CONFLICTING_OBSERVATION_ID/);
  const revisions = crossMarket();
  revisions.right.observations.push({...revisions.right.observations[0], observationId: 'different-id', value: 2});
  assert.throws(() => alignMarketComparison(revisions), /CONFLICTING_OBSERVATION_REVISION/);
});

test('strong input validation rejects unsupported fields, ambiguous timestamps, unknown bases and zero NAV', () => {
  const changes = [
    request => request.left.instrument.currency = 'usd',
    request => request.left.instrument.returnType = 'adjusted',
    request => request.right.instrument.trackingTarget = null,
    request => request.right.instrument.extra = true,
    request => request.right.observations[0].value = 0,
    request => request.right.observations[0].value = Number.NaN,
    request => request.right.observations[0].observedAt = '2026-11-24T15:00:00+08:00',
    request => request.right.observations[0].receivedAt = '2026-11-24T06:00:00.000Z',
    request => request.right.observations[0].tradingDate = '2026-02-30',
    request => request.policy.timeAlignment = 'auto',
    request => request.policy.allowCurrencyMismatch = true,
    request => request.policy.maxCloseSkewMs = -1,
    request => request.anchors.reverse(),
    request => request.anchors[1] = '2026-11-24T09:00:00.000Z',
    request => request.calendars.pop(),
    request => request.left.instrument.instrumentId = request.right.instrument.instrumentId,
  ];
  for (const mutate of changes) {const request = crossMarket(); mutate(request); assert.throws(() => alignMarketComparison(request));}
  const request = crossMarket();
  Object.defineProperty(request.left.instrument, 'currency', {get() {throw new Error('must not execute');}, enumerable: true});
  assert.throws(() => validateMarketSeries(request.left), /INVALID_MARKET_INSTRUMENT/);
});

test('chart output is directly accepted by the existing financial chart evidence reader and CSV retains disclosures', () => {
  const result = alignMarketComparison(crossMarket());
  const sealed = sealDataset(result.chart.dataset, 'market-alignment-fixture');
  assert.equal(sealed.kind, 'financial-multi-line');
  assert.equal(sealed.receipts.length, 2);
  assert.equal(sealed.receipts[0].data.rows.length, 4);
  const csv = marketAlignmentCsv(result);
  assert.equal(csv.trim().split('\n').length, 9);
  assert.match(csv, /"observed_at","received_at"/);
  assert.match(csv, /different-trading-dates/);
  assert.match(csv, /2026-11-23T21:00:00.000Z/);
});
