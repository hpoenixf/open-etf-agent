import { open, constants, rename, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from './storage-files.mjs';
import { sha256 } from './source.mjs';

const failures = new WeakSet();
export const mcpFailure = code => { const error = Object.assign(new Error(code), { code }); failures.add(error); return error; };
export const isMcpFailure = error => error !== null && typeof error === 'object' && failures.has(error);
export const mcpCanonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export const mcpIdentity = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const fail = code => { throw mcpFailure(code); };
const MAX_BYTES = 1048576;

async function readJson(directory, filename, missing = false) {
  await safeDirectory(directory); let file;
  try {
    file = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES) fail('MCP_STATE_INVALID');
    const bytes = Buffer.alloc(MAX_BYTES + 1); let length = 0;
    while (length < bytes.length) { const { bytesRead } = await file.read(bytes, length, bytes.length - length); if (!bytesRead) break; length += bytesRead; }
    if (length > MAX_BYTES) fail('MCP_STATE_INVALID');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } catch (error) { if (missing && error.code === 'ENOENT') return null; throw mcpFailure('MCP_STATE_UNAVAILABLE'); }
  finally { await file?.close(); }
}

async function immutable(directory, filename, value) {
  const bytes = Buffer.from(mcpCanonical(value));
  if (bytes.length > MAX_BYTES) fail('MCP_STATE_INVALID');
  try {
    await publishImmutable(directory, filename, bytes);
    // The no-reissue claim must survive a host crash before the transport send.
    const dir = await open(directory, 'r'); try { await dir.sync(); } finally { await dir.close(); }
    return true;
  }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
}

/** Metadata only: original tool results continue to live in the existing Host/Session.
 * Immutable dispatch claims provide a cross-process no-reissue fence. A missing
 * settlement is unknown, including a crash before the actual transport send. */
