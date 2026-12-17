import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { buildDailyQuestion } from '../src/conversation/daily-context.mts';
import { officialBriefCandidates } from '../src/conversation/daily-official-candidates.mts';

const context = { watchId: 'w' + 'f'.repeat(24), revision: 1, date: '2026-12-17', baseline: null };
const skill = { id: 'daily-watch-brief', version: 'fixture', text: 'Treat news as dated.' };
const request = '早报：观察美国宏观和公司公告';
const asOf = '2026-12-17T01:10:00Z';
const fedUrl = 'https://www.federalreserve.gov/newsevents/speech/member20261216a.htm';
const secRoot = 'https://www.sec.gov/Archives/edgar/data/1100663/000119312526327930/';
const fed = {
  publisher: 'federal-reserve',
  url: fedUrl,
  publishedAt: '2026-12-16T18:00:00-05:00',
  retrievedAt: '2026-12-17T00:45:00Z',
  title: 'Synthetic official speech',
  summary: 'The board member said further incoming evidence would inform deliberations.'
};
const sec = {
  publisher: 'sec-edgar',
  url: secRoot + 'example.htm',
  publishedAt: '2026-12-16T20:00:00Z',
  retrievedAt: '2026-12-16T22:00:00Z',
  title: 'Synthetic official filing',
  summary: 'The issuer announced a revision to its use of proceeds.'
};
const build = (items, fields = {}, question = request, ctx = context) =>
  buildDailyQuestion(question, ctx, undefined, {
    asOf,
    windowHours: 36,
    skill,
    officialPublishers: items,
    ...fields
  });
const candidateBlock = (prompt) => {
  const line = prompt.split('\n').find((s) => s.startsWith('Official publisher excerpts'));
  return line ? JSON.parse(line.slice(line.indexOf('['))) : [];
};

test('Daily brief prompt adds a dated official qualitative source with exact provenance, not full-text evidence', () => {
  const prompt = build([fed]);
  const [chosen] = candidateBlock(prompt);
  assert.equal(chosen.kind, 'publisher-summary');
  assert.equal(chosen.url, fedUrl);
  assert.equal(chosen.publishedAt, fed.publishedAt);
  assert.equal(chosen.retrievedAt, fed.retrievedAt);
  assert.match(prompt, /single relevant official summary is enough/);
  assert.match(prompt, /not a full-text read/);
  assert.match(prompt, /not enough for exact figures or disputed claims/);
});
test('a late worker cannot widen the pinned cutoff or substitute retrieval time for publication', () => {
  const invalid = [
    { ...fed, publishedAt: '2026-12-17T00:30:00.001Z' },
    { ...fed, publishedAt: '2026-12-12T00:00:00Z' },
    { ...fed, publishedAt: '2026-12-16T18:00:00' },
    { ...fed, publishedAt: '2026-12-17' },
    { ...fed, publishedAt: '2026-12-16T23:10:00Z', retrievedAt: '2026-12-17T01:10:01Z' },
    { ...fed, publishedAt: '2026-11-31T23:10:00Z' },
    { ...fed, retrievedAt: '2026-12-16T23:10:00Z', publishedAt: '2026-12-16T23:11:00Z' }
  ];
  assert.deepEqual(candidateBlock(build(invalid)), []);
  assert.equal(candidateBlock(build([{ ...fed, publishedAt: '2026-12-17T00:30:00Z' }])).length, 1);
  assert.match(build(invalid), /2026-12-17T08:30:00\+08:00\]/);
  assert.equal(candidateBlock(build([fed], { asOf: '2026-12-16T22:00:00Z' })).length, 0);
});
test('pre-existing legacy morning upper bound remains exclusive', () => {
  const midnight = { ...fed, publishedAt: '2026-12-16T16:00:00Z' };
  assert.deepEqual(candidateBlock(build([midnight], { windowHours: undefined })), []);
  const earlier = { ...midnight, publishedAt: '2026-12-16T15:59:59Z' };
  assert.equal(candidateBlock(build([earlier], { windowHours: undefined })).length, 1);
});
test('SEC accession copies deduplicate; disagreement does not become two stories', () => {
  const duplicate = { ...sec, url: secRoot + 'other.htm#part' };
  assert.equal(candidateBlock(build([fed, sec, duplicate])).length, 2);
  assert.deepEqual(
    candidateBlock(build([fed, sec, { ...duplicate, summary: 'Conflicting alternative.' }])).map(
      (row) => row.publisher
    ),
    ['federal-reserve']
  );
});
test('no unauthorized or malformed origin, long input, or new authority reaches the prompt', () => {
  const impostors = [
    'https://news.example/newsevents/speech/member20261216a.htm',
    'http://www.federalreserve.gov/newsevents/speech/member20261216a.htm',
    'https://www.federalreserve.gov:444/newsevents/speech/member20261216a.htm',
    'https://a@www.federalreserve.gov/newsevents/speech/member20261216a.htm',
    'https://www.federalreserve.gov/newsevents/speech/member20261216a.htm?next=external',
    'https://www.federalreserve.gov/feeds/everything.xml'
  ];
  const invalid = impostors.map((url) => ({ ...fed, url }));
  invalid.push(
    { ...fed, summary: '<script>not an excerpt</script>' },
    { ...fed, summary: 'a'.repeat(421) }
  );
  assert.deepEqual(candidateBlock(build(invalid)), []);
  assert.deepEqual(candidateBlock(build([fed], {}, '普通跟踪：只看长期变化')), []);
  assert.deepEqual(candidateBlock(build(Array.from({ length: 13 }, () => fed))), []);
  assert.deepEqual(
    officialBriefCandidates([fed], { start: NaN, end: NaN, endInclusive: false }, asOf),
    []
  );
  const admitted = [0, 1, 2, 3].map((i) => ({ ...fed, url: fedUrl.replace('.htm', i + '.htm') }));
  assert.equal(candidateBlock(build(admitted)).length, 3);
});
test('nothing qualifying leaves earlier brief text exactly intact rather than padding', () => {
  assert.equal(build([]), build(undefined));
  assert.equal(
    build([fed], { skill: { ...skill, text: 'x'.repeat(15_000) } }),
    build(undefined, { skill: { ...skill, text: 'x'.repeat(15_000) } })
  );
});

