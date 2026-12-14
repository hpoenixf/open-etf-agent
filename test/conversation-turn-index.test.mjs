import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { startLocalGui } from '../src/gui-host/server.mts';
import {
  createConversation,
  inspectConversation,
  readConversationDisplayPage
} from '../src/conversation/service.mts';
import { publishIndexedTurn, readTurnIndex } from '../src/conversation/turn-index.mts';
import { sha256 } from '../src/artifacts/source.mts';

const endpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const conversationId = 'index-fixture';
const count = 1059;
const past = Date.parse('2026-01-02T00:00:00Z');
const indexFile = '.display-turn-order.sqlite';
const route = '/api/conversations/' + conversationId;
const followUp = '独立合成问题：普通的续问，仍然使用近期原句。';

async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/turn-index-'));
  const instances = [];
  const wire = [];
  const launch = async () => {
    const app = await startLocalGui({
      projectDir,
      env: { ETF_GUI_PROVIDER_KEY: 'synthetic-index-not-a-real-key' },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint,
          model: 'synthetic-go-model',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 4 }
      },
      async fetchImpl(url, options) {
        assert.equal(String(url), endpoint);
        assert.notEqual(options.method, 'HEAD');
        wire.push(JSON.parse(options.body));
        return Response.json({
          choices: [
            {
              message: { role: 'assistant', content: 'Synthetic response ' + wire.length },
              finish_reason: 'stop'
            }
          ]
        });
      }
    });
    instances.push(app);
    const send = (path, payload) =>
      fetch(
        app.origin + path,
        payload === undefined
          ? undefined
          : {
              method: 'POST',
              headers: { origin: app.origin, 'content-type': 'application/json' },
              body: JSON.stringify(payload)
            }
      );
    return { ...app, send };
  };
  t.after(async () => {
    await Promise.all(instances.map((app) => app.close()));
    await rm(projectDir, { recursive: true, force: true });
  });
  const app = await launch();
  const workspace = await app.send('/api/workspace').then((response) => response.json());
  assert.equal(workspace.liveNotice.freeform, true);
  for (const id of [conversationId, 'other-index-fixture'])
    await createConversation({ projectDir, conversationId: id });
  const scope = {
    directory: join(projectDir, 'conversations', conversationId),
    projectId: workspace.projectId,
    conversationId
  };
  const seed = async (messageId, n, options = {}) => {
    const text = options.text ?? '合成旧记录 ' + n;
    const body = {
      schemaVersion: 'conversation-message@1',
      projectId: scope.projectId,
      conversationId,
      messageId,
      runId:
        'conversation-' +
        sha256(JSON.stringify([scope.projectId, conversationId, messageId])).slice(0, 40),
      input: { text, sourceManifestSha256: null, parent: null },
      question: text
    };
    const filename = join(scope.directory, 'messages', messageId + '.json');
    await writeFile(filename, JSON.stringify({ ...body, digest: sha256(JSON.stringify(body)) }), {
      flag: 'wx',
      mode: 0o600
    });
    const instant = new Date(past + n * 1000);
    await utimes(filename, instant, instant);
  };
  const ids = Array.from(
    { length: count },
    (_, i) => 'legacy-' + String(count - i).padStart(4, '0')
  );
  // These two names have equal timestamps. The BINARY filename ordering, including
  // the dot, must match the original filesystem comparator, not the opaque-ID sort.
  ids[1] = 'tie-before';
  ids[2] = 'tie';
  for (const [i, id] of ids.entries())
    await seed(id, i === 2 ? 1 : i, i === 1 ? { text: '时间相同的旧问题\n  原文保留 👋' } : {});
  return { app, ids, projectDir, scope, seed, wire, launch };
}

const json = async (app, path) => {
  const response = await app.send(path);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
};

