import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { connectTrustedMcp, mcpPageContract } from '../src/mcp/session.mts';
import { sha256 } from '../src/artifacts/source.mts';
const documents = [
  { documentId: 'new-guide', pages: 3 },
  { documentId: 'short-guide', pages: 1 }
];
async function fixture({
  wrongPage = false,
  stall = false,
  scope = documents,
  advertised = scope,
  onCall
} = {}) {
  const counts = { lists: 0, calls: 0 };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server(
    { name: 'owned-pages', version: '1' },
    { capabilities: { tools: { listChanged: true } }, supportedProtocolVersions: ['2025-11-25'] }
  );
  const tool = {
    name: 'read_page',
    description: 'Explicit page contract',
    inputSchema: mcpPageContract(advertised).inputSchema
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    counts.lists++;
    return { tools: [tool] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    counts.calls++;
    if (onCall) await onCall(server);
    if (stall) await new Promise(() => {});
    const { documentId, page } = req.params.arguments,
      text = 'A synthetic third page';
    const value = {
      sourceId: `${documentId}@1:p${page}`,
      documentId,
      page: wrongPage ? 1 : page,
      name: 'Owned guide',
      version: '1',
      text,
      sha256: sha256(text),
      mediaType: 'text/plain; charset=utf-8'
    };
    return { content: [{ type: 'text', text }], structuredContent: value };
  });
  await server.connect(serverTransport);
  return {
    server,
    counts,
    tool,
    connect: () =>
      connectTrustedMcp({
        transport: clientTransport,
        serverName: 'owned-pages',
        documents: scope,
        timeoutMs: 200
      })
  };
}
test('explicit official SDK transport accepts new IDs/page 3 but rejects per-document and field scope', async () => {
  const f = await fixture();
  const session = await f.connect();
  try {
    const result = await session.call(
      'read_page',
      { documentId: 'new-guide', page: 3 },
      { modelCallId: 'fresh' }
    );
    assert.equal(result.page, 3);
    assert.equal(result.mcp.serverName, 'owned-pages');
    assert.equal(session.pid, null);
    for (const args of [
      { documentId: 'short-guide', page: 2 },
      { documentId: 'atlas-a', page: 1 },
      { documentId: 'new-guide', page: 1, extra: true }
    ])
      await assert.rejects(session.call('read_page', args, { modelCallId: 'bad' }), /arguments/);
  } finally {
    await session.close();
    await f.server.close();
  }
});
test('injected transport retains source identity rejection and bounded timeout teardown', async () => {
  for (const options of [{ wrongPage: true }, { stall: true }]) {
    const f = await fixture(options);
    const s = await f.connect();
    try {
      await assert.rejects(
        s.call('read_page', { documentId: 'new-guide', page: 3 }, { modelCallId: 'one' })
      );
      await assert.rejects(
        s.call('read_page', { documentId: 'new-guide', page: 3 }, { modelCallId: 'two' }),
        /closed/
      );
    } finally {
      await s.close();
      await f.server.close();
    }
  }
});
test('page scope is validated and snapshotted rather than dynamically widened', () => {
  const d = [{ documentId: 'owned', pages: 1 }],
    c = mcpPageContract(d);
  d[0].pages = 16;
  assert.throws(() => c.validateArguments({ documentId: 'owned', page: 2 }));
  assert.throws(() => mcpPageContract([{ documentId: 'owned', pages: 17 }]));
});

const page = { documentId: 'new-guide', page: 3 };
test('tool changes retire only the affected inventory; new connections discover current scope', async (t) => {
  const first = await fixture();
  const peer = await fixture();
  const [old, active] = await Promise.all([first.connect(), peer.connect()]);
  t.after(() => Promise.all([old.close(), active.close()]));
  const evidence = await old.call('read_page', page, { modelCallId: 'original' });
  const snapshot = structuredClone(evidence);
  await first.server.sendToolListChanged();
  assert.deepEqual(old.tools, []);
  assert.throws(() => old.validateArguments(page), /catalog changed/);
  await assert.rejects(old.call('read_page', page, { modelCallId: 'stale' }), /catalog changed/);
  assert.deepEqual(first.counts, { lists: 1, calls: 1 });
  await old.close();
  assert.equal((await active.call('read_page', page, { modelCallId: 'peer' })).page, 3);

  const scope = [{ documentId: 'new-guide', pages: 1 }];
  const mismatch = await fixture({ scope, advertised: documents });
  await assert.rejects(mismatch.connect(), /schema/);
  assert.deepEqual(mismatch.counts, { lists: 1, calls: 0 });
  const next = await fixture({ scope });
  const fresh = await next.connect();
  t.after(() => fresh.close());
  assert.deepEqual(next.counts, { lists: 1, calls: 0 });
  await assert.rejects(fresh.call('read_page', page, { modelCallId: 'old-scope' }), /arguments/);
  const result = await fresh.call('read_page', { ...page, page: 1 }, { modelCallId: 'new-run' });
  assert.equal(result.mcp.modelCallId, 'new-run');
  assert.deepEqual(next.counts, { lists: 1, calls: 1 });
  assert.deepEqual(evidence, snapshot);
});

test('a tool change between pages cannot produce a mixed inventory', async () => {
  const f = await fixture();
  const cursors = [];
  f.server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
    cursors.push(params?.cursor);
    if (!params?.cursor) return { tools: [f.tool], nextCursor: 'next' };
    await f.server.sendToolListChanged();
    return { tools: [] };
  });
  try {
    await assert.rejects(f.connect(), /catalog changed/);
    assert.deepEqual(cursors, [undefined, 'next']);
    assert.equal(f.counts.calls, 0);
  } finally {
    await f.server.close();
  }
});

for (const [event, onCall] of [
  ['tool change', (server) => server.sendToolListChanged()],
  ['disconnect', (server) => server.close()]
]) {
  test(`in-flight ${event} neither retries nor dispatches onto the next connection`, async (t) => {
    const original = await fixture({ onCall });
    const old = await original.connect();
    t.after(() => old.close());
    const call = () => old.call('read_page', page, { modelCallId: 'unsettled' });
    await assert.rejects(call(), /closed|catalog changed/i);
    await assert.rejects(call(), /closed|catalog changed/i);
    assert.deepEqual(old.tools, []);
    const next = await fixture();
    const fresh = await next.connect();
    t.after(() => fresh.close());
    assert.deepEqual(next.counts, { lists: 1, calls: 0 });
    assert.deepEqual(original.counts, { lists: 1, calls: 1 });
  });
}

test('a wire disconnect during two live calls does not interrupt or replay the peer', async (t) => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const peer = await fixture({
    onCall: () => {
      entered.resolve();
      return resume.promise;
    }
  });
  const failed = await fixture({ onCall: (server) => server.close() });
  const [active, lost] = await Promise.all([peer.connect(), failed.connect()]);
  t.after(() => Promise.all([active.close(), lost.close()]));
  const pending = active.call('read_page', page, { modelCallId: 'peer' });
  await entered.promise;
  try {
    await assert.rejects(lost.call('read_page', page, { modelCallId: 'lost' }), /closed/i);
    assert.deepEqual(lost.tools, []);
    assert.equal(active.tools.length, 1);
  } finally {
    resume.resolve();
  }
  const result = await pending;
  assert.equal(result.mcp.modelCallId, 'peer');
  assert.equal(result.page, 3);
  assert.deepEqual(failed.counts, { lists: 1, calls: 1 });
  assert.deepEqual(peer.counts, { lists: 1, calls: 1 });
});
