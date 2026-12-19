import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const MAX_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_048_576;
const FIELD_NAMES = [
  'observedOn',
  'disclosedOn',
  'value',
  'provider',
  'reference',
  'identityEvidence'
];

function fail(code) {
  throw new Error(code);
}

function boundedInteger(value, min, max, code) {
  if (!Number.isInteger(value) || value < min || value > max) fail(code);
  return value;
}

function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > 256) fail('INVALID_MAPPING');
  const parts = path.split('.');
  if (parts.some((part) => !/^[A-Za-z][A-Za-z0-9_-]*$/.test(part))) fail('INVALID_MAPPING');
  return parts;
}

function readPath(value, path) {
  return safePath(path).reduce((current, key) => current?.[key], value);
}

function validateFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) fail('INVALID_MAPPING');
  if (
    FIELD_NAMES.some((name) => typeof fields[name] !== 'string') ||
    Object.keys(fields).some((key) => !FIELD_NAMES.includes(key))
  )
    fail('INVALID_MAPPING');
  for (const path of Object.values(fields)) safePath(path);
  return fields;
}

function validateCapabilities(capabilities) {
  if (!Array.isArray(capabilities) || capabilities.length < 1 || capabilities.length > 32)
    fail('INVALID_CONFIG');
  const seen = new Set();
  return capabilities.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.metric !== 'string' ||
      !item.metric ||
      seen.has(item.metric)
    )
      fail('INVALID_CONFIG');
    seen.add(item.metric);
    validateFields(item.fields);
    const { fields, ...descriptor } = item;
    return { descriptor, fields };
  });
}

function validateDate(value, optional = false) {
  if (optional && (value === undefined || value === null)) return;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) fail('INVALID_QUERY');
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value)
    fail('INVALID_QUERY');
}

function project(row, fields) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (row.status !== undefined && row.status !== 'available') fail('SOURCE_STATUS_REJECTED');
  const observedOn = readPath(row, fields.observedOn);
  const disclosedOn = readPath(row, fields.disclosedOn);
  const value = readPath(row, fields.value);
  const provider = readPath(row, fields.provider);
  const reference = readPath(row, fields.reference);
  const identityEvidence = readPath(row, fields.identityEvidence);
  if (
    typeof observedOn !== 'string' ||
    (disclosedOn !== null && typeof disclosedOn !== 'string') ||
    typeof value !== 'string' ||
    typeof provider !== 'string' ||
    typeof reference !== 'string' ||
    !['synthetic', 'request-only', 'verified-response'].includes(identityEvidence)
  )
    return null;
  return { observedOn, disclosedOn, value, source: { provider, reference, identityEvidence } };
}

function assertEndpoint(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('INVALID_ENDPOINT');
  }
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '::1', 'localhost'].includes(url.hostname)))
  )
    fail('INVALID_ENDPOINT');
  if (url.port && Number(url.port) > 65535) fail('INVALID_ENDPOINT');
  return url;
}

function fill(value, query) {
  if (typeof value === 'string') {
    const exact = /^\{(on|knownBy|metric)\}$/.exec(value);
    if (exact) return query[exact[1]] ?? null;
    return value.replace(/\{(on|knownBy)\}/g, (_, key) => query[key] ?? '');
  }
  if (Array.isArray(value)) return value.map((entry) => fill(entry, query));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, query)]));
  return value;
}

function validateQuery(query) {
  if (
    !query ||
    typeof query !== 'object' ||
    Array.isArray(query) ||
    Object.keys(query).some((key) => !['on', 'knownBy'].includes(key))
  )
    fail('INVALID_QUERY');
  validateDate(query.on);
  validateDate(query.knownBy, true);
}

async function readHttp(config, query, signal) {
  const url = new URL(config.url);
  const params = fill(config.queryParams ?? {}, query);
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== 'string' && typeof value !== 'number') fail('INVALID_CONFIG');
    url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, {
    method: 'GET',
    signal,
    redirect: 'error',
    headers: { accept: 'application/json' }
  });
  if (!response.ok) fail('SOURCE_FAILED');
  const limit = boundedInteger(config.maxBytes ?? 65_536, 1, MAX_RESPONSE_BYTES, 'INVALID_CONFIG');
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) fail('SOURCE_TOO_LARGE');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      fail('SOURCE_TOO_LARGE');
    }
    chunks.push(value);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail('INVALID_SOURCE_RESPONSE');
  }
  const rows = readPath(parsed, config.responsePath);
  if (
    parsed?.status !== undefined &&
    parsed.status !== 'available' &&
    !(parsed.status === 'missing' && (rows === null || (Array.isArray(rows) && !rows.length)))
  )
    fail('SOURCE_STATUS_REJECTED');
  if (rows === undefined) fail('INVALID_SOURCE_RESPONSE');
  return rows;
}