async function runOwnerTurn(app, messageId, question) {
  const accepted = await app.send(route + '/messages', { messageId, question });
  assert.equal(accepted.status, 202, await accepted.clone().text());
  for (let i = 0; i < 100; i++) {
    const details = await json(app, route + '?turns=50');
    const turn = details.messages.at(-1);
    if (turn?.id === messageId && !turn.working && turn.status === 'completed') return turn;
    if (turn?.status === 'failed') assert.fail(turn.code);
    await delay(20);
  }
  assert.fail('No completed synthetic turn');
}

test('large histories use a recoverable keyset index, old links and the same bounded owner tail', async (t) => {
  const { app, ids, projectDir, scope, seed, wire, launch } = await fixture(t);
  const cold = await readConversationDisplayPage({ projectDir, conversationId });
  assert.deepEqual(cold.examined, { enumeratedEntries: count, windowKeys: 51 });
  const latest = await json(app, route + '?turns=50');
  assert.deepEqual(
    latest.messages.map((item) => item.id),
    ids.slice(-50)
  );
  const previous = await json(app, route + '?turns=50&before=' + latest.older);
  assert.deepEqual(
    previous.messages.map((item) => item.id),
    ids.slice(-100, -50)
  );
  const anchor = await json(app, route + '?turns=50&through=' + ids[2]);
  assert.deepEqual(
    anchor.messages.map((item) => item.id),
    ids.slice(0, 3)
  );
  assert.equal(anchor.messages[1].question, '时间相同的旧问题\n  原文保留 👋');
  assert.equal(anchor.older, null);
  assert.equal(
    (await app.send('/api/conversations/other-index-fixture?turns=50&through=' + ids[2])).status,
    404
  );
  await assert.rejects(inspectConversation({ projectDir, conversationId }), {
    code: 'CONVERSATION_LIST_TOO_LARGE'
  });
  for (const options of [
    { limit: 50 },
    { limit: 50, before: latest.older + '.json' },
    { limit: 50, through: ids[2] + '.json' }
  ]) {
    const bounded = await readTurnIndex(scope, options);
    assert.equal(bounded.examined.enumeratedEntries, 0);
    assert.ok(bounded.examined.windowKeys <= 51);
  }
  assert.equal(
    (await readdir(scope.directory)).some((name) => name.startsWith(indexFile)),
    false
  );
  await assert.rejects(readTurnIndex({ ...scope, projectId: 'different-project' }, { limit: 1 }), {
    code: 'CONVERSATION_INDEX_SCOPE'
  });
  const first = await runOwnerTurn(
    app,
    'normal-original',
    '合成的最新问题：告诉我一条不联网的一般概念。'
  );
  assert.equal(first.output.answer, 'Synthetic response 1');
  const second = await runOwnerTurn(app, 'normal-follow-up', followUp);
  assert.equal(second.question, followUp);
  assert.equal(second.output.answer, 'Synthetic response 2');
  assert.equal(wire.length, 2);
  assert.match(JSON.stringify(wire[1].messages), /合成的最新问题/u);
  assert.match(JSON.stringify(wire[1].messages), /Synthetic response 1/u);
  assert.doesNotMatch(JSON.stringify(wire[1].messages), /时间相同的旧问题|合成旧记录/u);
  assert.deepEqual(wire[1].tools, []);
  const incremental = await readTurnIndex(scope, { limit: 50 });
  assert.deepEqual(incremental.examined, { enumeratedEntries: 0, windowKeys: 51 });
  assert.equal(incremental.newestFirst[0].name, 'normal-follow-up.json');
  await app.close();
  const reopened = await launch();
  assert.equal((await json(reopened, route + '?turns=50')).messages.at(-1).id, 'normal-follow-up');
  assert.equal((await readTurnIndex(scope, { limit: 50 })).examined.enumeratedEntries, 0);
  assert.equal(wire.length, 2);

  // Simulate the durable original surviving while the derived index missed a write.
  // The next access enumerates once; following pages remain bounded.
  await seed('unindexed-original', 1, { text: '原文件先于索引落盘。' });
  const recovered = await readTurnIndex(scope, { limit: 50, through: 'unindexed-original.json' });
  assert.equal(recovered.examined.enumeratedEntries, count + 3);
  assert.equal(recovered.newestFirst[0].name, 'unindexed-original.json');
  await Promise.all([
    publishIndexedTurn(scope, 'simultaneous-a.json', async () => {
      await delay(35);
      await seed('simultaneous-a', 3);
    }),
    publishIndexedTurn(scope, 'simultaneous-b.json', () => seed('simultaneous-b', 4))
  ]);
  const afterOverlap = await readTurnIndex(scope, { limit: 50, through: 'simultaneous-b.json' });
  assert.equal(afterOverlap.examined.enumeratedEntries, count + 5);
  assert.ok(afterOverlap.newestFirst.some((row) => row.name === 'simultaneous-a.json'));
  assert.equal(afterOverlap.newestFirst[0].name, 'simultaneous-b.json');

  assert.equal((await readTurnIndex(scope, { limit: 50 })).examined.enumeratedEntries, 0);
  assert.equal(
    (await readdir(scope.directory)).some((name) => name.startsWith(indexFile)),
    false
  );

  // A cold process has no cache, cannot import SQLite from the display module,
  // and does not read or overwrite an obsolete local sidecar.
  const oldSidecar = join(scope.directory, indexFile);
  const sentinel = 'obsolete-derived-cache-not-a-database';
  await writeFile(oldSidecar, sentinel, { flag: 'wx' });
  const module = new URL('../src/conversation/turn-index.mts', import.meta.url).href;
  const coldProcess = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { registerHooks } from 'node:module';
      registerHooks({ resolve(name, context, next) {
        if (name === 'node:sqlite' || name === 'sqlite') throw Error('display index imported SQLite');
        return next(name, context);
      } });
      const { readTurnIndex } = await import(${JSON.stringify(module)});
      const scope = JSON.parse(process.argv[1]), through = process.argv[2];
      const read = () => readTurnIndex(scope, { limit: 50, through });
      const first = await read(), second = await read();
      console.log(JSON.stringify({
        first: first.newestFirst[0].name, cold: first.examined, warm: second.examined
      }));
    `,
        JSON.stringify(scope),
        'simultaneous-b.json'
      ],
      { encoding: 'utf8', timeout: 10000 }
    )
  );
  assert.equal(coldProcess.first, 'simultaneous-b.json');
  assert.equal(coldProcess.cold.enumeratedEntries, count + 5);
  assert.equal(coldProcess.warm.enumeratedEntries, 0);
  assert.ok(coldProcess.cold.windowKeys <= 51);
  assert.equal(coldProcess.cold.windowKeys, coldProcess.warm.windowKeys);
  assert.equal(await readFile(oldSidecar, 'utf8'), sentinel);
  assert.deepEqual(
    (await readdir(scope.directory)).filter((name) => name.startsWith(indexFile)),
    [indexFile]
  );
});

test(
  'Chromium opens a deep link in a 1059-turn conversation without fetching full history',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { app, ids } = await fixture(t);
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    const detail = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === route) detail.push(url.search);
    });
    await page.goto(app.origin + '/#' + conversationId + '~' + ids[2]);
    await page.waitForFunction(
      (id) => document.querySelector('[data-turn-id="' + id + '"]'),
      {},
      ids[2]
    );
    assert.deepEqual(
      await page.$$eval('#transcript .turn', (nodes) => nodes.map((node) => node.dataset.turnId)),
      ids.slice(0, 3)
    );
    assert.deepEqual(detail, ['?turns=50&through=' + ids[2]]);
    await page.click('#turn-history-latest');
    await page.waitForFunction(() => document.querySelectorAll('#transcript .turn').length === 50);
    assert.deepEqual(detail, ['?turns=50&through=' + ids[2], '?turns=50']);
  }
);
