import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parse } from 'parse5';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { connectTrustedMcp, mcpPageContract } from '../../src/mcp/session.mts';

export const MAX_BYTES = 256 * 1024;
const DOCUMENT = 'sec-497k-ivv-2026-07-31';
const ACCESSION = '0001193125-26-327930';
const URL = 'https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/d113852d497k.htm';
const LABEL = 'Total Annual Fund Operating Expenses';
const SCOPE = [{ documentId: DOCUMENT, pages: 1 }];
const FIXTURE = '<p>iShares Core S&amp;P 500 ETF</p><p>IVV | NYSE Arca</p>' +
  '<p>Summary Prospectus — July 31, 2026</p><table><tr><td>' + LABEL +
  '</td><td>0.07&nbsp;%</td></tr></table>';
const hash = value => createHash('sha256').update(value).digest('hex');
const normal = value => value.replace(/\s+/gu, ' ').trim();
function* nodes(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (['script', 'style', 'template'].includes(node.nodeName)) continue;
    yield node;
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}
const text = node => normal([...nodes(node)].filter(n => n.nodeName === '#text').map(n => n.value).join(' '));
export function extractFee(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > MAX_BYTES) throw Error('SEC_INPUT_SIZE');
  let html;
  try { html = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('SEC_INPUT_ENCODING'); }
  const body = [...nodes(parse(html))].find(n => n.nodeName === 'body');
  if (!body) throw Error('SEC_INPUT_DOCUMENT');
  const prelude = [];
  let cells = null;
  for (const node of nodes(body)) {
    if (!cells && node.nodeName === '#text') prelude.push(node.value);
    if (node.nodeName !== 'tr') continue;
    const row = (node.childNodes ?? []).filter(n => ['td', 'th'].includes(n.nodeName)).map(text).filter(Boolean);
    if (row[0] !== LABEL) continue;
    if (cells) throw Error('SEC_FEE_AMBIGUOUS');
    cells = row;
  }
  if (!cells) throw Error('SEC_FEE_MISSING');
  const heading = normal(prelude.join(' '));
  if (!/\biShares Core S&P 500 ETF\b/.test(heading) || !/\bIVV\s*\|\s*NYSE Arca\b/i.test(heading) ||
      !/Summary Prospectus\s*[—–-]\s*July 31,\s*2026\b/i.test(heading)) throw Error('SEC_FILING_IDENTITY');
  const value = cells.length === 2 ? cells[1] : cells.length === 3 && cells[2] === '%' ? cells[1] + '%' : '';
  const match = /^(\d{1,2})\.(\d{2})\s*%$/.exec(value);
  if (!match) throw Error('SEC_FEE_FORMAT');
  return { displayed: match[1] + '.' + match[2] + '%', basisPoints: Number(match[1]) * 100 + Number(match[2]) };
}

async function boundedRead(path) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_BYTES) throw Error('SEC_INPUT_SIZE');
    const output = Buffer.alloc(MAX_BYTES + 1);
    let bytes = 0;
    while (bytes < output.length) {
      const read = await file.read(output, bytes, output.length - bytes, bytes);
      if (!read.bytesRead) break;
      bytes += read.bytesRead;
    }
    if (bytes > MAX_BYTES) throw Error('SEC_INPUT_SIZE');
    return output.subarray(0, bytes);
  } finally { await file.close(); }
}

export async function inspectFiling(path) {
  const synthetic = path === undefined;
  const bytes = synthetic ? Buffer.from(FIXTURE) : await boundedRead(path);
  const fee = extractFee(bytes);
  const excerpt = synthetic ? 'Synthetic demonstration — not SEC data. ' : 'Operator-supplied file, origin not verified. ';
  const statement = excerpt + LABEL + ': ' + fee.displayed;
  const snapshot = { name: 'IVV summary prospectus fee-table excerpt', documentId: DOCUMENT,
    version: ACCESSION, page: 1, sourceId: DOCUMENT + '@' + ACCESSION + ':p1', text: statement,
    sha256: hash(statement), mediaType: 'text/plain; charset=utf-8' };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const serverName = 'sec-ivv-local-example';
  const server = new Server({ name: serverName, version: '0.1.0' },
    { capabilities: { tools: {} }, supportedProtocolVersions: ['2025-11-25'] });
  const contract = mcpPageContract(SCOPE);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
    name: 'read_page', description: 'Read one selected local disclosure extract.', inputSchema: contract.inputSchema
  }] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name !== 'read_page') throw Error('SEC_TOOL_DENIED');
    contract.validateArguments(params.arguments);
    return { content: [{ type: 'text', text: snapshot.text }], structuredContent: snapshot };
  });
  let client;
  try {
    await server.connect(serverTransport);
    client = await connectTrustedMcp({ transport: clientTransport, serverName, documents: SCOPE });
    const verified = await client.call('read_page', { documentId: DOCUMENT, page: 1 }, { modelCallId: 'local-sec-example' });
    return { mode: synthetic ? 'synthetic' : 'operator-local-file-unverified-origin',
      filingDate: '2026-07-31', inspectedAt: new Date().toISOString(), currency: null,
      expectedFilingUrl: URL, accession: ACCESSION, fee, originalHtmlSha256: hash(bytes),
      evidence: verified, networkRequests: 0 };
  } finally {
    try { await client?.close(); } finally { await server.close(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--filing' || !args[1])) {
    console.error('Usage: node examples/sec-ivv-evidence/example.mjs [--filing local.html]');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await inspectFiling(args[1]), null, 2)); }
    catch (e) {
      // A local filename or Node error details must never enter shared output.
      const code = /^SEC_[A-Z_]+$/.test(e?.message) ? e.message : 'SEC_INPUT_UNAVAILABLE';
      console.error(code);
      process.exitCode = 1;
    }
  }
}
