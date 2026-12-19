import { randomUUID } from 'node:crypto';

function check(condition, code = 'INVALID_RESULT') {
  if (!condition) throw new Error(code);
}
function text(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
}
function date(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
function normalize(input) {
  check(
    input &&
      Object.hasOwn(input, 'on') &&
      date(input.on) &&
      (input.knownBy === undefined || input.knownBy === null || date(input.knownBy)) &&
      Object.keys(input).every((k) => k === 'on' || k === 'knownBy'),
    'INVALID_QUERY'
  );
  return Object.freeze({ on: input.on, knownBy: input.knownBy ?? null });
}
function capability(connection, raw) {
  const { metric, title, revision, subject, unit, currency, basis } = raw ?? {};
  check(
    [connection, metric, title, revision, subject, unit, basis].every(text) &&
      (currency === null || (typeof currency === 'string' && /^[A-Z]{3}$/.test(currency))),
    'INVALID_CAPABILITY'
  );
  return Object.freeze({
    connection,
    metric,
    title,
    revision,
    subject,
    unit,
    currency,
    basis,
    shape: 'timeseries',
    handle: randomUUID()
  });
}
function observation(row) {
  const { observedOn, disclosedOn, value, source } = row ?? {};
  const { provider, reference, identityEvidence } = source ?? {};
  check(
    (row?.status === undefined || row.status === 'available') &&
      date(observedOn) &&
      (disclosedOn === null || date(disclosedOn)) &&
      typeof value === 'string' &&
      /^-?\d{1,32}(\.\d{1,32})?$/.test(value) &&
      text(provider) &&
      text(reference) &&
      ['synthetic', 'request-only', 'verified-response'].includes(identityEvidence)
  );
  return { observedOn, disclosedOn, value, source: { provider, reference, identityEvidence } };
}
function result(cap, { on, knownBy }, rows) {
  check(Array.isArray(rows) && rows.length <= 1);
  const base = { ...cap, on, knownBy };
  if (!rows.length) return { ...base, status: 'missing', value: null };
  const row = observation(rows[0]);
  check(row.observedOn === on);
  if (knownBy && (!row.disclosedOn || row.disclosedOn > knownBy))
    return { ...base, status: 'not-yet-disclosed', value: null };
  return { ...base, ...row, status: 'available' };
}

export function createBridge(connections) {
  let catalog;
  function refresh(providers) {
    const next = new Map();
    for (const [connection, provider] of Object.entries(providers)) {
      check(
        Array.isArray(provider?.capabilities) && typeof provider.query === 'function',
        'INVALID_PROVIDER'
      );
      const metrics = new Set();
      for (const raw of provider.capabilities) {
        const cap = capability(connection, raw);
        check(!metrics.has(cap.metric), 'DUPLICATE_METRIC');
        metrics.add(cap.metric);
        next.set(cap.handle, { cap, read: provider.query.bind(provider) });
      }
    }
    catalog = next;
  }
  refresh(connections);
  function describe(handle) {
    check(catalog.has(handle), 'UNKNOWN_HANDLE');
    return catalog.get(handle).cap;
  }
  function search(term = '') {
    const needle = term.toLowerCase();
    return Array.from(catalog.values(), (entry) => entry.cap).filter((cap) =>
      [cap.metric, cap.title, cap.subject, cap.connection].some((field) =>
        field.toLowerCase().includes(needle)
      )
    );
  }
  async function query(handle, input) {
    const cap = describe(handle);
    const args = normalize(input);
    const { read } = catalog.get(handle);
    let rows;
    try {
      rows = await read(cap.metric, args);
    } catch {
      throw new Error('SOURCE_FAILED');
    }
    describe(handle);
    return result(cap, args, rows);
  }
  return { refresh, search, describe, query };
}

export function localProvider(series) {
  check(Array.isArray(series), 'INVALID_FILE');
  const index = new Map();
  const capabilities = series.map((item) => {
    check(Array.isArray(item?.rows), 'INVALID_FILE');
    const days = new Map();
    for (const raw of item.rows) {
      const row = observation(raw);
      check(!days.has(row.observedOn));
      days.set(row.observedOn, row);
    }
    index.set(item.metric, days);
    return capability('local', item);
  });
  return {
    capabilities,
    query(metric, { on }) {
      const row = index.get(metric)?.get(on);
      return row ? [row] : [];
    }
  };
}