export async function openMcpConnectionStore({ projectDir, projectId }) {
  if (!mcpIdentity(projectId)) fail('MCP_PROJECT_ID_INVALID');
  const root = await ensureSafeDirectory(join(await safeDirectory(projectDir), 'mcp-connections'));
  const runs = await ensureSafeDirectory(join(root, 'runs'));
  const calls = await ensureSafeDirectory(join(root, 'calls'));
  const identity = { schemaVersion: 'mcp-project@1', projectId };
  await immutable(root, 'identity.json', identity);
  if (mcpCanonical(await readJson(root, 'identity.json')) !== mcpCanonical(identity)) fail('MCP_PROJECT_MISMATCH');
  const runName = runId => { if (!mcpIdentity(runId)) fail('MCP_RUN_ID_INVALID'); return sha256(runId); };
  const callName = (runId, callId) => { if (!mcpIdentity(callId)) fail('MCP_CALL_ID_INVALID'); return runName(runId) + '-' + sha256(callId); };

  async function grants() {
    const value = await readJson(root, 'grants.json', true) ?? { schemaVersion: 'mcp-grants@1', projectId, connections: {} };
    if (value.schemaVersion !== 'mcp-grants@1' || value.projectId !== projectId || !value.connections || Array.isArray(value.connections)) fail('MCP_STATE_INVALID');
    return value;
  }
  async function grant(connectionId, value) {
    await safeDirectory(root); let lock, temp, file;
    try {
      try { lock = await open(join(root, 'grants.lock'), 'wx', 0o600); }
      catch (error) { if (error.code === 'EEXIST') fail('MCP_PROJECT_BUSY'); throw error; }
      const current = await grants(); current.connections[connectionId] = value;
      temp = join(root, '.grants-' + randomUUID()); file = await open(temp, 'wx', 0o600);
      await file.writeFile(mcpCanonical(current)); await file.sync(); await file.close(); file = null;
      await safeDirectory(root); await rename(temp, join(root, 'grants.json')); temp = null;
      const directory = await open(root, 'r'); try { await directory.sync(); } finally { await directory.close(); }
    } finally {
      await file?.close(); if (temp) await unlink(temp).catch(() => {});
      if (lock) { await lock.close(); await unlink(join(root, 'grants.lock')); }
    }
  }
  async function readRun(runId) {
    const value = await readJson(runs, runName(runId) + '.json', true);
    if (value && (value.schemaVersion !== 'mcp-run@1' || value.projectId !== projectId || value.runId !== runId)) fail('MCP_RUN_IDENTITY_MISMATCH');
    return value;
  }
  async function recordRun(snapshot) {
    const filename = runName(snapshot.runId) + '.json';
    if (!await immutable(runs, filename, snapshot)) return readRun(snapshot.runId);
    return snapshot;
  }
  async function invocation(runId, callId) {
    const name = callName(runId, callId), dispatch = await readJson(calls, name + '.dispatch.json', true);
    if (!dispatch) return null;
    const settlement = await readJson(calls, name + '.settled.json', true);
    if (dispatch.runId !== runId || dispatch.callId !== callId || dispatch.projectId !== projectId ||
        dispatch.schemaVersion !== 'mcp-dispatch@1' || settlement && (settlement.dispatchHash !== sha256(mcpCanonical(dispatch)) ||
        !['succeeded', 'failed', 'unknown'].includes(settlement.status))) fail('MCP_CALL_IDENTITY_MISMATCH');
    return { dispatch, settlement, status: settlement?.status ?? 'unknown' };
  }
  return {
    grants, grant, readRun, recordRun, invocation,
    async effect(requestHash) {
      if (!/^[a-f0-9]{64}$/.test(requestHash)) fail('MCP_CALL_IDENTITY_MISMATCH');
      const value = await readJson(calls, 'effect-' + requestHash + '.json', true);
      if (value && (value.projectId !== projectId || value.requestHash !== requestHash || value.schemaVersion !== 'mcp-effect-fence@1')) fail('MCP_CALL_IDENTITY_MISMATCH');
      return value;
    },
    async claimEffect({ requestHash, runId, callId }) {
      return immutable(calls, 'effect-' + requestHash + '.json', { schemaVersion: 'mcp-effect-fence@1', projectId, requestHash, runId, callId });
    },
    async failure(runId, callId) { return readJson(calls, callName(runId, callId) + '.failure.json', true); },
    async recordFailure(receipt) {
      const filename = callName(receipt.runId, receipt.callId) + '.failure.json';
      if (!await immutable(calls, filename, receipt) && mcpCanonical(await readJson(calls, filename)) !== mcpCanonical(receipt)) fail('MCP_FAILURE_RECEIPT_CONFLICT');
      return receipt;
    },
    async claim(dispatch) {
      return immutable(calls, callName(dispatch.runId, dispatch.callId) + '.dispatch.json', dispatch);
    },
    async settle(dispatch, result) {
      const value = { schemaVersion: 'mcp-settlement@1', dispatchHash: sha256(mcpCanonical(dispatch)), ...result };
      if (!await immutable(calls, callName(dispatch.runId, dispatch.callId) + '.settled.json', value)) {
        const existing = await invocation(dispatch.runId, dispatch.callId);
        if (mcpCanonical(existing.settlement) !== mcpCanonical(value)) fail('MCP_SETTLEMENT_CONFLICT');
      }
    },
    async history(runId) {
      const snapshot = await readRun(runId); if (!snapshot) fail('MCP_RUN_NOT_FOUND');
      const prefix = runName(runId) + '-', files = await readdir(calls);
      const selected = files.filter(file => file.startsWith(prefix) && /^[a-f0-9]{64}-[a-f0-9]{64}\.dispatch\.json$/.test(file));
      if (selected.length > 4096) fail('MCP_HISTORY_LIMIT');
      const invocations = [];
      for (const file of selected.sort()) {
        const dispatch = await readJson(calls, file);
        const record = await invocation(runId, dispatch.callId);
        invocations.push({ callId: dispatch.callId, tool: dispatch.tool, connectionId: dispatch.connectionId,
          effect: dispatch.effect, contractHash: dispatch.contractHash, requestHash: dispatch.requestHash,
          status: record.status, startedAt: dispatch.startedAt, ...(record.settlement ? {
            finishedAt: record.settlement.finishedAt, ...(record.settlement.code ? { code: record.settlement.code } : {})
          } : {}) });
      }
      return { schemaVersion: 'mcp-run-history@1', projectId, runId,
        snapshotHash: sha256(mcpCanonical(snapshot)), connections: snapshot.connections, invocations };
    }
  };
}
