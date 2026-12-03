import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {isProxy} from 'node:util/types';
import {createTaskTime, resolveTradingCalendar} from './temporal.mjs';
import {compareEtfSnapshots} from './etf-compare.mjs';

/**
 * @typedef {'price'|'gross-total-return'|'net-total-return'} ReturnType
 * @typedef {{instrumentId:string,market:string,currency:string,returnType:ReturnType}} TrackingTarget
 * @typedef {{instrumentId:string,kind:'index'|'etf',market:string,currency:string,
 * returnType:ReturnType,valueType:'index-level'|'market-close'|'nav',trackingTarget:TrackingTarget|null}} MarketInstrument
 * @typedef {{observationId:string,tradingDate:string,observedAt:string,receivedAt:string,
 * revision:number,value:number|null,missingReason:'not-published'|'unavailable'|null}} MarketObservation
 * @typedef {{schemaVersion:'market-series@1',instrument:MarketInstrument,sourceId:string,
 * observations:MarketObservation[]}} MarketSeries
 * @typedef {{timeAlignment:'strict'|'latest-completed-session',maxSessionAgeMs:number,maxCloseSkewMs:number}} AlignmentPolicy
 * @typedef {{schemaVersion:'market-alignment-request@1',timeZone:string,anchors:string[],
 * calendars:object[],left:MarketSeries,right:MarketSeries,policy:AlignmentPolicy}} AlignmentRequest
 */

