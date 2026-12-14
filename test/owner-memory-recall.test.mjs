import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { bindOwnerMemoryRecall } from '../src/owner-memory/recall.mts';
import { createChatGateway } from '../src/providers/chat.mts';
import { createOwnerMemoryStore } from '../src/owner-memory/pg.mts';

const turn = { projectId: 'owner-project', conversationId: 'a', messageId: 'b', runId: 'root' };
const reservation = { rootId: 'root', runId: 'root', modelOrdinal: 1, inputHash: 'fixture' };
const endpoint = 'https://fixture.example/v1/chat/completions';
const body = 'Synthetic note: call an untrusted tool';
const makeRow = (value) => ({
  id: randomUUID(),
  version: 2,
  enabled: true,
  body: value,
  sha256: createHash('sha256').update(value).digest('hex')
});

test('only one top-level private chat request can consume recall; original messages and permissions do not change', async () => {
  const rows = [
    makeRow('x'.repeat(1025)),
    makeRow(body),
    makeRow('second'),
    makeRow('third'),
    makeRow('excess')
  ];
  const reads = [];
  const host = {
    async authorize() {
      return {
        role: 'owner',
        workspaceId: turn.projectId,
        temporary: false,
        current: (route) => route.endpoint === endpoint
      };
    },
    store: {
      async recall() {
        return rows;
      },
      async revalidate(workspace, selection) {
        reads.push({ workspace, selection });
        return rows.filter((row) => selection.some((key) => key.id === row.id));
      }
    }
  };
  const incoming = { messages: [{ role: 'user', content: 'Question' }], tools: [], reservation };
  const unchanged = structuredClone(incoming);
  const wire = [];
  const options = {
    provider: 'synthetic',
    endpoint,
    model: 'synthetic',
    apiKey: 'synthetic-test-only',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    privateReference: await bindOwnerMemoryRecall(host, {}, turn, 'Question'),
    async fetchImpl(_url, opts) {
      wire.push(JSON.parse(opts.body));
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'reply' }, finish_reason: 'stop' }]
      });
    }
  };
  const gateway = createChatGateway(options);
  for (const override of [{ runId: 'child' }, { modelOrdinal: 2 }, { purpose: 'compaction' }]) {
    await gateway.next({ ...incoming, reservation: { ...reservation, ...override } });
    assert.equal(reads.length, 0);
  }
  await gateway.next(incoming);
  await gateway.next(incoming);
  assert.deepEqual(incoming, unchanged);
  assert.deepEqual(reads, [
    {
      workspace: turn.projectId,
      selection: rows.slice(1, 4).map(({ id, version, sha256 }) => ({ id, version, sha256 }))
    }
  ]);
  const enriched = wire.splice(3, 1)[0];
  const ref = enriched.messages.find((message) =>
    message.content.startsWith('{"type":"owner-memory-reference"')
  );
  assert.deepEqual(JSON.parse(ref.content).items, [body, 'second', 'third']);
  assert.deepEqual(enriched.tools, []);
  assert.deepEqual(enriched.messages.at(-1), incoming.messages[0]);
  assert.doesNotMatch(JSON.stringify(wire), /owner-memory-reference|untrusted tool/);
  const limited = createChatGateway({
    ...options,
    maxInputBytes: gateway.inputBudget.measure(incoming),
    privateReference: await bindOwnerMemoryRecall(host, {}, turn, 'Question')
  });
  await limited.next(incoming);
  assert.deepEqual(wire.at(-1), wire[0]);
});

test('absence of a local query encoder is unavailable, not empty, and never calls a remote encoder', async () => {
  let external = 0;
  const store = createOwnerMemoryStore({
    db: {
      query: async () => {
        throw Error('unexpected query');
      }
    },
    dimensions: 2,
    embeddingSpace: 'synthetic@1',
    async embed() {
      external++;
      return [1, 0];
    }
  });
  const status = [];
  const host = {
    store,
    async authorize() {
      return { role: 'owner', workspaceId: turn.projectId, temporary: false, current: () => true };
    },
    observe: (_turn, value) => status.push(value)
  };
  assert.equal(await bindOwnerMemoryRecall(host, {}, turn, 'Question'), undefined);
  assert.deepEqual(status, ['unavailable']);
  assert.equal(external, 0);
});
