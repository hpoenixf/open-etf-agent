import assert from 'node:assert/strict';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';
const src = '../src';
const { readOwnerWebSources } = await import(src + '/conversation-owner-read-sources.mjs');
const { readResearchOutput, inspectResearchTask } = await import(src + '/research-project.mjs');
const {
  OPENCODE_GO_OWNER_PROVIDER: provider,
  OPENCODE_GO_CURRENT_ENDPOINT: endpoint,
  GO_DEEPSEEK_MODEL: model
} = await import(src + '/gateway.mjs');
const good = 'https://verified.example/notice',
  bad = 'https://missing.example/notice';
const result = (message, finish_reason) =>
  Response.json({
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }
  });
const call = (id, url) =>
  result(
    {
      content: null,
      tool_calls: [
        {
          id,
          type: 'function',
          function: { name: 'public_web_read', arguments: JSON.stringify({ url }) }
        }
      ]
    },
    'tool_calls'
  );
dailyHttpCase(
  'a scheduled brief publishes verified evidence after a settled invalid redirect without touching mail',
  async (t, postgres) => {
    const net = mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://verified.example/robots.txt': { status: 404 },
        [good]: {
          body: 'Official synthetic release. Portfolio exposure was 12 percent in the reported period.'
        },
        'https://missing.example/robots.txt': {
          status: 302,
          headers: { location: 'http://missing.example/robots.txt' }
        }
      }
    });
    const cfg = {
      gateway: { provider, endpoint, model, apiKeyEnv: 'ETF_GUI_PROVIDER_KEY' },
      limits: { model: 12 },
      connectivity: { web: true }
    };
    const env = {
      ETF_GUI_PROVIDER_KEY: 'synthetic-no-external-provider-key',
      ETF_GUI_DAILY_AUTORUN: '1'
    };
    let now = Date.parse('2030-01-03T00:59:00Z'),
      n = 0,
      evidenceSeen = false;
    const dailyClock = () => now;
    const fixture = await dailyHttpWorkspace(t, {
      liveConfig: cfg,
      env,
      postgres,
      prefix: 'daily-brief-web-recovery'
    });
    const { projectDir } = fixture;
    let mail = 0;
    const controls = {
      async onDailyCompleted() {
        mail++;
        throw new Error('Unexpected test mail');
      },
      dailyClock,
      fetchImpl: async (url, options) => {
        assert.equal(url.href, endpoint);
        n++;
        const msg = JSON.parse(options.body).messages;
        const tool = (id) => JSON.parse(msg.find((x) => x.tool_call_id === id).content);
        if (n === 1) return call('verified', good);
        const verified = tool('verified');
        assert.match(verified.value.text, /12 percent/);
        if (n === 2) return call('rejected', bad);
        const rejected = tool('rejected');
        assert.equal(rejected.value.status, 'unavailable');
        assert.equal(rejected.value.reason, 'WEB_URL_INVALID');
        assert.equal(rejected.value.automaticReplayAllowed, false);
        evidenceSeen = true;
        return result(
          {
            content:
              '据已核实的公告，报告期内该项敞口为 12%。 [[WEB:' +
              verified.value.manifestSha256 +
              ':1]]'
          },
          'stop'
        );
      }
    };
    const workspace = await fixture.launch(controls);
    const created = await workspace.post('/api/daily-watch', {
      question: '早报：总结已核实的公告',
      localTime: '09:00',
      enabled: true
    });
    assert.equal(created.status, 201);
    now += 60_000;
    await workspace.sweepDaily();
    await workspace.sweepDaily();
    const [watch] = (await workspace.daily()).items;
    assert.equal(watch.requiresReview, false);
    assert.equal(watch.history.length, 1);
    const [entry] = watch.history;
    const { definition, run } = await inspectResearchTask({ projectDir, runId: entry.runId });
    assert.equal(
      run.status,
      'completed',
      JSON.stringify({
        status: run.status,
        code: run.snapshot.code,
        n,
        evidenceSeen,
        urls: net.calls.map((x) => x.url)
      })
    );
    const output = await readResearchOutput({ projectDir, runId: run.runId });
    assert.equal(output.publicationStatus, 'published');
    const sources = await readOwnerWebSources({
      projectDir,
      definition,
      run,
      publication: output.publication
    });
    assert.equal(sources.availability, 'available');
    assert.equal(sources.readSources.length, 1);
    const [source] = sources.readSources;
    assert.equal(source.url, good);
    assert.equal(source.cited, true);
    assert.ok(output.answer.text.includes('[[' + source.citationRef + ']]'));
    assert.match(output.answer.text, /12%/);
    await workspace.close();
    const cold = await fixture.launch(controls);
    await cold.sweepDaily();
    assert.deepEqual((await cold.daily()).items, [watch]);
    const saved = await cold.get(
      '/api/conversations/' + entry.conversationId + '/messages/' + entry.messageId + '/body'
    );
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).body.text, output.answer.text);
    assert.equal(mail, 0);
    assert.equal(evidenceSeen, true);
    assert.equal(n, 3);
    assert.deepEqual(
      net.calls.map((x) => x.url),
      ['https://verified.example/robots.txt', good, 'https://missing.example/robots.txt']
    );
  }
);
