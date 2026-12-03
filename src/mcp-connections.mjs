import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { randomUUID } from 'node:crypto';
import { sha256 } from './source.mjs';
import { mcpFailure, isMcpFailure, mcpCanonical, mcpIdentity, openMcpConnectionStore } from './mcp-connections-store.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,23}$/.test(value);
const fail = code => { throw mcpFailure(code); };
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const MAX_CATALOG_BYTES = 262144, MAX_RESULT_BYTES = 1048576;
const safeCode = (error, fallback) => typeof error?.code === 'string' && /^MCP_[A-Z_]+$/.test(error.code) ? error.code : fallback;
function json(value, maximum) {
  let bytes; try { bytes = mcpCanonical(value); } catch { fail('MCP_INVALID_JSON'); }
  if (!bytes || Buffer.byteLength(bytes) > maximum) fail('MCP_CONTENT_LIMIT');
  return JSON.parse(bytes);
}
function descriptor(tool) {
  if (!id(tool?.name) || !object(tool.inputSchema) || tool.inputSchema.type !== 'object' ||
      tool.description !== undefined && typeof tool.description !== 'string') fail('MCP_INVALID_INVENTORY');
  return json({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}), ...(tool.annotations ? { annotations: tool.annotations } : {}) }, 65536);
}
const fingerprint = tool => sha256(mcpCanonical(tool));
const bindingOwners = new WeakMap();
const isolatedCodes = new Set(['MCP_CONNECTION_UNAVAILABLE', 'MCP_CONNECTION_CHANGED', 'MCP_SCHEMA_CHANGED', 'MCP_TOOL_REMOVED',
  'MCP_DISCOVERY_FAILED', 'MCP_PROTOCOL_ERROR', 'MCP_CONNECTION_CLOSED', 'MCP_INVALID_INVENTORY', 'MCP_INVENTORY_LIMIT',
  'MCP_DUPLICATE_TOOL', 'MCP_CALL_OUTCOME_UNKNOWN', 'MCP_TOOL_FAILED', 'MCP_CAPABILITIES_PENDING']);

// Only original bindings created below can supply this proof. Lookalike error
// strings or properties on arbitrary extensions cannot change Runtime policy.
export async function captureMcpConnectionFailure(binding, call, error, { status, dispatched, runId } = {}) {
  const owner = bindingOwners.get(binding);
  if (!owner || owner.runId !== runId || !isMcpFailure(error) || !isolatedCodes.has(error.code) || call?.name !== owner.tool.name || !mcpIdentity(call.id)) return null;
  const requestHash = fingerprint({ tool: call.name, arguments: call.arguments }), invocation = await owner.store.invocation(owner.runId, call.id);
  if (invocation && (invocation.dispatch.requestHash !== requestHash || invocation.dispatch.contractHash !== owner.tool.contractHash ||
      invocation.status === 'succeeded')) return null;
  const receipt = { schemaVersion: 'mcp-local-failure@1', projectId: owner.projectId, runId, callId: call.id,
    tool: call.name, connectionId: owner.tool.connectionId, contractHash: owner.tool.contractHash,
    requestHash, effect: owner.tool.effect, code: error.code, hostStatus: status, hostDispatched: dispatched,
    dispatchReserved: Boolean(invocation), outcome: invocation?.status ?? 'unavailable' };
  return owner.store.recordFailure(receipt);
}
export async function verifyMcpConnectionFailure(binding, call, result, runId) {
  const owner = bindingOwners.get(binding), proof = result?.connectionFailure;
  if (!owner || !proof || runId !== owner.runId || call?.name !== owner.tool.name || result.callId !== call.id ||
      proof.runId !== runId || proof.callId !== call.id || proof.tool !== call.name || proof.projectId !== owner.projectId ||
      proof.contractHash !== owner.tool.contractHash || proof.effect !== owner.tool.effect ||
      proof.hostStatus !== result.status || proof.hostDispatched !== result.dispatched || proof.code !== result.error ||
      proof.requestHash !== fingerprint({ tool: call.name, arguments: call.arguments }) || !isolatedCodes.has(proof.code)) return null;
  const stored = await owner.store.failure(runId, call.id);
  if (mcpCanonical(stored) !== mcpCanonical(proof)) return null;
  const invocation = await owner.store.invocation(runId, call.id);
  if (Boolean(invocation) !== proof.dispatchReserved || (invocation?.status ?? 'unavailable') !== proof.outcome) return null;
  return structuredClone(proof);
}