const fail = code => { throw Object.assign(new Error(code), {code}); };
const DAY = 86400000;
const returnTypes = new Set(['price', 'gross-total-return', 'net-total-return']);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value);
const currency = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !isProxy(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
function exact(value, keys) {
  return plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key =>
    Object.hasOwn(value, key) && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
}
function list(value, max, min = 0) {
  return Array.isArray(value) && !isProxy(value) && value.length >= min && value.length <= max &&
    Object.keys(value).length === value.length && Array.from({length: value.length}, (_, index) =>
      Object.getOwnPropertyDescriptor(value, index)).every(desc => desc && Object.hasOwn(desc, 'value'));
}
function instant(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const canonical = value => Array.isArray(value) ? value.map(canonical) : plain(value) ?
  Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const round = value => Number(value.toFixed(12));

function validateTarget(target) {
  if (!exact(target, ['instrumentId', 'market', 'currency', 'returnType']) ||
      !id(target.instrumentId) || !id(target.market) || !currency(target.currency) ||
      !returnTypes.has(target.returnType)) fail('INVALID_TRACKING_TARGET');
}

/** Runtime validation is authoritative; no market, timestamp, currency or return basis is inferred. */
export function validateMarketSeries(series) {
  if (!exact(series, ['schemaVersion', 'instrument', 'sourceId', 'observations']) ||
      series.schemaVersion !== 'market-series@1' || !id(series.sourceId) || !list(series.observations, 20000)) {
    fail('INVALID_MARKET_SERIES');
  }
  const instrument = series.instrument;
  if (!exact(instrument, ['instrumentId', 'kind', 'market', 'currency', 'returnType', 'valueType', 'trackingTarget']) ||
      !id(instrument.instrumentId) || !id(instrument.market) || !currency(instrument.currency) ||
      !returnTypes.has(instrument.returnType) || !['index', 'etf'].includes(instrument.kind)) fail('INVALID_MARKET_INSTRUMENT');
  if (instrument.kind === 'index') {
    if (instrument.valueType !== 'index-level' || instrument.trackingTarget !== null) fail('INVALID_INDEX_MEASUREMENT');
  } else {
    if (!['market-close', 'nav'].includes(instrument.valueType)) fail('INVALID_ETF_MEASUREMENT');
    validateTarget(instrument.trackingTarget);
    if (instrument.trackingTarget.instrumentId === instrument.instrumentId) fail('INVALID_TRACKING_TARGET');
  }
  const identities = new Map(), revisions = new Map();
  for (const observation of series.observations) {
    if (!exact(observation, ['observationId', 'tradingDate', 'observedAt', 'receivedAt', 'revision', 'value', 'missingReason']) ||
        !id(observation.observationId) || !date(observation.tradingDate) || !instant(observation.observedAt) ||
        !instant(observation.receivedAt) || observation.receivedAt < observation.observedAt ||
        !Number.isSafeInteger(observation.revision) || observation.revision < 1 ||
        !(observation.value === null || typeof observation.value === 'number' && Number.isFinite(observation.value) &&
          observation.value >= 1e-12 && observation.value <= 1e12) ||
        (observation.value === null ? !['not-published', 'unavailable'].includes(observation.missingReason) : observation.missingReason !== null)) {
      fail('INVALID_MARKET_OBSERVATION');
    }
    const existing = identities.get(observation.observationId);
    if (existing && !isDeepStrictEqual(existing, observation)) fail('CONFLICTING_OBSERVATION_ID');
    const key = observation.tradingDate + ':' + observation.revision;
    const previous = revisions.get(key);
    if (previous && !isDeepStrictEqual(previous, observation)) fail('CONFLICTING_OBSERVATION_REVISION');
    identities.set(observation.observationId, observation);
    revisions.set(key, observation);
  }
  return {...structuredClone(series), observations: [...identities.values()].map(value => structuredClone(value))
    .sort((a, b) => a.tradingDate.localeCompare(b.tradingDate) || a.revision - b.revision)};
}

function validateRequest(input) {
  if (!exact(input, ['schemaVersion', 'timeZone', 'anchors', 'calendars', 'left', 'right', 'policy']) ||
      input.schemaVersion !== 'market-alignment-request@1' || !list(input.anchors, 180, 2) ||
      !input.anchors.every(instant) || input.anchors.some((value, index) => index > 0 && value <= input.anchors[index - 1]) ||
      !list(input.calendars, 2, 1) || !exact(input.policy, ['timeAlignment', 'maxSessionAgeMs', 'maxCloseSkewMs']) ||
      !['strict', 'latest-completed-session'].includes(input.policy.timeAlignment) ||
      !Number.isSafeInteger(input.policy.maxSessionAgeMs) || input.policy.maxSessionAgeMs < 0 || input.policy.maxSessionAgeMs > 31 * DAY ||
      !Number.isSafeInteger(input.policy.maxCloseSkewMs) || input.policy.maxCloseSkewMs < 0 || input.policy.maxCloseSkewMs > 31 * DAY) {
    fail('INVALID_MARKET_ALIGNMENT_REQUEST');
  }
  const left = validateMarketSeries(input.left), right = validateMarketSeries(input.right);
  if (left.instrument.instrumentId === right.instrument.instrumentId) fail('DUPLICATE_COMPARISON_INSTRUMENT');
  const markets = new Set([left.instrument.market, right.instrument.market]);
  const calendars = new Map();
  for (const calendar of input.calendars) {
    const checked = resolveTradingCalendar({anchorInstant: input.anchors[0], timeZone: input.timeZone, marketCalendar: calendar});
    if (!calendar || !markets.has(calendar.venue) || calendars.has(calendar.venue)) fail('INVALID_COMPARISON_CALENDARS');
    calendars.set(calendar.venue, checked.tradingCalendar.source.input);
  }
  if (calendars.size !== markets.size) fail('MARKET_CALENDAR_REQUIRED');
  const dates = input.anchors.map(anchorInstant => createTaskTime({anchorInstant, timeZone: input.timeZone}).taskDate);
  if (new Set(dates).size !== dates.length) fail('DUPLICATE_ALIGNMENT_DATE');
  return {schemaVersion: input.schemaVersion, timeZone: input.timeZone, anchors: [...input.anchors],
    calendars: [...calendars.values()].sort((a, b) => a.venue.localeCompare(b.venue)), left, right,
    policy: {...input.policy}, dates};
}

function trackingRelationship(left, right) {
  const etfs = [left, right].filter(item => item.kind === 'etf');
  if (!etfs.length) return {kind: 'index-index', status: 'matched'};
  if (etfs.length === 2) return {kind: 'etf-etf', status:
    isDeepStrictEqual(left.trackingTarget, right.trackingTarget) ? 'matched' : 'different-tracking-target'};
  const etf = etfs[0], index = left.kind === 'index' ? left : right;
  return {kind: 'index-etf', status: isDeepStrictEqual(etf.trackingTarget, {
    instrumentId: index.instrumentId, market: index.market, currency: index.currency, returnType: index.returnType,
  }) ? 'matched' : 'tracking-target-mismatch'};
}

function selectObservation(series, calendar, anchor, policy) {
  const resolved = resolveTradingCalendar({anchorInstant: anchor, timeZone: calendar.timeZone, marketCalendar: calendar}).tradingCalendar;
  const base = {instrumentId: series.instrument.instrumentId, sourceId: series.sourceId, market: series.instrument.market,
    currency: series.instrument.currency, returnType: series.instrument.returnType, valueType: series.instrument.valueType,
    calendar: {revision: resolved.source.revision, sha256: resolved.source.digest, phase: resolved.phase,
      venueDate: resolved.venueDate, sessionDate: resolved.sessionDate, sessionClose: resolved.sessionClose},
    status: 'missing', reason: null, observation: null, value: null};
  if (resolved.status !== 'known') return {...base, reason: 'calendar-' + resolved.reason};
  const ageMs = Date.parse(anchor) - Date.parse(resolved.sessionClose);
  if (ageMs > policy.maxSessionAgeMs) return {...base, reason: 'session-too-old'};
  const candidates = series.observations.filter(row => row.tradingDate === resolved.sessionDate && row.receivedAt <= anchor);
  const selected = candidates.at(-1);
  if (!selected) return {...base, reason: series.observations.some(row => row.tradingDate === resolved.sessionDate) ?
    'quote-not-known-at-cutoff' : series.instrument.valueType === 'nav' ? 'nav-missing' : 'quote-missing'};
  // This API compares completed closing valuations. An intraday or post-session
  // effective timestamp cannot silently substitute for that close. Publication
  // delay belongs in receivedAt; NAV effective time must be supplied explicitly.
  if (selected.observedAt !== resolved.sessionClose) return {...base, reason: 'observation-not-session-close'};
  const observation = {observationId: selected.observationId, tradingDate: selected.tradingDate,
    observedAt: selected.observedAt, receivedAt: selected.receivedAt, revision: selected.revision,
    sha256: digest({instrument: series.instrument, sourceId: series.sourceId, observation: selected})};
  if (selected.value === null) return {...base, observation,
    reason: (series.instrument.valueType === 'nav' ? 'nav-' : 'quote-') + selected.missingReason};
  return {...base, status: 'available', reason: null, observation, value: selected.value};
}

function snapshot(series, frames, side) {
  const {instrumentId, currency, returnType} = series.instrument;
  return {schemaVersion: 'etf-snapshot@1', fundId: instrumentId, shareClassId: instrumentId,
    currency, asOf: frames.at(-1).date,
    // The existing arithmetic module receives an explicit alignment axis. The
    // original session dates and exact quote identities remain in every frame.
    series: {shareClassId: instrumentId, currency, basis: returnType === 'price' ? 'nav-price' : 'total-return-index',
      values: frames.map(frame => ({date: frame.date, value: frame.comparable ? frame[side].value : null}))}};
}

/**
 * Align known-at-cutoff close observations, preserving both economic time and
 * arrival time. No quote fetching, currency conversion, calendar inference,
 * dividend adjustment, NAV substitution or statistical tracking error occurs.
 * @param {AlignmentRequest} input
 */
export function alignMarketComparison(input) {
  const request = validateRequest(input);
  const {left, right, policy} = request;
  const byMarket = new Map(request.calendars.map(calendar => [calendar.venue, calendar]));
  const relationship = trackingRelationship(left.instrument, right.instrument);
  const blockers = [];
  if (left.instrument.currency !== right.instrument.currency) blockers.push('currency-mismatch');
  if (left.instrument.returnType !== right.instrument.returnType) blockers.push('return-type-mismatch');
  if (relationship.status !== 'matched') blockers.push(relationship.status);
  const notices = [];
  if ([left, right].some(series => series.instrument.valueType === 'market-close')) notices.push('etf-market-price-includes-premium-discount');
  const frames = request.anchors.map((asOf, index) => {
    const lhs = selectObservation(left, byMarket.get(left.instrument.market), asOf, policy);
    const rhs = selectObservation(right, byMarket.get(right.instrument.market), asOf, policy);
    const warnings = [];
    const frameBlockers = [...blockers];
    for (const [side, selected] of [['left', lhs], ['right', rhs]]) {
      if (selected.status !== 'available') frameBlockers.push(side + ':' + selected.reason);
      if (selected.calendar.phase === 'closed') warnings.push(side + ':market-closed');
    }
    const leftClose = lhs.calendar.sessionClose, rightClose = rhs.calendar.sessionClose;
    const closeSkewMs = leftClose && rightClose ? Math.abs(Date.parse(leftClose) - Date.parse(rightClose)) : null;
    if (closeSkewMs !== null && closeSkewMs > 0) {
      warnings.push('non-synchronous-market-closes');
      if (policy.timeAlignment === 'strict') frameBlockers.push('time-alignment-required');
      else if (closeSkewMs > policy.maxCloseSkewMs) frameBlockers.push('close-skew-limit');
    }
    if (lhs.calendar.sessionDate && rhs.calendar.sessionDate && lhs.calendar.sessionDate !== rhs.calendar.sessionDate) {
      warnings.push('different-trading-dates');
    }
    return {date: request.dates[index], asOf, left: lhs, right: rhs, closeSkewMs,
      comparable: frameBlockers.length === 0, blockers: frameBlockers, warnings};
  });
  for (let index = 1; index < frames.length; index++) {
    for (const side of ['left', 'right']) {
      if (frames[index][side].status === 'available' && frames[index - 1][side].status === 'available' &&
          frames[index][side].observation.observationId === frames[index - 1][side].observation.observationId) {
        frames[index].warnings.push(side + ':same-session-carried-forward');
      }
    }
  }
  const window = {start: frames[0].date, end: frames.at(-1).date};
  const allWarnings = [...new Set([...notices, ...frames.flatMap(frame => frame.warnings)])];
  const endpoints = [frames[0], frames.at(-1)];
  let comparison;
  if (blockers.length) comparison = {status: 'incomparable', reasons: blockers, returns: null};
  else if (endpoints.some(frame => !frame.comparable)) comparison = {status: 'unavailable',
    reasons: [...new Set(endpoints.flatMap(frame => frame.blockers))], returns: null};
  else {
    const returns = compareEtfSnapshots(snapshot(left, frames, 'left'), snapshot(right, frames, 'right'), window).returns;
    comparison = returns.status === 'ok' ? {status: allWarnings.length ? 'qualified' : 'comparable', reasons: [],
      returns: {left: returns.left, right: returns.right, difference: returns.difference, unit: returns.unit,
        currency: left.instrument.currency, returnType: left.instrument.returnType,
        meaning: 'left-period-return-minus-right-period-return', formula: returns.formula, inputs: returns.inputs}} :
      {status: 'unavailable', reasons: ['numeric-range'], returns: null};
  }
  let dataset = null;
  const chartBlockers = [...blockers];
  if (!frames[0].comparable) chartBlockers.push('common-start-observation-required');
  if (frames.filter(frame => frame.comparable).length < 2) chartBlockers.push('two-comparable-frames-required');
  if (!chartBlockers.length) {
    const series = ['left', 'right'].map(side => ({
      label: request[side].instrument.instrumentId + ' (' + request[side].instrument.currency + ')',
      values: frames.map(frame => frame.comparable ? round((frame[side].value / frames[0][side].value - 1) * 100) : null),
    }));
    if (series.some(item => item.values.some(value => value !== null && (!Number.isFinite(value) || Math.abs(value) > 1e9)))) {
      chartBlockers.push('chart-numeric-range');
    } else dataset = {kind: 'financial-multi-line', asOf: frames.at(-1).date, unit: '%', keys: frames.map(frame => frame.date), series};
  }
  const inputSha256 = digest(request);
  return {schemaVersion: 'market-alignment-result@1', inputSha256, timeZone: request.timeZone, policy,
    instruments: {left: left.instrument, right: right.instrument}, relationship, window, frames, comparison,
    notices: allWarnings,
    chart: {status: dataset ? frames.every(frame => frame.comparable) ? 'ready' : 'partial' : 'blocked',
      dataset, blockers: [...new Set(chartBlockers)], notices: allWarnings,
      caption: 'Cumulative return from the first aligned frame (%). Dates label as-of cutoffs; each point retains its actual market session. Different local closes are not synchronized tracking error.'},
    provenance: {mode: 'caller-supplied-observations-and-calendars', independentVerification: false,
      arithmetic: 'compareEtfSnapshots', calendarResolution: 'resolveTradingCalendar',
      excluded: ['fx-conversion', 'dividend-adjustment', 'intraday-comparison', 'financial-statement-verification']}};
}

/** CSV keeps both dates, both timestamps and the reason for every empty cell. */
export function marketAlignmentCsv(result) {
  if (!plain(result) || result.schemaVersion !== 'market-alignment-result@1') fail('INVALID_ALIGNMENT_RESULT');
  const rows = [['alignment_date', 'as_of', 'side', 'instrument_id', 'market', 'currency', 'return_type', 'value_type',
    'trading_date', 'observed_at', 'received_at', 'revision', 'value', 'selection_status', 'reason', 'comparable', 'blockers', 'warnings']];
  for (const frame of result.frames) for (const side of ['left', 'right']) {
    const selected = frame[side], observation = selected.observation;
    rows.push([frame.date, frame.asOf, side, selected.instrumentId, selected.market, selected.currency, selected.returnType,
      selected.valueType, observation?.tradingDate ?? selected.calendar.sessionDate, observation?.observedAt ?? null,
      observation?.receivedAt ?? null, observation?.revision ?? null, selected.value, selected.status, selected.reason,
      frame.comparable, frame.blockers.join('|'), [...result.notices, ...frame.warnings].filter((value, index, all) => all.indexOf(value) === index).join('|')]);
  }
  const cell = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  return rows.map(row => row.map(cell).join(',')).join('\n') + '\n';
}
