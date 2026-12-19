import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bindDailyPublisherPass } from '../src/conversation/daily-publisher-recovery.mts';
import { originalReadValue } from '../src/web/original-read-outcome.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';
import { inspectResearchTask, readResearchPublication } from '../src/research-project/project.mts';
const wire = 'https://wire.example/notice';
const official = {
  publisher: 'federal-reserve',
  url: 'https://www.federalreserve.gov/newsevents/pressreleases/other20300102a.htm',
  publishedAt: '2030-01-02T12:00:00Z',
  retrievedAt: '2030-01-03T00:40:00Z',
  title: 'Public hearing',
  summary: 'The Board announced a public hearing.',
  transientExcerpt: 'NEVER_STORE_PROVIDER_SNIPPET',
  diagnostic: 'NEVER_STORE_RAW_RESPONSE'
};
const occurrence = {
  watchId: 'w' + 'a'.repeat(24),
  revision: 1,
  date: '2030-01-03',
  question: '早报：跟踪美国宏观公告'
};
const brief = {
  asOf: '2030-01-03T01:00:00Z',
  skill: { id: 'daily-watch-brief', version: 'test', text: 'Read current sources.' }
};
const plan = {
  ...occurrence,
  topic: 'us-macro',
  firstSourceUrls: [wire],
  seenUrls: [],
  watchAllowsBackup: true,
  publisherReusePermitted: true,
  support: 'direct-low-stakes',
  records: [official]
};
function history(url = wire, read = false, id = 'wire') {
  const call = { name: 'public_web_read', id, arguments: { url } };
  const value = read
    ? originalReadValue({ url, text: 'Original.' }, { attempt: 1, coverage: { complete: true } })
    : originalReadValue(
        { url, status: 'unavailable', reason: 'WEB_ROBOTS_DISALLOWED' },
        { attempt: 1, sourceBlocked: true }
      );
  return [
    { role: 'assistant', calls: [call] },
    {
      role: 'tool',
      callId: id,
      result: { callId: id, status: 'succeeded', dispatched: true, value }
    }
  ];
}
const bind = (patch = {}, context = {}) =>
  bindDailyPublisherPass({ ...plan, ...patch }, occurrence, { ...brief, ...context });
test('only a settled paired failure in this area can use the independent summary, once', () => {
  const pass = bind();
  assert.equal(pass([]), undefined);
  assert.equal(pass(history('https://other.example/notice')), undefined);
  const unrelated = history();
  unrelated[1].callId = 'wrong';
  assert.equal(pass(unrelated), undefined);
  const failed = [...history(), ...history(wire + '?utm_source=copy', false, 'copy')];
  const guidance = pass(failed);
  assert.ok(guidance.includes(official.url));
  assert.ok(guidance.includes(official.summary));
  assert.doesNotMatch(guidance, /NEVER_STORE|wire.example|watchId|rights|firstSourceUrls/);
  assert.equal(pass(failed), undefined);
  assert.equal(bind()([...failed, ...history(wire, true, 'success')]), undefined);
  assert.equal(bind({}, { officialPublishers: [official] }), undefined);
});

test('no implicit access, same publisher, wrong occurrence, duplicates, exact figures, stale, late, disputed or absent evidence', () => {
  for (const patch of [
    { watchAllowsBackup: false },
    { publisherReusePermitted: false },
    { revision: 2 },
    { date: '2030-01-02' },
    { topic: 'us-markets' },
    { support: 'disputed' },
    { records: [] },
    { seenUrls: [official.url + '?utm_source=x'] },
    { records: [{ ...official, summary: 'The change was 25 basis points.' }] },
    { records: [{ ...official, publishedAt: '2030-01-01T12:00:00Z' }] },
    { records: [{ ...official, publishedAt: '2030-01-02T16:00:00Z' }] },
    { records: [{ ...official, retrievedAt: '2030-01-04T01:00:00Z' }] },
    { records: [official, { ...official, summary: 'The hearing was cancelled.' }] },
    { records: [{ ...official, url: 'https://wire.example/forged' }] }
  ])
    assert.equal(bind(patch)?.(history()), undefined);
  const original = official.url.replace('02a', '02b');
  assert.equal(bind({ firstSourceUrls: [original] })(history(original)), undefined);
});