async function beforeDeadline(operation, ms, code) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(code)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function makeMcp(config) {
  if (
    typeof config.command !== 'string' ||
    !config.command ||
    !Array.isArray(config.args) ||
    config.args.some((arg) => typeof arg !== 'string') ||
    config.args.length > 32 ||
    config.args.some((arg) => arg.length > 8192) ||
    (config.env !== undefined &&
      (!config.env || typeof config.env !== 'object' || Array.isArray(config.env))) ||
    Object.values(config.env ?? {}).some((value) => typeof value !== 'string')
  )
    fail('INVALID_CONFIG');
  const timeoutMs = boundedInteger(config.timeoutMs ?? 10_000, 1, MAX_TIMEOUT_MS, 'INVALID_CONFIG');
  const client = new Client(
    { name: 'fundlix-mapped-connector', version: '1.0.0' },
    { capabilities: {} }
  );
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(config.env ?? {}) },
    stderr: 'ignore'
  });
  try {
    await beforeDeadline(client.connect(transport), timeoutMs, 'SOURCE_TIMEOUT');
  } catch (error) {
    await client.close().catch(() => {});
    fail(error.message === 'SOURCE_TIMEOUT' ? 'SOURCE_TIMEOUT' : 'SOURCE_UNAVAILABLE');
  }
  return { client, transport };
}

async function assertTool(client, name, timeoutMs = 10_000) {
  if (typeof name !== 'string' || !name) fail('INVALID_CONFIG');
  const available = await beforeDeadline(client.listTools(), timeoutMs, 'SOURCE_TIMEOUT');
  if (!available.tools.some((tool) => tool.name === name)) fail('MCP_TOOL_UNAVAILABLE');
}

async function callMcp(client, config, query, signal) {
  const args = fill(config.request, query);
  if (signal?.aborted) fail('SOURCE_TIMEOUT');
  try {
    const response = await client.callTool({ name: config.tool, arguments: args }, undefined, {
      timeout: config.timeoutMs ?? 10_000
    });
    if (response.isError) fail('SOURCE_FAILED');
    if (!response.structuredContent || typeof response.structuredContent !== 'object')
      fail('INVALID_SOURCE_RESPONSE');
    if (Buffer.byteLength(JSON.stringify(response.structuredContent)) > (config.maxBytes ?? 65_536))
      fail('SOURCE_TOO_LARGE');
    const status = response.structuredContent?.status;
    if (status !== undefined && status !== 'available' && status !== 'missing')
      fail('SOURCE_STATUS_REJECTED');
    return response.structuredContent;
  } catch (error) {
    fail(
      signal?.aborted || error.name === 'TimeoutError' || /timed out/i.test(error.message)
        ? 'SOURCE_TIMEOUT'
        : 'SOURCE_FAILED'
    );
  }
}

function timeout(config, query) {
  validateQuery(query);
  const ms = boundedInteger(config.timeoutMs ?? 10_000, 1, MAX_TIMEOUT_MS, 'INVALID_CONFIG');
  return AbortSignal.timeout(ms);
}

