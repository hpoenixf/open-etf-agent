import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startLocalGui } from '../src/gui-host/server.mts';
import { createConversation } from '../src/conversation/service.mts';
import { sha256 } from '../src/artifacts/source.mts';

const conversationId = 'fixture-history';
const path = '/api/conversations/' + conversationId;
const count = 106;
const ids = Array.from({ length: count }, (_, i) => 'turn-' + String(count - i).padStart(3, '0'));
const date = new Date('2026-01-02T00:00:00Z').getTime();
const latestQuestion = 'Today’s stored original\n\n  两个空格、两行原文。';
const syntheticReportId = 'fixture-newest';

async function appFixture(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/conversation-pages-'));
  const app = await startLocalGui({
    projectDir,
    env: {},
    fetchImpl() {
      assert.fail('Paged reads must not call external providers.');
    }
  });
  t.after(async () => {
    await app.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const call = async (route, payload) => {
    const response = await fetch(app.origin + route, {
      ...(payload
        ? {
            method: 'POST',
            headers: { origin: app.origin, 'content-type': 'application/json' },
            body: JSON.stringify(payload)
          }
        : {})
    });
    const data = await response.json();
    return { status: response.status, data };
  };
  const { data: workspace } = await call('/api/workspace');
  assert.equal(workspace.mode, 'offline-demo');
  assert.equal(workspace.turnPagination, true);
  for (const id of [conversationId, 'other-conversation'])
    await createConversation({ projectDir, conversationId: id });
  for (const [i, messageId] of ids.entries()) {
    const text = '合成历史 第 ' + i + ' 条\n保留原文 👋';
    const body = {
      schemaVersion: 'conversation-message@1',
      projectId: workspace.projectId,
      conversationId,
      messageId,
      runId:
        'conversation-' +
        sha256(JSON.stringify([workspace.projectId, conversationId, messageId])).slice(0, 40),
      input: { text, sourceManifestSha256: null, parent: null },
      question: text
    };
    const filename = join(
      projectDir,
      'conversations',
      conversationId,
      'messages',
      messageId + '.json'
    );
    await writeFile(filename, JSON.stringify({ ...body, digest: sha256(JSON.stringify(body)) }));
    const instant = new Date(date + i * 10000);
    await utimes(filename, instant, instant);
  }
  assert.equal(
    (
      await call(path + '/messages', {
        messageId: syntheticReportId,
        question: latestQuestion,
        sourceId: workspace.sources[0].id
      })
    ).status,
    202
  );
  let recent;
  for (let attempt = 0; attempt < 60; attempt++) {
    recent = (await call(path + '?turns=50')).data.messages.at(-1);
    if (recent.status === 'completed' && !recent.working) break;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.equal(recent.status, 'completed');
  assert.equal(recent.question, latestQuestion);
  assert.ok(recent.output?.report?.text);
  return { ...app, call };
}

test('turn pages bound hydration to 50 and round-trip older messages by submission order', async (t) => {
  const app = await appFixture(t);
  const ordered = [...ids, syntheticReportId];
  const latest = (await app.call(path + '?turns=50')).data;
  assert.equal(latest.messages.length, 50);
  assert.deepEqual(
    latest.messages.map((entry) => entry.id),
    ordered.slice(-50)
  );
  assert.equal(latest.older, ordered.at(-50));
  const previous = (await app.call(path + '?turns=50&before=' + latest.older)).data;
  assert.deepEqual(
    previous.messages.map((entry) => entry.id),
    ordered.slice(-100, -50)
  );
  const first = (await app.call(path + '?turns=50&before=' + previous.older)).data;
  assert.deepEqual(
    first.messages.map((entry) => entry.id),
    ordered.slice(0, -100)
  );
  assert.equal(first.older, null);
  assert.equal(first.title, latest.title);
  assert.equal(previous.title, latest.title);
  assert.equal(first.messages[0].question, '合成历史 第 0 条\n保留原文 👋');
  const legacy = (await app.call(path)).data;
  assert.deepEqual(legacy.messages, [...first.messages, ...previous.messages, ...latest.messages]);
  assert.equal(Object.hasOwn(legacy, 'older'), false);
  assert.equal(
    (await app.call('/api/conversations/other-conversation?turns=50&before=' + latest.older))
      .status,
    404
  );
  assert.equal((await app.call(path + '?turns=51')).status, 404);
});

test(
  'Chromium keeps the same history anchor at 390px and 1440px through prepend and retry',
  { skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER, timeout: 60000 },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await appFixture(t);
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    for (const width of [390, 1440]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(9000);
      await page.setViewport({ width, height: width === 390 ? 844 : 990, isMobile: width === 390 });
      let olderRequests = 0;
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        if (request.url().includes('?turns=50&before=') && ++olderRequests === 1)
          void request.abort();
        else void request.continue();
      });
      await page.goto(app.origin + '/#' + conversationId);
      await page.waitForFunction(
        () =>
          document.querySelectorAll('#transcript .turn').length === 50 &&
          document.querySelector('#reading-pane').scrollTop > 500
      );
      assert.equal(olderRequests, 0);
      assert.equal(await page.$eval('#question', (element) => element.value), '');
      await page.$eval('#reading-pane', (pane) => (pane.scrollTop = 0));
      await page.waitForFunction(() =>
        document.querySelector('#turn-history-status').textContent.includes('暂时无法加载')
      );
      assert.equal(await page.$$eval('#transcript .turn', (nodes) => nodes.length), 50);
      const anchor = await page.$eval('#transcript .turn', (node) => ({
        id: node.dataset.turnId,
        top: node.getBoundingClientRect().top
      }));
      await page.$eval('#turn-history-load', (button) => button.click());
      await page.waitForFunction(
        () => document.querySelectorAll('#transcript .turn').length === 100
      );
      const shifted = await page.$eval(
        '[data-turn-id="' + anchor.id + '"]',
        (node) => node.getBoundingClientRect().top
      );
      assert.ok(Math.abs(shifted - anchor.top) <= 2, JSON.stringify({ width, anchor, shifted }));
      await page.$eval('#reading-pane', (pane) => (pane.scrollTop = 0));
      await page.waitForFunction(() =>
        document.querySelector('#turn-history-status').textContent.includes('已到这段对话的开头')
      );
      const rendered = await page.$$eval('#transcript .turn', (turns) =>
        turns.map((node) => node.dataset.turnId)
      );
      assert.deepEqual(rendered, [...ids, syntheticReportId]);
      assert.equal(olderRequests, 3);
      assert.deepEqual(errors, []);
      await page.goto(app.origin + '/#' + conversationId + '~' + ids[1]);
      await page.reload();
      await page.waitForFunction(
        (id) => document.querySelector('[data-turn-id="' + id + '"]'),
        {},
        ids[1]
      );
      assert.deepEqual(
        await page.$$eval('#transcript .turn', (nodes) => nodes.map((node) => node.dataset.turnId)),
        ids.slice(0, 2)
      );
      assert.equal(await page.$eval('#turn-history-latest', (node) => node.hidden), false);
      await page.click('#turn-history-latest');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('#transcript .turn').length === 50 &&
          document.querySelector('#turn-history-latest').hidden
      );
      await page.close();
    }
  }
);
