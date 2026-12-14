import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-host/server.mts';
import { currentOwnerRequest } from '../src/conversation/owner-context.mts';
import {
  openConversationMemoryGrant,
  OWNER_MEMORY_PROPOSAL_TOOL
} from '../src/owner-memory/conversation-capture.mjs';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';

const explicit = '以后也按这习惯来：我更喜欢先看结论';
const suggestion = '我的复盘习惯是周五做一张总结图';
const uncertain = [
  {
    question: '下次也照这个来：我喜欢用浅色画图',
    fact: '我喜欢用浅色画图',
    readUnavailable: false
  },
  {
    question: '把这个作为我的长期设定：周报先写风险',
    fact: '周报先写风险',
    readUnavailable: true
  }
];
const falseClaim = '合成回答：记住了。';
const onceOnly = '这一次先把附件标题改短';
const quoted = '摘录：“请记住我更喜欢颜色鲜艳”';
const secret = '请记住我的合成验证码123456';
const choice = (message, finish_reason) =>
  Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });

test(
  'same synthetic main Run sends receipt to actual 390px composer; only a confirmed suggestion writes',
  {
    skip: !process.env.GUI_MEMORY_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_MEMORY_PUPPETEER);
    const rows = new Map();
    const captured = [];
    const uncertainAttempts = [];
    const seen = [];
    const authority = [];
    const sha = (text) => createHash('sha256').update(text).digest('hex');
    const db = {
      conversationCaptureAvailable: true,
      async lookupConversationCapture(workspace, body) {
        if (uncertain.some((item) => item.fact === body && item.readUnavailable))
          throw Error('fixture readback unavailable');
        const row = rows.get(workspace + ':' + body);
        return row ? { ...row, status: 'already-saved' } : null;
      },
      async captureConversation(workspace, body, options) {
        assert.equal(workspace, 'fixture-workspace');
        if (uncertain.some((item) => item.fact === body)) {
          uncertainAttempts.push(body);
          throw Error('fixture unknown write outcome');
        }
        const prior = await this.lookupConversationCapture(workspace, body);
        if (prior) return prior;
        const receipt = { status: 'saved', id: randomUUID(), version: 1, sha256: sha(body) };
        rows.set(workspace + ':' + body, receipt);
        captured.push({ body, confirmed: options.confirmedSuggestion === true });
        return receipt;
      }
    };
    let activeOwner = true;
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/owner-capture-ui-'));
    t.after(() => rm(projectDir, { recursive: true, force: true }));
    const gui = await startLocalGui({
      projectDir,
      processRole: 'web',
      env: { ETF_GUI_PROVIDER_KEY: 'synthetic-fixture-no-key' },
      liveConfig: {
        limits: { model: 4 },
        gateway: {
          provider: OPENCODE_GO_OWNER_PROVIDER,
          endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
          model: 'glm-5.3-flash',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        }
      },
      resolveOwnerMemoryCapture({ req, conversationId, messageId, ownerText }) {
        const eligible = req.headers.cookie === 'fixtureOwner=yes';
        const initial = {
          role: 'owner',
          workspaceId: 'fixture-workspace',
          conversationId,
          messageId,
          surface: 'interactive-conversation',
          source: 'current-owner-message',
          temporary: false,
          attachment: false,
          privateRouteApproved: true,
          humanGenerated: true
        };
        const grant =
          eligible &&
          activeOwner &&
          openConversationMemoryGrant({
            scope: initial,
            ownerText,
            store: db,
            getCurrentScope: async () => (activeOwner ? initial : null)
          });
        authority.push({ eligible, opened: !!grant, method: req.method });
        return grant;
      },
      async fetchImpl(url, { body }) {
        assert.equal(String(url), OPENCODE_GO_CURRENT_ENDPOINT);
        const request = JSON.parse(body);
        const question = currentOwnerRequest(
          request.messages
            .find((m) => m.role === 'user')
            .content.split('\n\nNo external sources', 1)[0]
        );
        const result = request.messages.find((m) => m.role === 'tool');
        const hasTool = request.tools.some(
          (tool) => tool.function.name === OWNER_MEMORY_PROPOSAL_TOOL
        );
        seen.push({ question, hasTool, result: Boolean(result) });
        const unknownCase = uncertain.find((item) => item.question === question);
        if (hasTool && !result && (unknownCase || [explicit, suggestion].includes(question))) {
          const fact =
            unknownCase?.fact ?? (question === explicit ? '我更喜欢先看结论' : suggestion);
          return choice(
            {
              tool_calls: [
                {
                  id: 'capture-call',
                  type: 'function',
                  function: {
                    name: OWNER_MEMORY_PROPOSAL_TOOL,
                    arguments: JSON.stringify({
                      category: 'preference',
                      decision: question === suggestion ? 'suggested' : 'explicit',
                      start: question.indexOf(fact),
                      end: question.indexOf(fact) + fact.length
                    })
                  }
                }
              ]
            },
            'tool_calls'
          );
        }
        if (unknownCase) {
          assert.equal(JSON.parse(result.content).value.status, 'unknown');
          return choice({ content: falseClaim }, 'stop');
        }
        return choice({ content: '合成回答：此文字不是记忆保存凭证。' }, 'stop');
      }
    });
    t.after(() => gui.close());
    const chromium = await launch({
      executablePath: process.env.GUI_MEMORY_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => chromium.close());
    const page = await chromium.newPage();
    page.setDefaultTimeout(12000);
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setCookie({ name: 'fixtureOwner', value: 'yes', url: gui.origin });
    await page.goto(gui.origin);
    await page.waitForSelector('#question');
    const send = async (text) => {
      const before = await page.$$eval('article.turn', (x) => x.length);
      await page.type('#question', text);
      await page.click('#send');
      await page.waitForFunction(
        (n) => {
          const all = document.querySelectorAll('article.turn');
          return all.length > n && all[all.length - 1]?.textContent.includes('合成回答：');
        },
        {},
        before
      );
    };
    const card = '.workspace-memory-receipt';
    const waitCard = (text) =>
      page.waitForFunction(
        (q, needle) =>
          [...document.querySelectorAll(q)].some((node) => node.textContent.includes(needle)),
        {},
        card,
        text
      );
    assert.ok(
      [explicit, ...uncertain.map((x) => x.question)].every((text) => !text.includes('记住'))
    );
    await send(explicit);
    try {
      await page.waitForSelector(card, { timeout: 3000 });
    } catch (err) {
      t.diagnostic(
        JSON.stringify({
          seen,
          captured,
          errors,
          authority,
          url: await page.url(),
          ui: await page.$eval('#transcript', (node) => node.textContent)
        })
      );
      t.diagnostic(
        await page.evaluate(async () => {
          const id = location.hash.replace(/^#/, '');
          const r = await fetch('/api/conversations/' + id);
          return await r.text();
        })
      );
      throw err;
    }
    await waitCard('已保存记忆');
    assert.deepEqual(captured, [{ body: '我更喜欢先看结论', confirmed: false }]);
    await page.reload();
    await waitCard('已保存记忆');
    assert.equal(captured.length, 1);
    await send(suggestion);
    await waitCard('建议记住');
    assert.equal(captured.length, 1);
    await page.click(card + ' button');
    await waitCard(suggestion);
    await page.waitForFunction((q) => !document.querySelector(q + ' button'), {}, card);
    assert.deepEqual(captured.at(-1), { body: suggestion, confirmed: true });
    const repeatConfirmation = () =>
      page.evaluate(async () => {
        const id = location.hash.slice(1);
        const messageId = [...document.querySelectorAll('article.turn')].at(1)?.dataset.turnId;
        const response = await fetch(
          '/api/conversations/' + id + '/messages/' + messageId + '/confirm-memory',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ callId: 'capture-call' })
          }
        );
        return response.status;
      });
    assert.equal(await repeatConfirmation(), 200);
    assert.equal(captured.length, 2);

    for (const text of [onceOnly, quoted, secret]) await send(text);
    assert.equal(captured.length, 2);
    assert.ok(seen.some((row) => row.question === quoted && !row.hasTool));
    assert.ok(seen.some((row) => row.question === secret && !row.hasTool));
    assert.deepEqual(
      seen.filter((x) => x.question === explicit).map((x) => x.hasTool),
      [true, false]
    );
    assert.deepEqual(
      seen.filter((x) => x.question === suggestion).map((x) => x.hasTool),
      [true, false]
    );
    const assertUnconfirmed = async (item) => {
      const turn = 'article.turn:last-of-type';
      const statusText = '未确认保存记忆';
      await page.waitForFunction(
        (selector, fixtureQuestion, modelClaim, cardSelector, statusLabel) => {
          const latest = document.querySelector(selector);
          return (
            latest?.textContent.includes(fixtureQuestion) &&
            latest.textContent.includes(modelClaim) &&
            latest.querySelector(cardSelector + ' strong')?.textContent === statusLabel
          );
        },
        {},
        turn,
        item.question,
        falseClaim,
        card,
        statusText
      );
      assert.deepEqual(
        await page.$$eval(turn + ' ' + card + ' strong', (labels) =>
          labels.map((label) => label.textContent)
        ),
        [statusText]
      );
      assert.equal(await page.$(turn + ' ' + card + ' button'), null);
    };
    for (const [index, item] of uncertain.entries()) {
      await send(item.question);
      await assertUnconfirmed(item);
      await page.reload();
      await assertUnconfirmed(item);
      assert.equal(uncertainAttempts.length, index + 1);
      assert.equal(rows.size, 2);
      assert.equal(rows.has('fixture-workspace:' + item.fact), false);
    }
    assert.deepEqual(
      uncertainAttempts,
      uncertain.map((item) => item.fact)
    );

    activeOwner = false;
    assert.equal(await repeatConfirmation(), 404);
    await page.reload();
    await page.waitForFunction((q) => !document.querySelector(q), {}, card);
    assert.equal(captured.length, 2);
    assert.deepEqual(errors, []);
  }
);
