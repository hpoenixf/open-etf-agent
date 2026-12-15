import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  buildDailyQuestion,
  dailyWindowHours,
  extendedBriefWindow
} from '../src/conversation/daily-context.mts';
import { dailyBriefMarkdown } from '../src/gui/markdown.mts';
import { createScheduledReportEmailHook } from '../src/schedule/report-email.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';

const date = '2027-01-01';
const morning = '【早报】五个主题，有确切变化再报';
const evening = '晚报：只列实质变化';
const asOf = '2027-01-01T09:10:00+08:00';
const context = { date, baseline: null };
const skill = {
  id: 'daily-watch-brief',
  version: 'sha256:' + 'a'.repeat(64),
  text: 'Read the original.'
};
const wide = { asOf, windowHours: 36, skill };
const window = extendedBriefWindow(morning, date, wide);

test('a wider news window is explicit, bounded to its own cutoff, and never changes ordinary tracking', async () => {
  assert.equal(dailyWindowHours('36'), 36);
  for (const hours of ['', '24', '073', '36.5', '36h', -1, Infinity])
    assert.throws(() => dailyWindowHours(hours), { code: 'DAILY_BRIEF_WINDOW_INVALID' });
  assert.deepEqual(window, {
    hours: 36,
    start: '2026-12-30T20:30:00+08:00',
    end: '2027-01-01T08:30:00+08:00'
  });
  assert.deepEqual(
    extendedBriefWindow(evening, date, { ...wide, asOf: '2027-01-01T22:00:00+08:00' }),
    { hours: 36, start: '2026-12-31T08:00:00+08:00', end: '2027-01-01T20:00:00+08:00' }
  );
  assert.equal(extendedBriefWindow(evening, date, wide).end, asOf);
  assert.equal(extendedBriefWindow('普通每日追踪', date, wide), undefined);
  assert.equal(extendedBriefWindow(morning, date, { asOf, skill }), undefined);
  const fullSkill = await readFile(
    new URL('../src/owner-skills/daily-watch-brief/SKILL.md', import.meta.url),
    'utf8'
  );
  const maxQuestion = morning + 'x'.repeat(12000 - Buffer.byteLength(morning));
  const prompt = buildDailyQuestion(maxQuestion, context, undefined, {
    ...wide,
    skill: { ...skill, text: fullSkill }
  });
  assert.ok(Buffer.byteLength(prompt) <= 16000);
});

test('daily presentation keeps public links, never turns unverified markers into destinations, and preserves factual negatives', () => {
  const ref = 'WEB:' + 'a'.repeat(64) + ':1';
  const valid = '[公告](https://example.org/filing)';
  const factual = '没有上期报告的收入明细。[附件](https://example.org/turn1search2)';
  assert.equal(dailyBriefMarkdown(factual), factual);
  assert.equal(dailyBriefMarkdown('本期未提供上期简报，无法对比。' + factual), factual);
  const text =
    '没有提供上期简报。发行人未提供盈利指引。' +
    valid +
    '[[TOOL:call-id]]\uE200cite\uE202turn1search2\uE201[[' +
    ref +
    ']]';
  assert.equal(
    dailyBriefMarkdown(text, undefined, new Map([[ref, 'javascript:bad']])),
    '发行人未提供盈利指引。' + valid + '［来源未能核对］'
  );
  assert.equal(dailyBriefMarkdown(text), '发行人未提供盈利指引。' + valid + '[[' + ref + ']]');
  assert.doesNotMatch(
    dailyBriefMarkdown('No previous report was supplied.\n[[WEB:bad]]'),
    /provided|supplied|WEB:/
  );
});

