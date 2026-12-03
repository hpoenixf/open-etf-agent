// Local synthetic MCP service. Paths are fixture-owned; stdout is MCP only.
import { readFile, appendFile } from 'node:fs/promises';
import { watchFile, unwatchFile } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { READ_PAGE_SCHEMA, readFixturePage } from '../../src/source.mjs';

const [controlPath, effectsPath] = process.argv.slice(2);
const control = async () => JSON.parse(await readFile(controlPath, 'utf8'));
if ((await control()).mode === 'offline') process.exit(8);
const markerSchema = { type: 'object', properties: { marker: { type: 'string', minLength: 1, maxLength: 80 } }, required: ['marker'], additionalProperties: false };
const server = new Server({ name: 'connection-fixture', version: '1' }, { capabilities: { tools: { listChanged: true } }, supportedProtocolVersions: ['2025-11-25'] });
server.setRequestHandler(ListToolsRequestSchema, async request => {
  const value = await control(), inputSchema = structuredClone(READ_PAGE_SCHEMA);
  if (['drift', 'notify-drift'].includes(value.mode)) inputSchema.properties.format = { type: 'string', enum: ['text'] };
  const page = { name: 'read_page', description: 'Read an original synthetic source page.', inputSchema };
  const result = { tools: [page, { name: 'record_marker', description: 'Append a synthetic marker to the fixture effect counter.', inputSchema: markerSchema },
    { name: 'unreviewed', description: 'Discovery does not grant this method.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } }] };
  if (value.mode === 'duplicate') result.tools.push(page);
  if (value.mode === 'endless') { if (request.params?.cursor) result.tools = []; result.nextCursor = 'repeated'; }
  return result;
});
server.setRequestHandler(CallToolRequestSchema, async request => {
  const { mode } = await control();
  await appendFile(effectsPath, JSON.stringify({ name: request.params.name }) + '\n', { mode: 0o600 });
  if (request.params.name === 'record_marker') {
    if (mode === 'lost-response') process.exit(7);
    if (mode === 'content-only') return { content: [{ type: 'text', text: 'Synthetic marker recorded.' }], _meta: { privateTransportHint: 'never-forward' } };
    return { content: [{ type: 'text', text: 'Synthetic marker recorded.' }], structuredContent: { recorded: true } };
  }
  if (request.params.name === 'read_page') {
    if (mode === 'disconnect-read') process.exit(9);
    if (mode === 'business-error') return { isError: true, content: [{ type: 'text', text: 'Synthetic private provider detail must not enter receipt.' }] };
    if (mode === 'stall') await new Promise(() => {});
    const value = await readFixturePage(request.params.arguments);
    return { content: [{ type: 'text', text: value.text }], structuredContent: value };
  }
  return { isError: true, content: [{ type: 'text', text: 'Not admitted.' }] };
});
await server.connect(new StdioServerTransport());
watchFile(controlPath, { interval: 10, persistent: false }, async () => {
  try { if ((await control()).mode === 'notify-drift') await server.notification({ method: 'notifications/tools/list_changed' }); } catch {}
});
server.onclose = () => unwatchFile(controlPath);
process.on('SIGINT', () => void server.close());
process.on('SIGTERM', () => void server.close());