for (const available of [true, false])
  dailyHttpCase(
    'scheduled failed read uses only a qualified local summary on its existing turn, available=' +
      available,
    async (t, postgres) => {
      const net = mockWebNetwork(t, {
        passthroughLoopback: true,
        routes: {
          'https://wire.example/robots.txt': {
            status: 302,
            headers: { location: 'http://wire.example/robots.txt' }
          }
        }
      });
      const gateway = {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic-brief',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      };
      const workspace = await dailyHttpWorkspace(t, {
        postgres,
        prefix: 'publisher-pass',
        liveConfig: {
          gateway,
          connectivity: { web: true, evidenceReadOutcomes: true },
          limits: { model: 3 }
        },
        env: {
          ETF_GUI_PROVIDER_KEY: 'fixture-only',
          ETF_GUI_DAILY_AUTORUN: '1',
          ETF_GUI_DAILY_WATCH_SKILL: 'daily-watch-brief'
        }
      });
      let now = Date.parse('2030-01-03T00:59:00Z'),
        calls = 0,
        mail = 0;
      const dailyClock = () => now;
      const first = await workspace.launch({ dailyClock });
      const response = await first.post('/api/daily-watch', {
        question: occurrence.question,
        localTime: '09:00',
        enabled: true
      });
      assert.equal(response.status, 201);
      const watch = await response.json();
      await first.close();
      const expected = available
        ? '据[美联储公告摘要](' + official.url + ')，委员会宣布将举行公开听证会。'
        : '本期暂无可核实的公告。';
      const requests = [];
      const active = await workspace.launch({
        dailyClock,
        dailyPublisherPlan: {
          ...plan,
          watchId: watch.id,
          revision: watch.revision ?? 1,
          records: available ? [official] : []
        },
        async onDailyCompleted() {
          mail++;
          throw new Error('no delivery');
        },
        async fetchImpl(url, init) {
          assert.equal(url.href, gateway.endpoint);
          const request = JSON.parse(init.body);
          requests.push(JSON.stringify(request.messages));
          calls++;
          const content =
            calls === 1
              ? {
                  content: null,
                  tool_calls: [
                    {
                      type: 'function',
                      id: 'read',
                      function: {
                        name: 'public_web_read',
                        arguments: JSON.stringify({ url: wire })
                      }
                    }
                  ]
                }
              : {
                  content:
                    requests.at(-1).includes(official.summary) === available
                      ? expected
                      : 'unexpected guidance'
                };
          return Response.json({
            choices: [
              {
                message: { role: 'assistant', ...content },
                finish_reason: calls === 1 ? 'tool_calls' : 'stop'
              }
            ]
          });
        }
      });
      now += 60000;
      await active.sweepDaily();
      await active.sweepDaily();
      const [{ history: entries }] = (await active.daily()).items;
      assert.equal(entries.length, 1);
      const task = { projectDir: workspace.projectDir, runId: entries[0].runId };
      const original = await inspectResearchTask(task);
      assert.equal(
        original.run.status,
        'completed',
        JSON.stringify({
          code: original.run.snapshot.code,
          calls,
          urls: net.calls.map((x) => x.url)
        })
      );
      assert.equal(calls, 2);
      assert.equal(mail, 0);
      assert.deepEqual(original.run.rootUsage, { model: 2, tool: 1 });
      assert.deepEqual(
        net.calls.map((x) => x.url),
        ['https://wire.example/robots.txt']
      );
      assert.ok(!requests[0].includes(official.url));
      assert.equal(requests[1].includes(official.summary), available);
      assert.equal((await readResearchPublication(task)).publication.content.text, expected);
      assert.doesNotMatch(
        JSON.stringify([original, entries, requests]),
        /NEVER_STORE|firstSourceUrls|publisherReusePermitted/
      );
      for (const name of await readdir(workspace.projectDir, { recursive: true }))
        if (name.endsWith('.json'))
          assert.doesNotMatch(
            await readFile(join(workspace.projectDir, name), 'utf8'),
            /NEVER_STORE/
          );
    }
  );