// A fixed editorial oracle, not a test of a live model's judgement. Same date,
// sources, Watch and recipient; only the morning news setting differs.
const cases = [
  ['2026-12-31T02:00:00+08:00', 'filing', '[发行人公告](https://example.org/filing)披露了新计划。'],
  ['2027-01-01T04:00:00+08:00', 'reprint', '旧闻转载'],
  ['2026-12-29T10:00:00+08:00', 'original', '窗口外原文'],
  [
    '2027-01-01T07:45:00+08:00',
    'update',
    '据[报道](https://example.org/update)援引未具名人士，计划有实质修订。'
  ],
  ['2027-01-01T08:00:00+08:00', 'effective', '旧计划生效'],
  ['2027-01-01T08:31:00+08:00', 'original', '截点后消息']
];
dailyHttpCase(
  'a late 09:00 watch compares calendar and wider briefs; saved view and full email agree after restart without replay',
  async (t, postgres) => {
    const env = {
      ETF_GUI_PROVIDER_KEY: 'fixture-placeholder',
      ETF_GUI_DAILY_AUTORUN: '1',
      ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief'
    };
    const liveConfig = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic-brief',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 1 }
    };
    for (const expanded of [false, true]) {
      const workspace = await dailyHttpWorkspace(t, {
        postgres,
        env,
        liveConfig,
        prefix: 'brief-window'
      });
      let now = Date.parse('2027-01-01T08:55:00+08:00');
      const prompts = [],
        sent = [];
      const options = {
        dailyClock: () => now,
        onDailyCompleted: createScheduledReportEmailHook({
          fullReportOrigin: 'https://workspace.example',
          resolveConfirmedDestination: () => ({
            address: 'owner@example.invalid',
            version: 'verified-test',
            enabled: true,
            verified: true
          }),
          transport(mail) {
            sent.push(mail);
            return { status: 'accepted', receiptId: 'mock-accepted' };
          }
        }),
        async fetchImpl(_url, request) {
          const prompt = JSON.parse(request.body).messages[0].content;
          prompts.push(prompt);
          const [, start, end, close] = prompt.match(
            /News window \(Asia\/Shanghai\): \[([^,\n]+), ([^\])\n]+)(\]|\))/
          );
          const selected = cases.filter(
            ([time, type]) =>
              Date.parse(time) >= Date.parse(start) &&
              (Date.parse(time) < Date.parse(end) ||
                (close === ']' && Date.parse(time) === Date.parse(end))) &&
              !['reprint', 'effective'].includes(type)
          );
          const content =
            '没有提供上期简报。\n' +
            selected
              .reverse()
              .map(([time, , claim]) => claim + time)
              .join('\n') +
            '[[TOOL:call-a]]';
          return Response.json({
            choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }]
          });
        }
      };
      const host = await workspace.launch({
        ...options,
        env: expanded ? { ...env, ETF_GUI_DAILY_MORNING_WINDOW_HOURS: '36' } : env
      });
      const saved = await host.post('/api/daily-watch', {
        question: morning,
        localTime: '09:00',
        enabled: true,
        emailEnabled: true,
        emailConsentToken: (await host.daily()).emailConsentToken
      });
      assert.equal(saved.status, 201);
      await host.sweepDaily();
      assert.deepEqual([prompts.length, sent.length], [0, 0]);
      now = Date.parse(asOf);
      await host.sweepDaily();
      const [watch] = (await host.daily()).items;
      const [row] = watch.history;
      assert.equal(row.status, 'completed');
      assert.equal(row.baseline, null);
      assert.equal(row.scheduledAt, '2027-01-01T01:00:00.000Z');
      assert.equal(watch.localTime, '09:00');
      assert.equal(prompts.length, 1);
      const [prompt] = prompts;
      assert.match(prompt, /Link the dated primary filing/);
      assert.match(prompt, /unnamed-source reporting in the same sentence, including the lead/);
      assert.match(prompt, /without padding or quotas/);
      assert.match(prompt, /reprint or later effective date alone is not news/);
      assert.match(prompt, /distinct material update only from its own opened in-window source/);
      assert.doesNotMatch(prompt, /Prior (baseline|report):/);
      assert.equal(sent.length, 1);
      const [mail] = sent;
      assert.equal(mail.to, 'owner@example.invalid');
      assert.match(mail.html, /href="https:\/\/example.org\/filing"/);
      assert.equal(mail.html.includes('href="https://example.org/update"'), expanded);
      assert.equal(mail.text.includes('36 小时'), expanded);
      assert.equal(mail.text.includes('援引未具名人士'), expanded);
      assert.doesNotMatch(
        mail.text + mail.html,
        /窗口外原文|转载|旧计划生效|截点后消息|上期简报|TOOL:/
      );
      const path = '/api/conversations/' + row.conversationId;
      const body = async (h) =>
        (await (await h.get(path + '/messages/' + row.messageId + '/body')).json()).body;
      const raw = await body(host);
      assert.equal(raw.sha256, createHash('sha256').update(raw.text).digest('hex'));
      assert.match(raw.text, /没有提供上期简报/);
      await host.close();
      const cold = await workspace.launch(options);
      const [turn] = (await (await cold.get(path)).json()).messages;
      assert.equal(turn.runId, row.runId);
      assert.deepEqual(turn.brief.window, expanded ? window : undefined);
      assert.equal(dailyBriefMarkdown(turn.output.answer, turn.brief.window), mail.text);
      assert.deepEqual(await body(cold), raw);
      await cold.sweepDaily();
      assert.deepEqual([prompts.length, sent.length], [1, 1]);
      await cold.close();
    }
  }
);
