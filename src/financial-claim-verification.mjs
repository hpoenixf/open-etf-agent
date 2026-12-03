import {createHash} from 'node:crypto';
import {validPdfCell, validPdfCellText} from './pdf-table-evidence.mjs';
import {decimal, sourceDecimal, subtract, multiply, divide, equal, rounded, hundred} from './financial-claim-decimal.mjs';
import {financialPeriod, validFinancialPeriod, comparisonPeriod, financialUnit} from './financial-claim-periods.mjs';

export const FINANCIAL_CLAIM_SCHEMA = 'financial-claims@1';
export const FINANCIAL_VERIFICATION_SCHEMA = 'financial-claim-verification@1';
export const FINANCIAL_VERIFICATION_LIMITS = Object.freeze({claims: 64, chartPoints: 32, sourceReads: 128, bytes: 131072});
const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit = 150) => typeof value === 'string' && value.length > 0 && value.length <= limit && value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value);
const exact = (value, keys) => object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const fail = code => {throw Object.assign(new Error(code), {code});};
const checkNames = ['source', 'metric', 'period', 'unit', 'value'];
const emptyChecks = () => Object.fromEntries(checkNames.map(key => [key, 'unknown']));
const status = checks => Object.values(checks).includes('mismatch') ? 'mismatch' : Object.values(checks).includes('unknown') ? 'unverified' : 'verified';
const metricMatches = (a, b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
const refValid = value => text(value, 220) && /^(?:pdf:[a-f0-9]{64}:p[1-9]\d*:t[1-9]\d*:r[1-9]\d*:c[1-9]\d*|(?:PDF:)?web-pdf-cell:sha256:[a-f0-9]{64})$/.test(value);
const commonKeys = ['id', 'operation', 'metric', 'period', 'value', 'unit'];

function validScalar(claim) {
  if (!object(claim) || !text(claim.id, 80) || !text(claim.metric) || !validFinancialPeriod(claim.period) ||
      !decimal(claim.value) || !text(claim.unit, 40)) return false;
  const keys = claim.operation === 'yoy' || claim.operation === 'qoq' ? ['current', 'baseline'] :
    claim.operation === 'margin' ? ['numerator', 'denominator', 'denominatorMetric'] :
    claim.operation === 'value' || claim.operation === 'convert' ? ['source'] : null;
  return keys && exact(claim, [...commonKeys, ...keys]) && keys.every(key => key === 'denominatorMetric' ? text(claim[key]) : refValid(claim[key]));
}

function validSource(source, ref) {
  return source?.schemaVersion === 'retained-financial-cell@1' && source.ref === ref &&
    hex(source.originalSha256) && (source.snapshotSha256 === null || hex(source.snapshotSha256)) &&
    (source.pageSha256 === null || hex(source.pageSha256)) && hex(source.textSha256) &&
    Number.isSafeInteger(source.page) && source.page >= 1 && Number.isSafeInteger(source.pageCount) && source.pageCount >= source.page && source.pageCount <= 1000 &&
    validPdfCell(source.cell) && validPdfCellText(source.text) && hash(source.text) === source.textSha256 &&
    typeof source.synthetic === 'boolean' && ['project-source-manifest', 'linked-pdf-owner'].includes(source.owner);
}

function sourceBinding(source) {
  return {ref: source.ref, originalSha256: source.originalSha256, snapshotSha256: source.snapshotSha256,
    page: source.page, pageCount: source.pageCount, pageSha256: source.pageSha256, textSha256: source.textSha256,
    value: source.text, unit: source.cell.unit, metric: source.cell.rowLabel, header: source.cell.header,
    table: source.cell.table, row: source.cell.row, column: source.cell.column, at: [...source.cell.at],
    synthetic: source.synthetic, owner: source.owner, ...(source.url ? {url: source.url} : {})};
}

function resultFor(claim, checks, reasons, sources, expected, arithmetic, places) {
  return {id: text(claim?.id, 80) ? claim.id : null, operation: text(claim?.operation, 32) ? claim.operation : null,
    status: status(checks), checks, reasons: [...new Set(reasons)],
    reported: {value: typeof claim?.value === 'string' ? claim.value : null, unit: typeof claim?.unit === 'string' ? claim.unit : null},
    expected: expected === null ? null : {value: rounded(expected, places), unit: claim.unit},
    arithmetic, sources: sources.map(sourceBinding)};
}

// This is a host API. resolveCell must recheck the caller's source/run scope and
// immutable retained bytes. A model-supplied object or hash is not that authority.
export async function verifyFinancialClaims({claims, resolveCell, displayPlaces = 2, signal, sourceTimeoutMs = 5000} = {}) {
  if (!Array.isArray(claims) || !claims.length || claims.length > FINANCIAL_VERIFICATION_LIMITS.claims ||
      Buffer.byteLength(JSON.stringify(claims)) > FINANCIAL_VERIFICATION_LIMITS.bytes || typeof resolveCell !== 'function' ||
      !Number.isSafeInteger(displayPlaces) || displayPlaces < 0 || displayPlaces > 8 ||
      !Number.isSafeInteger(sourceTimeoutMs) || sourceTimeoutMs < 1 || sourceTimeoutMs > 30000) fail('FINANCIAL_VERIFICATION_INPUT_INVALID');
  const ids = claims.map(c => c?.id);
  if (ids.some(id => !text(id, 80)) || new Set(ids).size !== ids.length) fail('FINANCIAL_VERIFICATION_IDS_INVALID');
  signal?.throwIfAborted();
  // Per invocation only: a later verification always reopens the source owner.
  const reads = new Map();
  async function read(ref) {
    signal?.throwIfAborted();
    if (!reads.has(ref)) {
      if (reads.size >= FINANCIAL_VERIFICATION_LIMITS.sourceReads) return {reason: 'SOURCE_READ_LIMIT'};
      const deadline = new AbortController();
      const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
      reads.set(ref, (async () => {
        let timer;
        try {
          const timeout = new Promise(resolve => {timer = setTimeout(() => {deadline.abort(); resolve({reason: 'SOURCE_TIMEOUT'});}, sourceTimeoutMs);});
          const lookup = Promise.resolve().then(() => resolveCell(ref, {signal: combined})).then(value =>
            value === null || value === undefined ? {reason: 'SOURCE_MISSING'} :
              validSource(value, ref) ? {source: structuredClone(value)} : {reason: 'SOURCE_CHANGED_OR_INVALID'},
          () => ({reason: 'SOURCE_UNAVAILABLE'}));
          return await Promise.race([lookup, timeout]);
        } finally {clearTimeout(timer);}
      })());
    }
    const value = await reads.get(ref);
    signal?.throwIfAborted();
    return value;
  }
  async function scalar(claim) {
    const checks = emptyChecks(), reasons = [], sources = [];
    let expected = null, arithmetic = null;
    const finish = () => resultFor(claim, checks, reasons, sources, expected, arithmetic, displayPlaces);
    if (!validScalar(claim)) {reasons.push('CLAIM_INVALID'); return finish();}
    const roles = ['yoy', 'qoq'].includes(claim.operation) ? ['current', 'baseline'] : claim.operation === 'margin' ? ['numerator', 'denominator'] : ['source'];
    const resolved = await Promise.all(roles.map(role => read(claim[role])));
    for (const record of resolved) {if (record.source) sources.push(record.source); else reasons.push(record.reason);}
    if (sources.length !== roles.length) return finish();
    checks.source = 'match';
    // Combining issuers or restatements across documents needs a separate explicit
    // entity/version binding. This v1 never infers that binding from similar text.
    if (new Set(sources.map(s => s.originalSha256)).size > 1) {checks.source = 'unknown'; reasons.push('CROSS_DOCUMENT_BINDING_REQUIRED');}
    checks.metric = sources.every((s, i) => metricMatches(s.cell.rowLabel, claim.operation === 'margin' && i === 1 ? claim.denominatorMetric : claim.metric)) ? 'match' : 'mismatch';
    if (checks.metric === 'mismatch') reasons.push('METRIC_MISMATCH');
    const wantedPeriods = roles.map((_, i) => i === 1 && ['yoy', 'qoq'].includes(claim.operation) ? comparisonPeriod(claim.period, claim.operation) : claim.period);
    const observedPeriods = sources.map(s => financialPeriod(s.cell.header));
    checks.period = wantedPeriods.some(p => p === null) || observedPeriods.some(p => p === null) ? 'unknown' : observedPeriods.every((p, i) => p === wantedPeriods[i]) ? 'match' : 'mismatch';
    if (checks.period !== 'match') reasons.push(checks.period === 'unknown' ? 'PERIOD_UNRESOLVED' : 'PERIOD_MISMATCH');
    const quantities = sources.map(s => ({number: sourceDecimal(s.text), unit: financialUnit(s.cell.unit)}));
    const targetUnit = financialUnit(claim.unit), ratioOperation = ['yoy', 'qoq', 'margin'].includes(claim.operation);
    if (quantities.some(q => !q.number || !q.unit) || !targetUnit) {reasons.push('UNIT_OR_VALUE_UNSUPPORTED'); return finish();}
    if (ratioOperation) {
      checks.unit = claim.unit === '%' && quantities[0].unit.dimension === quantities[1].unit.dimension && quantities[0].unit.dimension !== 'ratio' ? 'match' : 'mismatch';
    } else {
      checks.unit = quantities[0].unit.dimension === targetUnit.dimension ? 'match' : 'unknown';
    }
    if (checks.unit !== 'match') reasons.push(checks.unit === 'mismatch' ? 'UNIT_MISMATCH' : 'UNIT_CONVERSION_UNSUPPORTED');
    if (checkNames.filter(name => name !== 'value').some(name => checks[name] !== 'match')) return finish();
    const values = quantities.map(q => multiply(q.number, q.unit.factor));
    if (ratioOperation) {
      if (values[1].n === 0n) {reasons.push('ZERO_DENOMINATOR'); return finish();}
      if (['yoy', 'qoq'].includes(claim.operation) && values[1].n < 0n) {reasons.push('NEGATIVE_GROWTH_BASE_REQUIRES_POLICY'); return finish();}
      if (claim.operation === 'margin' && values[1].n < 0n) {reasons.push('NEGATIVE_MARGIN_DENOMINATOR'); return finish();}
      expected = multiply(divide(claim.operation === 'margin' ? values[0] : subtract(values[0], values[1]), values[1]), hundred);
      arithmetic = {formula: claim.operation === 'margin' ? 'numerator / denominator * 100' : '(current - baseline) / baseline * 100',
        exactNumerator: expected.n.toString(), exactDenominator: expected.d.toString()};
    } else {
      expected = divide(values[0], targetUnit.factor);
      arithmetic = {formula: 'source * sourceScale / targetScale', exactNumerator: expected.n.toString(), exactDenominator: expected.d.toString()};
    }
    const exactMatch = equal(decimal(claim.value), expected);
    const displayMatch = equal(decimal(claim.value), decimal(rounded(expected, displayPlaces)));
    checks.value = exactMatch || displayMatch ? 'match' : 'mismatch';
    arithmetic.comparison = exactMatch ? 'exact' : displayMatch ? 'host-rounded' : 'mismatch';
    if (checks.value === 'mismatch') reasons.push('VALUE_MISMATCH');
    return finish();
  }

  const results = [];
  for (const claim of claims) {
    if (claim?.operation !== 'chart') {results.push(await scalar(claim)); continue;}
    if (!exact(claim, ['id', 'operation', 'metric', 'unit', 'points']) || !text(claim.metric) || !text(claim.unit, 40) ||
        !Array.isArray(claim.points) || !claim.points.length || claim.points.length > FINANCIAL_VERIFICATION_LIMITS.chartPoints ||
        claim.points.some(p => !exact(p, ['period', 'source', 'value'])) || new Set(claim.points.map(p => p.period)).size !== claim.points.length) {
      results.push(resultFor(claim, emptyChecks(), ['CHART_CLAIM_INVALID'], [], null, null, displayPlaces)); continue;
    }
    const points = [];
    for (const [index, point] of claim.points.entries()) points.push({...await scalar({id: claim.id, operation: 'convert', metric: claim.metric, unit: claim.unit, ...point}), period: point.period, point: index + 1});
    const checks = Object.fromEntries(checkNames.map(key => [key, points.some(p => p.checks[key] === 'mismatch') ? 'mismatch' : points.some(p => p.checks[key] === 'unknown') ? 'unknown' : 'match']));
    results.push({id: claim.id, operation: 'chart', status: status(checks), checks, reasons: [...new Set(points.flatMap(p => p.reasons))], points});
  }
  const counts = {total: results.length, verified: 0, mismatch: 0, unverified: 0};
  for (const result of results) counts[result.status]++;
  const pointResults = results.flatMap(r => r.points ?? []);
  const pointCounts = {total: pointResults.length, verified: 0, mismatch: 0, unverified: 0};
  for (const point of pointResults) pointCounts[point.status]++;
  const report = {schemaVersion: FINANCIAL_VERIFICATION_SCHEMA, scope: 'declared-claims-and-retained-parser-evidence-only',
    publication: 'unchanged', blocking: false, semanticAnswerReview: 'not-performed', originalVisualReview: 'not-performed',
    displayPolicy: {decimalPlaces: displayPlaces, rounding: 'half-away-from-zero', owner: 'host'},
    inputSha256: hash(JSON.stringify(claims)), counts, pointCounts, results};
  return {...report, verificationSha256: hash(JSON.stringify(report))};
}