/** Host-owned connection factories only. Credentials, URLs and process arguments
 * are not accepted from model calls or persisted in the connection receipts.
 * Discovery never grants a tool; explicit project enablement pins its contract.
 * Returned extensions use the existing Tool Host registry and result storage. */
export async function openMcpConnections({ projectDir, projectId, connections, timeoutMs = 2000 } = {}) {
  if (!Array.isArray(connections) || connections.length > 8 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 60000) fail('MCP_CONFIG_INVALID');
  const state = new Map(), validators = new Map(), active = new Set(); let closed = false;
  for (const config of connections) {
    if (!id(config?.id) || state.has(config.id) || typeof config.createTransport !== 'function' ||
        typeof config.serverName !== 'string' || !config.serverName || config.serverName.length > 128 ||
        !Array.isArray(config.tools) || config.tools.length > 16) fail('MCP_CONFIG_INVALID');
    const methods = new Map();
    for (const method of config.tools) {
      if (!id(method?.name) || methods.has(method.name) || !['read-only', 'side-effect'].includes(method.effect) ||
          method.validate !== undefined && typeof method.validate !== 'function' ||
          method.validateResult !== undefined && typeof method.validateResult !== 'function' ||
          method.sourceResult !== undefined && typeof method.sourceResult !== 'boolean' ||
          method.sourceResult && typeof method.validateResult !== 'function') fail('MCP_CONFIG_INVALID');
      methods.set(method.name, Object.freeze({ ...method }));
    }
    state.set(config.id, { config: Object.freeze({ ...config }), methods, client: null, transport: null,
      generation: null, inventoryEpoch: 0, tools: [], inventoryHash: null, status: 'unchecked', change: { added: [], removed: [], changed: [] }, error: null });
  }
  const store = await openMcpConnectionStore({ projectDir, projectId });
  const get = connectionId => { const value = state.get(connectionId); if (!value) fail('MCP_CONNECTION_NOT_FOUND'); return value; };
  const available = entry => !closed && entry.client && ['ready', 'capabilities-changed'].includes(entry.status);
  function schemaValidator(schema) {
    const hash = fingerprint(schema);
    if (!validators.has(hash)) {
      try { validators.set(hash, new AjvJsonSchemaValidator().getValidator(schema)); }
      catch { fail('MCP_UNSUPPORTED_SCHEMA'); }
    }
    return validators.get(hash);
  }
  async function inventory(entry, signal) {
    let cursor, pages = 0; const cursors = new Set(), names = new Set(), tools = [];
    do {
      if (++pages > 8) fail('MCP_INVENTORY_LIMIT');
      const response = await entry.client.listTools(cursor === undefined ? undefined : { cursor }, { timeout: timeoutMs, signal });
      if (!Array.isArray(response.tools) || tools.length + response.tools.length > 64) fail('MCP_INVENTORY_LIMIT');
      for (const candidate of response.tools) {
        const tool = descriptor(candidate);
        if (names.has(tool.name)) fail('MCP_DUPLICATE_TOOL'); names.add(tool.name); tools.push(tool);
      }
      json(tools, MAX_CATALOG_BYTES);
      cursor = response.nextCursor;
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 256 || cursors.has(cursor))) fail('MCP_INVENTORY_LIMIT');
      if (cursor !== undefined) cursors.add(cursor);
    } while (cursor !== undefined);
    return tools.sort((a, b) => a.name.localeCompare(b.name));
  }
  function updateInventory(entry, tools) {
    const before = new Map(entry.tools.map(tool => [tool.name, fingerprint(tool)]));
    const after = new Map(tools.map(tool => [tool.name, fingerprint(tool)]));
    entry.change = { added: [...after.keys()].filter(name => !before.has(name)), removed: [...before.keys()].filter(name => !after.has(name)),
      changed: [...after.keys()].filter(name => before.has(name) && before.get(name) !== after.get(name)) };
    const nextHash = fingerprint(tools);
    if (entry.inventoryHash !== null && nextHash !== entry.inventoryHash) entry.inventoryEpoch++;
    entry.tools = tools; entry.inventoryHash = nextHash;
  }
  async function retire(entry) {
    const client = entry.client, transport = entry.transport; entry.client = null; entry.transport = null;
    try { await client?.close(); } catch {} try { await transport?.close(); } catch {}
  }
  async function refresh(entry, signal) {
    if (!available(entry)) fail('MCP_CONNECTION_UNAVAILABLE');
    const current = entry.client, epoch = entry.inventoryEpoch;
    try {
      const tools = await inventory(entry, signal);
      if (entry.client !== current) fail('MCP_CONNECTION_CHANGED');
      if (entry.inventoryEpoch !== epoch) fail('MCP_CAPABILITIES_PENDING');
      updateInventory(entry, tools);
      const verifiedEpoch = entry.inventoryEpoch;
      const grant = (await store.grants()).connections[entry.config.id];
      if (entry.inventoryEpoch !== verifiedEpoch) fail('MCP_CAPABILITIES_PENDING');
      entry.status = grant?.enabled && Object.entries(grant.tools).some(([name, hash]) => tools.every(tool => tool.name !== name || fingerprint(tool) !== hash))
        ? 'capabilities-changed' : 'ready';
      return { tools, epoch: verifiedEpoch };
    } catch (error) {
      if (error.code === 'MCP_CAPABILITIES_PENDING') { entry.status = 'capabilities-changed'; entry.error = error.code; throw error; }
      entry.status = 'unavailable'; entry.error = safeCode(error, 'MCP_DISCOVERY_FAILED');
      await retire(entry); throw mcpFailure(entry.error);
    }
  }
  async function inspect(connectionId) {
    const entry = get(connectionId), grant = (await store.grants()).connections[connectionId];
    return { connectionId, status: entry.status, enabled: grant?.enabled === true, generation: entry.generation,
      inventoryHash: entry.inventoryHash, discoveredToolCount: entry.tools.length,
      enabledToolCount: grant?.enabled ? Object.keys(grant.tools).length : 0,
      change: structuredClone(entry.change), error: entry.error,
      tools: entry.tools.map(tool => ({ name: tool.name, contractHash: fingerprint(tool),
        admitted: grant?.enabled === true && grant.tools[tool.name] === fingerprint(tool) && entry.methods.has(tool.name) })) };
  }
  async function check(connectionId, { signal } = {}) {
    if (closed) fail('MCP_MANAGER_CLOSED'); const entry = get(connectionId);
    await retire(entry); entry.status = 'connecting'; entry.error = null; entry.generation = randomUUID();
    const client = new Client({ name: 'open-etf-connection-owner', version: '1.0.43' }, { capabilities: {} });
    entry.client = client;
    client.onerror = () => { if (entry.client === client) { entry.status = 'unavailable'; entry.error = 'MCP_PROTOCOL_ERROR'; } };
    client.onclose = () => { if (entry.client === client) { entry.status = 'unavailable'; entry.error = 'MCP_CONNECTION_CLOSED'; } };
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      if (entry.client === client && available(entry)) { entry.inventoryEpoch++; entry.status = 'capabilities-changed'; }
    });
    try {
      entry.transport = await entry.config.createTransport();
      await client.connect(entry.transport, { timeout: timeoutMs, signal });
      if (client.getServerVersion()?.name !== entry.config.serverName || !client.getServerCapabilities()?.tools) fail('MCP_SERVER_IDENTITY_MISMATCH');
      entry.status = 'ready'; await refresh(entry, signal);
    } catch (error) {
      entry.status = 'unavailable'; entry.error = safeCode(error, 'MCP_CONNECTION_FAILED');
      await retire(entry);
    }
    return inspect(connectionId);
  }
  async function enable(connectionId, { inventoryHash, tools } = {}) {
    const entry = get(connectionId), observation = await refresh(entry);
    if (inventoryHash !== entry.inventoryHash) fail('MCP_APPROVAL_STALE');
    if (!Array.isArray(tools) || !tools.length || tools.length > 16 || new Set(tools).size !== tools.length) fail('MCP_SELECTION_INVALID');
    const selected = {};
    for (const name of tools) {
      const tool = entry.tools.find(tool => tool.name === name);
      if (!entry.methods.has(name) || !tool) fail('MCP_TOOL_NOT_REVIEWED');
      schemaValidator(tool.inputSchema); if (tool.outputSchema) schemaValidator(tool.outputSchema);
      selected[name] = fingerprint(tool);
    }
    await store.grant(connectionId, { enabled: true, tools: selected });
    entry.status = entry.inventoryEpoch === observation.epoch ? 'ready' : 'capabilities-changed'; return inspect(connectionId);
  }
  async function beginRun(runId) {
    if (!mcpIdentity(runId) || closed) fail('MCP_RUN_ID_INVALID');
    const existing = await store.readRun(runId); if (existing) return existing;
    const grants = await store.grants(), selected = [], observations = [];
    for (const [connectionId, entry] of state) {
      const grant = grants.connections[connectionId];
      observations.push({ connectionId, enabled: grant?.enabled === true, status: entry.status, generation: entry.generation, inventoryHash: entry.inventoryHash });
      if (!grant?.enabled || !available(entry)) continue;
      for (const tool of entry.tools) {
        const method = entry.methods.get(tool.name);
        if (!method || grant.tools[tool.name] !== fingerprint(tool)) continue;
        selected.push({ name: `mcp_${connectionId}__${tool.name}`, connectionId, remoteName: tool.name,
          generation: entry.generation, contractHash: fingerprint(tool), effect: method.effect,
          sourceResult: method.sourceResult === true, descriptor: tool });
      }
    }
    if (selected.length > 16) fail('MCP_RUN_TOOL_LIMIT');
    return structuredClone(await store.recordRun({ schemaVersion: 'mcp-run@1', projectId, runId, createdAt: new Date().toISOString(), tools: selected, connections: observations }));
  }
  async function pinned(runId, toolName) {
    const snapshot = await store.readRun(runId); if (!snapshot) fail('MCP_RUN_NOT_FOUND');
    const tool = snapshot.tools.find(tool => tool.name === toolName); if (!tool) fail('MCP_TOOL_NOT_ENABLED'); return tool;
  }
  async function preflight(tool, args, signal) {
    const entry = get(tool.connectionId), method = entry.methods.get(tool.remoteName);
    if (!method || method.effect !== tool.effect || Boolean(method.sourceResult) !== tool.sourceResult) fail('MCP_LOCAL_CONTRACT_CHANGED');
    if (entry.generation !== tool.generation) fail('MCP_CONNECTION_CHANGED');
    const { epoch: inventoryEpoch } = await refresh(entry, signal);
    const current = entry.tools.find(current => current.name === tool.remoteName);
    if (!current) fail('MCP_TOOL_REMOVED');
    if (fingerprint(current) !== tool.contractHash) fail('MCP_SCHEMA_CHANGED');
    if (!object(args) || !schemaValidator(tool.descriptor.inputSchema)(json(args, 65536)).valid) fail('MCP_ARGUMENTS_INVALID');
    try { await method.validate?.(structuredClone(args)); } catch { fail('MCP_ARGUMENTS_INVALID'); }
    signal?.throwIfAborted(); return { entry, method, inventoryEpoch };
  }
  async function invoke(runId, toolName, args, { callId, signal } = {}) {
    if (!mcpIdentity(callId)) fail('MCP_CALL_ID_INVALID');
    const tool = await pinned(runId, toolName), input = json(args, 65536), requestHash = fingerprint({ tool: toolName, arguments: input });
    const previous = await store.invocation(runId, callId);
    function stopRepeated(record) {
      if (record.dispatch.requestHash !== requestHash || record.dispatch.tool !== toolName) fail('MCP_CALL_ID_CONFLICT');
      fail(record.status === 'unknown' ? 'MCP_CALL_OUTCOME_UNKNOWN' : 'MCP_CALL_ALREADY_SETTLED');
    }
    if (previous) stopRepeated(previous);
    async function stopEffect(fence) {
      const previousEffect = await store.invocation(fence.runId, fence.callId);
      fail(!previousEffect || previousEffect.status === 'unknown' ? 'MCP_CALL_OUTCOME_UNKNOWN' : 'MCP_CALL_ALREADY_SETTLED');
    }
    if (tool.effect === 'side-effect') {
      const fence = await store.effect(requestHash); if (fence) await stopEffect(fence);
    }
    const { entry, method, inventoryEpoch } = await preflight(tool, input, signal), client = entry.client;
    const dispatch = { schemaVersion: 'mcp-dispatch@1', projectId, runId, callId, tool: toolName, connectionId: tool.connectionId,
      generation: tool.generation, contractHash: tool.contractHash, effect: tool.effect, requestHash, startedAt: new Date().toISOString() };
    // A fresh call ID or Run is not evidence that an unknown logical effect is
    // safe to repeat. The project-wide request fence survives both changes.
    if (tool.effect === 'side-effect' && !await store.claimEffect({ requestHash, runId, callId })) await stopEffect(await store.effect(requestHash));
    if (!await store.claim(dispatch)) stopRepeated(await store.invocation(runId, callId));
    let outcome = 'unknown', code = 'MCP_CALL_OUTCOME_UNKNOWN';
    try {
      // The durable fence precedes transport. Never issue after a reconnect or cancel.
      if (!available(entry) || entry.client !== client || entry.generation !== tool.generation) fail('MCP_CONNECTION_CHANGED');
      if (entry.inventoryEpoch !== inventoryEpoch) { outcome = 'failed'; code = 'MCP_CAPABILITIES_PENDING'; fail(code); }
      signal?.throwIfAborted();
      const pending = client.callTool({ name: tool.remoteName, arguments: input }, undefined, { timeout: timeoutMs, signal });
      active.add(pending); let result;
      try { result = await pending; } finally { active.delete(pending); }
      if (result.isError) { outcome = 'failed'; code = 'MCP_TOOL_FAILED'; fail(code); }
      if (method.sourceResult && !object(result.structuredContent)) fail('MCP_INVALID_RESULT');
      if (!object(result.structuredContent) && !Array.isArray(result.content)) fail('MCP_INVALID_RESULT');
      // Native content-only results remain ordinary external tool data. They do
      // not acquire source identity; transport-private _meta is never forwarded.
      const value = json(object(result.structuredContent) ? result.structuredContent : { content: result.content }, MAX_RESULT_BYTES);
      if (tool.descriptor.outputSchema && !schemaValidator(tool.descriptor.outputSchema)(value).valid) fail('MCP_INVALID_RESULT');
      try { await method.validateResult?.(structuredClone(value), input); } catch { fail('MCP_INVALID_RESULT'); }
      outcome = 'succeeded'; code = null;
      await store.settle(dispatch, { status: outcome, finishedAt: new Date().toISOString(), resultHash: fingerprint(value) });
      return value;
    } catch (error) {
      if (outcome !== 'succeeded') await store.settle(dispatch, { status: outcome, code, finishedAt: new Date().toISOString() });
      if (outcome === 'unknown') { entry.status = 'unavailable'; entry.error = 'MCP_CALL_OUTCOME_UNKNOWN'; await retire(entry); }
      throw mcpFailure(outcome === 'succeeded' ? 'MCP_SETTLEMENT_UNAVAILABLE' : code);
    }
  }
  return Object.freeze({
    check, enable, inspect, beginRun, invoke,
    async checkAll(options) { return Promise.all([...state.keys()].map(connectionId => check(connectionId, options))); },
    async disable(connectionId) { get(connectionId); await store.grant(connectionId, { enabled: false, tools: {} }); return inspect(connectionId); },
    async extensions(runId) {
      const snapshot = await store.readRun(runId); if (!snapshot) fail('MCP_RUN_NOT_FOUND');
      return snapshot.tools.map(tool => {
        const binding = freeze({ name: tool.name,
          description: tool.descriptor.description || `Explicitly enabled MCP tool ${tool.name}`,
          parameters: structuredClone(tool.descriptor.inputSchema), sourceResult: tool.sourceResult,
          validate: args => preflight(tool, args), execute: (args, options) => invoke(runId, tool.name, args, options) });
        bindingOwners.set(binding, { runId, projectId, tool, store }); return binding;
      });
    },
    readRun: store.readRun, history: store.history,
    async binding(runId) { const snapshot = await store.readRun(runId); if (!snapshot) fail('MCP_RUN_NOT_FOUND');
      return { id: 'mcp-connections', version: 'mcp-connections@1', contentSha256: fingerprint(snapshot) }; },
    async close() { closed = true; await Promise.all([...state.values()].map(retire)); await Promise.allSettled([...active]); }
  });
}