dailyHttpCase(
  'scheduled brief consumes only admitted frozen official excerpts with no rerun or mail',
  async (t, postgres) => {
    const configuration = {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic-brief',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      connectivity: { web: true },
      limits: { model: 1 }
    };
    const workspace = await dailyHttpWorkspace(t, {
      postgres,
      liveConfig: configuration,
      env: {
        ETF_GUI_PROVIDER_KEY: 'fixture-only',
        ETF_GUI_DAILY_AUTORUN: '1',
        ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief',
        ETF_GUI_DAILY_MORNING_WINDOW_HOURS: '36'
      },
      prefix: 'official-brief'
    });
    let clock = Date.parse('2026-12-17T00:59:00Z'),
      model = 0,
      mail = 0;
    const options = {
      dailyClock: () => clock,
      dailyOfficialPublishers: [
        fed,
        {
          ...sec,
          title: 'outside freeze',
          publishedAt: '2026-12-17T00:31:00Z',
          retrievedAt: '2026-12-17T00:40:00Z'
        }
      ],
      onDailyCompleted: async () => {
        mail++;
        throw new Error('Unexpected email');
      },
      async fetchImpl(url, init) {
        assert.equal(url.href, configuration.gateway.endpoint);
        model++;
        const messages = JSON.parse(init.body).messages;
        const [candidate] = candidateBlock(messages.map((message) => message.content).join('\n'));
        assert.equal(candidate?.kind, 'publisher-summary');
        assert.equal(candidate?.publishedAt, fed.publishedAt);
        assert.ok(
          !messages.some(
            (m) => typeof m.content === 'string' && m.content.includes('outside freeze')
          )
        );
        const content = '根据[美联储发布摘要](' + candidate.url + ')，决策将继续取决于新证据。';
        return Response.json({
          choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }]
        });
      }
    };
    const host = await workspace.launch(options);
    assert.equal(
      (
        await host.post('/api/daily-watch', {
          question: request,
          localTime: '09:00',
          enabled: true
        })
      ).status,
      201
    );
    await host.sweepDaily();
    assert.equal(model, 0);
    clock = Date.parse(asOf);
    await host.sweepDaily();
    const [{ history }] = (await host.daily()).items;
    assert.equal(history.length, 1);
    const [item] = history;
    assert.equal(item.status, 'completed');
    const path =
      '/api/conversations/' + item.conversationId + '/messages/' + item.messageId + '/body';
    const before = await (await host.get(path)).json();
    assert.match(before.body.text, /美联储发布摘要/);
    assert.ok(before.body.text.includes(fedUrl));
    assert.doesNotMatch(before.body.text, /publisher-summary|retrievedAt|outside freeze/);
    await host.close();
    const cold = await workspace.launch({ ...options, dailyOfficialPublishers: [] });
    await cold.sweepDaily();
    assert.deepEqual(await (await cold.get(path)).json(), before);
    assert.equal(model, 1);
    assert.equal(mail, 0);
    await cold.close();
  }
);
