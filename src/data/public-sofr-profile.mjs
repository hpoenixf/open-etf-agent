// Host-selected, read-only profile. The model can select a date, not a URL, secret or dataset.
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
export const PROFILE = 'astra-public-sofr@1';
export const TOOL = 'read_public_sofr';
const toolSpec = Object.freeze({
  name: TOOL,
  description:
    'Read the New York Fed SOFR percentage for the approved effective date. Missing dates have no value.',
  parameters: {
    type: 'object',
    properties: { on: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
    required: ['on'],
    additionalProperties: false
  }
});
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
export const isSofrDate = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export const publicSofrToolSpec = () => structuredClone(toolSpec);
export const expectedSofrSource = (on) =>
  'https://markets.newyorkfed.org/api/rates/secured/sofr/search.json?startDate=' +
  on +
  '&endDate=' +
  on;
export const scopedProfile = Object.freeze({
  profile: PROFILE,
  source: 'nyfed-sofr',
  allowPublicNetwork: true,
  model: 'gpt-6.3-astra',
  datasetReads: 1
});
export function validatePublicDataProfile(value) {
  if (!isDeepStrictEqual(value, scopedProfile)) fail('PUBLIC_DATA_PROFILE_INVALID');
}
// Never construct a connection on import, discovery or an absent grant.
const hosts = new WeakMap();
export function publicSofrWebAuthority({ signal, fetchImpl }) {
  const host = Object.freeze({});
  hosts.set(host, { signal, fetchImpl });
  return host;
}
export const getPublicSofrWebAuthority = (host) => hosts.get(host);
const members = new WeakSet();
export const isPublicSofrRun = (run) => members.has(run);
export function openPublicSofrRun({ profile, runId, requestedOn, authorized, fetchImpl }) {
  validatePublicDataProfile(profile);
  if (
    typeof authorized !== 'function' ||
    authorized() !== true ||
    typeof runId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(runId) ||
    !isSofrDate(requestedOn)
  )
    fail('PUBLIC_DATA_SCOPE_INVALID');
  let used = false,
    observed = null;
  const run = Object.freeze({
    runId,
    requestedOn,
    current: () => authorized() === true,
    spec: publicSofrToolSpec(),
    phase(input) {
      if (authorized() !== true) fail('PUBLIC_DATA_ACCESS_REVOKED');
      if (
        !Array.isArray(input.messages) ||
        input.messages.length > 32 ||
        !input.messages.some((m) => m.role === 'user')
      )
        fail('PUBLIC_DATA_TURN_INVALID');
      const first = input.messages.findIndex((m) => m.role !== 'system' && m.role !== 'user');
      if (first === -1 && !input.finalOnly && isDeepStrictEqual(input.tools, [toolSpec])) return 1;
      if (
        first === -1 ||
        ![true, false, undefined].includes(input.finalOnly) ||
        (!isDeepStrictEqual(input.tools, []) && !isDeepStrictEqual(input.tools, [toolSpec])) ||
        input.messages.length !== first + 2 ||
        !observed
      )
        fail('PUBLIC_DATA_TURN_INVALID');
      const [reply, result] = input.messages.slice(first),
        call = reply.calls?.[0];
      if (
        reply.role !== 'assistant' ||
        !Array.isArray(reply.calls) ||
        reply.calls.length !== 1 ||
        call?.name !== TOOL ||
        !isDeepStrictEqual(call.arguments, { on: requestedOn }) ||
        result.role !== 'tool' ||
        result.callId !== call.id ||
        result.result?.callId !== call.id ||
        result.result.status !== 'succeeded' ||
        result.result.dispatched !== true ||
        !isDeepStrictEqual(result.result.value, observed) ||
        observed.callId !== call.id
      )
        fail('PUBLIC_DATA_EVIDENCE_MISMATCH');
      return 2;
    },
    async execute(call, { signal } = {}) {
      if (authorized() !== true) fail('PUBLIC_DATA_ACCESS_REVOKED');
      if (
        call?.name !== TOOL ||
        !/^call_[A-Za-z0-9_-]{1,128}$/.test(call.id) ||
        !isDeepStrictEqual(call.arguments, { on: requestedOn })
      )
        fail('PUBLIC_DATA_CALL_SCOPE');
      if (used) fail('PUBLIC_DATA_BUDGET');
      used = true;
      signal?.throwIfAborted();
      const { readSofr } = await import('@fundlix/data');
      const result = await readSofr(requestedOn, { ...(fetchImpl ? { fetchImpl } : {}), signal });
      signal?.throwIfAborted();
      if (authorized() !== true) fail('PUBLIC_DATA_ACCESS_REVOKED');
      if (
        result.series !== 'SOFR' ||
        result.unit !== 'percent' ||
        result.requestedOn !== requestedOn ||
        result.source !== expectedSofrSource(requestedOn)
      )
        fail('PUBLIC_DATA_SOURCE_MISMATCH');
      // Carry unavailable/missing without synthesizing zero or a previous day.
      const evidence = {
        runId,
        callId: call.id,
        tool: TOOL,
        source: result.source,
        requestedOn,
        observedOn: result.observedOn,
        status: result.status,
        unit: result.unit,
        value: result.value,
        retrievedAt: result.retrievedAt
      };
      observed = structuredClone(evidence);
      return structuredClone(evidence);
    },
    verify(originalToolOutput) {
      if (authorized() !== true) fail('PUBLIC_DATA_ACCESS_REVOKED');
      if (!observed || !isDeepStrictEqual(observed, originalToolOutput))
        fail('PUBLIC_DATA_EVIDENCE_MISMATCH');
      return {
        ...structuredClone(observed),
        sha256: createHash('sha256').update(JSON.stringify(observed)).digest('hex')
      };
    }
  });
  members.add(run);
  return run;
}

// This is read-only projection of the checkpoint and original publication binding.
// It never opens a vendor, repeats a tool, or upgrades an unavailable value.
export function readPublicSofrEvidence(run, requestedOn) {
  if (
    !isSofrDate(requestedOn) ||
    run?.status !== 'completed' ||
    run.runId !== run.rootId ||
    run.rootUsage?.model !== 2 ||
    run.rootUsage?.tool !== 1 ||
    !Array.isArray(run.snapshot?.messages)
  )
    return null;
  const messages = run.snapshot.messages;
  const toolTurns = messages.filter((m) => m.role === 'tool');
  const result = toolTurns[0]?.result;
  const call = messages.find((m) => m.role === 'assistant' && Array.isArray(m.calls))?.calls;
  const v = result?.value;
  if (
    toolTurns.length !== 1 ||
    result.status !== 'succeeded' ||
    result.dispatched !== true ||
    call?.length !== 1 ||
    call[0]?.id !== result.callId ||
    call[0]?.name !== TOOL ||
    !isDeepStrictEqual(call[0]?.arguments, { on: requestedOn }) ||
    toolTurns[0].callId !== result.callId ||
    v?.runId !== run.runId ||
    v.callId !== result.callId ||
    v.tool !== TOOL ||
    v.source !== expectedSofrSource(requestedOn) ||
    v.requestedOn !== requestedOn ||
    v.unit !== 'percent' ||
    typeof v.status !== 'string' ||
    (['available', 'missing'].includes(v.status)
      ? !Number.isFinite(Date.parse(v.retrievedAt))
      : v.retrievedAt !== null) ||
    (v.status === 'available'
      ? v.observedOn !== requestedOn ||
        typeof v.value !== 'string' ||
        !/^-?\d+(?:\.\d+)?$/.test(v.value)
      : v.observedOn !== null || v.value !== null)
  )
    return null;
  const { runId, callId, tool, source, observedOn, status, unit, value, retrievedAt } = v;
  return { runId, callId, tool, source, requestedOn, observedOn, status, unit, value, retrievedAt };
}
