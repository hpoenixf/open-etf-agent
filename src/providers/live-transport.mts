import { open, constants, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureSafeDirectory, safeDirectory } from '../storage-files.mjs';
import type { FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { loadLiveConfig } from '../live-config.mts';

export type LiveConfig = Awaited<ReturnType<typeof loadLiveConfig>>;
type ModelConfig = Pick<LiveConfig, 'apiKey' | 'endpoint' | 'model'>;
const statuses = [
  'completed',
  'http-error',
  'network-error',
  'response-error',
  'cancelled'
] as const;
const billingSources = ['free', 'balance', 'go', 'go-plus', 'byok'] as const;
const tokenKeys = ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const;
type Observation = {
  status: (typeof statuses)[number];
  httpStatus: number | null;
  costUsd: number | null;
  listCostUsd: number | null;
  allowanceUsd: number | null;
  billingSource: (typeof billingSources)[number] | null;
  costAnomaly: boolean;
  estimated: boolean;
  tokens: Partial<Record<(typeof tokenKeys)[number], number>>;
};
type Budget = {
  type: 'budget';
  schemaVersion: 'public-live-budget@1';
  capCny: number;
  reserveCny: 100;
  maxRequests: 40;
  perVersionMax: 8;
  conservativeCnyPerUsd: 20;
};
type Scope = { version: string; pin: string; requestBytes: number };
type Reservation = Scope & { type: 'reserved'; id: string; reserveCny: 100 };
type Settlement = { type: 'settled'; id: string; observation: Observation };
type Attempt = Reservation & { observation: Observation | null };

interface ControlledFetchOptions {
  configuration: ModelConfig;
  ledger: Pick<Awaited<ReturnType<typeof openLiveLedger>>, 'reserve' | 'settle'>;
  version: string;
  pin: string;
  sessionId: string;
  fetchImpl?: typeof fetch;
}

const record = (input: unknown): input is Record<string, unknown> =>
  !!input && typeof input === 'object' && !Array.isArray(input);
function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((item) => item === value);
}
function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export async function openLiveLedger({
  directory,
  capCny
}: {
  directory: string;
  capCny?: number;
}) {
  if (capCny !== undefined && (!finite(capCny) || capCny < 100 || capCny > 100000))
    fail('LIVE_COST_LIMIT');
  directory = await ensureSafeDirectory(directory);
  const lockPath = join(directory, 'writer.lock');
  let lock: FileHandle | null = null,
    file: FileHandle | null = null,
    owned: Stats | undefined;
  let closed = false;
  let queue: Promise<unknown> = Promise.resolve();
  async function cleanup() {
    await file?.close();
    file = null;
    if (lock) {
      await lock.close();
      lock = null;
      const current = await lstat(lockPath).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (current?.isFile() && owned && current.dev === owned.dev && current.ino === owned.ino)
        await unlink(lockPath);
    }
  }
  const attempts = new Map<string, Attempt>();
  let header: Budget;
  try {
    try {
      lock = await open(lockPath, 'wx', 0o600);
      owned = await lock.stat();
    } catch (error) {
      if (errorCode(error) === 'EEXIST') fail('LIVE_LEDGER_OWNED');
      throw error;
    }
    file = await open(
      join(directory, 'requests.jsonl'),
      constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
      0o600
    );
    const stat = await file.stat();
    if (!stat.isFile() || stat.mode & 0o077 || stat.size > 2097152) fail('LIVE_LEDGER_INVALID');
    const buffer = Buffer.alloc(2097153);
    let at = 0;
    while (at < buffer.length) {
      const { bytesRead } = await file.read(buffer, at, buffer.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at > 2097152) fail('LIVE_LEDGER_INVALID');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, at));
    if (text && !text.endsWith('\n')) fail('LIVE_LEDGER_INCOMPLETE');
    const events: unknown[] = text.trim()
      ? text
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [];
    if (events.length) {
      const candidate = events.shift();
      if (
        !record(candidate) ||
        candidate.type !== 'budget' ||
        candidate.schemaVersion !== 'public-live-budget@1' ||
        !finite(candidate.capCny) ||
        candidate.capCny < 100 ||
        candidate.capCny > 100000 ||
        (capCny !== undefined && candidate.capCny !== capCny) ||
        candidate.reserveCny !== 100 ||
        candidate.maxRequests !== 40 ||
        candidate.perVersionMax !== 8 ||
        candidate.conservativeCnyPerUsd !== 20
      )
        fail('LIVE_LEDGER_SCOPE');
      header = {
        type: candidate.type,
        schemaVersion: candidate.schemaVersion,
        capCny: candidate.capCny,
        reserveCny: candidate.reserveCny,
        maxRequests: candidate.maxRequests,
        perVersionMax: candidate.perVersionMax,
        conservativeCnyPerUsd: candidate.conservativeCnyPerUsd
      };
      for (const event of events) {
        if (!record(event) || typeof event.id !== 'string') fail('LIVE_LEDGER_INVALID');
        if (event.type === 'reserved') {
          if (
            attempts.has(event.id) ||
            typeof event.version !== 'string' ||
            typeof event.pin !== 'string' ||
            !/^v0[1-5]$/.test(event.version) ||
            !/^([a-f0-9]{40})$/.test(event.pin) ||
            event.reserveCny !== 100 ||
            !count(event.requestBytes) ||
            event.requestBytes > 32768
          )
            fail('LIVE_LEDGER_INVALID');
          attempts.set(event.id, {
            ...event,
            type: event.type,
            id: event.id,
            version: event.version,
            pin: event.pin,
            requestBytes: event.requestBytes,
            reserveCny: event.reserveCny,
            observation: null
          });
        } else if (event.type === 'settled') {
          const attempt = attempts.get(event.id);
          if (!attempt || attempt.observation !== null) fail('LIVE_LEDGER_INVALID');
          attempt.observation = validateObservation(event.observation);
        } else fail('LIVE_LEDGER_INVALID');
      }
    } else {
      header = {
        type: 'budget',
        schemaVersion: 'public-live-budget@1',
        capCny: capCny ?? 100000,
        reserveCny: 100,
        maxRequests: 40,
        perVersionMax: 8,
        conservativeCnyPerUsd: 20
      };
      await file.write(JSON.stringify(header) + '\n');
      await file.sync();
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  const inheritedUnknown = new Set(
    [...attempts.values()].filter((value) => value.observation === null).map((value) => value.id)
  );
  function snapshot() {
    const values = [...attempts.values()].map((value) => ({
      ...structuredClone(value),
      outcome: inheritedUnknown.has(value.id)
        ? 'unknown-from-prior-owner'
        : (value.observation?.status ?? 'reserved-current-owner')
    }));
    return {
      capCny: header.capCny,
      reservedCny: values.length * 100,
      accountedCny: values.reduce(
        (sum, a) =>
          sum + Math.max(100, finite(a.observation?.costUsd) ? a.observation.costUsd * 20 : 0),
        0
      ),
      blocked:
        inheritedUnknown.size > 0 ||
        values.some(
          (a) =>
            a.observation && (a.observation.status !== 'completed' || a.observation.costAnomaly)
        ),
      attempts: values
    };
  }
  function serialize<T>(work: () => Promise<T>) {
    if (closed) fail('LIVE_LEDGER_CLOSED');
    const operation = queue.then(work);
    queue = operation.catch(() => {});
    return operation;
  }
  async function append(event: Reservation | Settlement) {
    await safeDirectory(directory);
    if (!file) fail('LIVE_LEDGER_CLOSED');
    await file.write(JSON.stringify(event) + '\n');
    await file.sync();
  }
  return {
    async reserve({ version, pin, requestBytes }: Scope) {
      return serialize(async () => {
        if (
          !/^v0[1-5]$/.test(version) ||
          !/^([a-f0-9]{40})$/.test(pin) ||
          !count(requestBytes) ||
          requestBytes > 32768
        )
          fail('LIVE_SCOPE');
        const state = snapshot();
        if (state.blocked) fail('PROVIDER_STOPPED');
        if (
          state.attempts.length >= 40 ||
          state.attempts.filter((a) => a.version === version).length >= 8
        )
          fail('LIVE_REQUEST_LIMIT');
        if (state.accountedCny + 100 > header.capCny) fail('LIVE_COST_LIMIT');
        const event: Reservation = {
          type: 'reserved',
          id: randomUUID(),
          version,
          pin,
          requestBytes,
          reserveCny: 100
        };
        await append(event);
        attempts.set(event.id, { ...event, observation: null });
        return event.id;
      });
    },
    async settle(id: string, observation: Observation) {
      return serialize(async () => {
        const attempt = attempts.get(id);
        if (!attempt || attempt.observation !== null) fail('LIVE_LEDGER_IDENTITY');
        observation = validateObservation(observation);
        await append({ type: 'settled', id, observation });
        attempt.observation = observation;
      });
    },
    async snapshot() {
      await queue;
      return snapshot();
    },
    async close() {
      if (closed) return;
      closed = true;
      await queue;
      await cleanup();
    }
  };
}
function validateObservation(value: unknown): Observation {
  if (
    !record(value) ||
    !oneOf(statuses, value.status) ||
    !(
      value.httpStatus === null ||
      (typeof value.httpStatus === 'number' &&
        Number.isInteger(value.httpStatus) &&
        value.httpStatus >= 100 &&
        value.httpStatus <= 599)
    ) ||
    !(value.costUsd === null || finite(value.costUsd)) ||
    !(value.listCostUsd === null || finite(value.listCostUsd)) ||
    !(value.allowanceUsd === null || finite(value.allowanceUsd)) ||
    !(value.billingSource === null || oneOf(billingSources, value.billingSource)) ||
    typeof value.costAnomaly !== 'boolean' ||
    typeof value.estimated !== 'boolean'
  )
    fail('LIVE_OBSERVATION_INVALID');
  const tokens: Observation['tokens'] = {};
  const supplied = record(value.tokens) ? value.tokens : {};
  for (const key of tokenKeys) if (count(supplied[key])) tokens[key] = supplied[key];
  return {
    status: value.status,
    httpStatus: value.httpStatus,
    costUsd: value.costUsd,
    listCostUsd: value.listCostUsd,
    allowanceUsd: value.allowanceUsd,
    billingSource: value.billingSource,
    costAnomaly: value.costAnomaly,
    estimated: value.estimated,
    tokens
  };
}
function usageObservation(response: Response, parsed: unknown) {
  const usage = record(parsed) && record(parsed.usage) ? parsed.usage : undefined;
  const provider = record(usage?.opencode) ? usage.opencode : undefined;
  let costAnomaly = false;
  const money = (object: Record<string, unknown> | undefined, key: string) => {
    if (object?.[key] === undefined) return null;
    if (!finite(object[key])) {
      costAnomaly = true;
      return null;
    }
    return object[key];
  };
  const costUsd = money(usage, 'cost'),
    listCostUsd = money(provider, 'list_cost'),
    allowanceUsd = money(provider, 'allowance');
  let billingSource = provider?.billing_source ?? null;
  if (billingSource !== null && !oneOf(billingSources, billingSource)) {
    costAnomaly = true;
    billingSource = null;
  }
  if (finite(costUsd) && costUsd * 20 > 100) costAnomaly = true;
  return validateObservation({
    status: response.ok ? 'completed' : 'http-error',
    httpStatus: response.status,
    costUsd,
    listCostUsd,
    allowanceUsd,
    billingSource,
    costAnomaly,
    estimated: provider?.estimated === true,
    tokens: usage
  });
}
export function createControlledFetch({
  configuration,
  ledger,
  version,
  pin,
  sessionId,
  fetchImpl = globalThis.fetch
}: ControlledFetchOptions) {
  if (
    typeof configuration?.apiKey !== 'string' ||
    typeof configuration.endpoint !== 'string' ||
    typeof configuration.model !== 'string' ||
    typeof sessionId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(sessionId) ||
    typeof ledger?.reserve !== 'function'
  )
    fail('LIVE_SCOPE');
  return async (url: string | URL | Request, init: RequestInit) => {
    init?.signal?.throwIfAborted();
    let body: unknown;
    try {
      if (typeof init.body !== 'string') fail('LIVE_SCOPE');
      body = JSON.parse(init.body);
    } catch {
      fail('LIVE_SCOPE');
    }
    if (
      String(url) !== configuration.endpoint ||
      init.method !== 'POST' ||
      !record(body) ||
      body.model !== configuration.model ||
      body.stream !== false ||
      body.n !== 1 ||
      !Array.isArray(body.messages) ||
      !Array.isArray(body.tools) ||
      Object.keys(body).some((key) => !['model', 'stream', 'n', 'messages', 'tools'].includes(key))
    )
      fail('LIVE_SCOPE');
    const requestBody = JSON.stringify({ ...body, max_tokens: 2048 });
    const requestBytes = Buffer.byteLength(requestBody);
    if (requestBytes > 32768) fail('LIVE_INPUT_LIMIT');
    const id = await ledger.reserve({ version, pin, requestBytes });
    const controller = new AbortController();
    const abort = () => controller.abort();
    init.signal?.addEventListener('abort', abort, { once: true });
    if (init.signal?.aborted) abort();
    const timer = setTimeout(abort, 60000);
    let settled = false;
    try {
      const response = await fetchImpl(configuration.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          authorization: 'Bearer ' + configuration.apiKey,
          'content-type': 'application/json',
          'user-agent': 'open-etf-agent-validation/0.5',
          'x-opencode-session': sessionId
        },
        body: requestBody
      });
      const reader = response.body?.getReader();
      if (!reader) fail('LIVE_RESPONSE_INVALID');
      const parts: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 262144) {
            await reader.cancel();
            fail('LIVE_RESPONSE_LIMIT');
          }
          parts.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = Buffer.concat(parts);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes(configuration.apiKey)) fail('LIVE_CREDENTIAL_ECHO');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        if (response.ok) fail('LIVE_RESPONSE_INVALID');
        parsed = {};
      }
      const observation = usageObservation(response, parsed);
      await ledger.settle(id, observation);
      settled = true;
      if (observation.costAnomaly) fail('LIVE_COST_ANOMALY');
      return new Response(bytes, {
        status: response.status,
        headers: { 'content-type': 'application/json' }
      });
    } catch (error) {
      const code = errorCode(error);
      if (!settled)
        await ledger.settle(id, {
          status: controller.signal.aborted
            ? 'cancelled'
            : code?.startsWith('LIVE_RESPONSE')
              ? 'response-error'
              : 'network-error',
          httpStatus: null,
          costUsd: null,
          listCostUsd: null,
          allowanceUsd: null,
          billingSource: null,
          costAnomaly: false,
          estimated: false,
          tokens: {}
        });
      if (code?.startsWith('LIVE_')) throw error;
      fail(controller.signal.aborted ? 'LIVE_CANCELLED' : 'LIVE_NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', abort);
    }
  };
}