export async function openDataConnector(config) {
  if (!config || typeof config !== 'object' || !['mcp', 'http'].includes(config.type))
    fail('INVALID_CONFIG');
  const mapped = validateCapabilities(config.capabilities);
  const timeoutMs = boundedInteger(config.timeoutMs ?? 10_000, 1, MAX_TIMEOUT_MS, 'INVALID_CONFIG');
  boundedInteger(config.maxBytes ?? 65_536, 1, MAX_RESPONSE_BYTES, 'INVALID_CONFIG');

  let client;
  if (config.type === 'mcp') {
    if (
      !config.request ||
      typeof config.request !== 'object' ||
      Array.isArray(config.request) ||
      mapped.length !== 1
    )
      fail('INVALID_CONFIG');
    client = (await makeMcp(config)).client;
    try {
      await assertTool(client, config.tool, timeoutMs);
    } catch (error) {
      await client.close().catch(() => {});
      fail(error.message === 'SOURCE_TIMEOUT' ? 'SOURCE_TIMEOUT' : 'SOURCE_UNAVAILABLE');
    }
  } else {
    assertEndpoint(config.url);
    if (config.method !== undefined && config.method !== 'GET') fail('INVALID_CONFIG');
    safePath(config.responsePath);
    if (
      !config.queryParams ||
      typeof config.queryParams !== 'object' ||
      Array.isArray(config.queryParams)
    )
      fail('INVALID_CONFIG');
    if (mapped.length > 1 && !Object.values(config.queryParams).includes('{metric}'))
      fail('INVALID_CONFIG');
    for (const key of Object.keys(config.queryParams))
      if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) fail('INVALID_CONFIG');
  }
  let closed = false;
  const provider = {
    capabilities: mapped.map(({ descriptor }) => descriptor),
    async query(metric, query) {
      if (closed) fail('SOURCE_CLOSED');
      validateQuery(query);
      const entry = mapped.find(({ descriptor }) => descriptor.metric === metric);
      if (!entry) fail('UNKNOWN_METRIC');
      const signal = timeout(config, query);
      let result;
      try {
        result =
          config.type === 'mcp'
            ? await callMcp(client, config, query, signal)
            : await readHttp(config, { ...query, metric }, signal);
      } catch (error) {
        if (
          error.message === 'SOURCE_TIMEOUT' ||
          error.name === 'TimeoutError' ||
          error.name === 'AbortError'
        )
          fail('SOURCE_TIMEOUT');
        throw error;
      }
      const candidates =
        config.type === 'mcp' ? readPath(result, config.responsePath ?? 'observation') : result;
      const rows = Array.isArray(candidates) ? candidates : candidates == null ? [] : [candidates];
      if (mapped.length > 1 && rows.some((row) => row?.metric !== metric))
        fail('INVALID_SOURCE_RESPONSE');
      if (rows.length > 1) fail('AMBIGUOUS_SOURCE_RESULT');
      const sourceStatus = config.type === 'mcp' ? result.status : rows[0]?.status;
      if (sourceStatus !== undefined && !['available', 'missing'].includes(sourceStatus))
        fail('SOURCE_STATUS_REJECTED');
      if (sourceStatus === 'available' && rows.length !== 1) fail('INVALID_SOURCE_RESPONSE');
      if (sourceStatus === 'missing' && rows.length !== 0) fail('INVALID_SOURCE_RESPONSE');
      const projected = rows.map((row) => project(row, entry.fields));
      if (projected.some((row) => !row)) fail('INVALID_SOURCE_RESPONSE');
      if (projected.length && projected[0].observedOn !== query.on) fail('INVALID_SOURCE_RESPONSE');
      return projected;
    }
  };
  return {
    provider,
    async close() {
      if (closed) return;
      closed = true;
      if (client) await client.close().catch(() => {});
    }
  };
}

export async function readUntrustedMcpText(config, request = {}) {
  if (!config || config.type !== 'mcp') fail('INVALID_CONFIG');
  const timeoutMs = boundedInteger(config.timeoutMs ?? 10_000, 1, MAX_TIMEOUT_MS, 'INVALID_CONFIG');
  const { client } = await makeMcp(config);
  try {
    await assertTool(client, config.tool, timeoutMs);
    const response = await client.callTool({ name: config.tool, arguments: request }, undefined, {
      timeout: timeoutMs
    });
    if (response.isError) fail('SOURCE_FAILED');
    const blocks = (response.content ?? []).filter((block) => block.type === 'text');
    if (
      blocks.length > 32 ||
      blocks.some(
        (block) =>
          typeof block.text !== 'string' || Buffer.byteLength(block.text) > MAX_RESPONSE_BYTES
      )
    )
      fail('SOURCE_TOO_LARGE');
    const total = blocks.reduce((size, block) => size + Buffer.byteLength(block.text), 0);
    if (total > MAX_RESPONSE_BYTES) fail('SOURCE_TOO_LARGE');
    return blocks.map((block) => block.text);
  } catch {
    fail('SOURCE_FAILED');
  } finally {
    await client.close().catch(() => {});
  }
}
