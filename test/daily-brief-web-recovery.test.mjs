import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sha256 } from '../src/artifacts/source.mts';
import { readOwnerWebSources } from '../src/conversation/owner-read-sources.mts';
import { readResearchOutput, inspectResearchTask } from '../src/research-project/project.mts';
import {
  OPENCODE_GO_OWNER_PROVIDER as provider,
  OPENCODE_GO_CURRENT_ENDPOINT as endpoint,
  GO_DEEPSEEK_MODEL as model
} from '../src/providers/chat.mts';
import { dailyHttpCase, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { mockWebNetwork } from './fixtures/web-network.mjs';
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
    await cold.close();
    const isolated = await mkdtemp(resolve('test-output/daily-portable-'));
    t.after(() => rm(isolated, { recursive: true, force: true }));
    const cli = resolve('src/report-bundle-cli.mjs'),
      bundle = join(isolated, 'brief.json');
    const exportArgs = [
      'export-recovery',
      '--project',
      projectDir,
      '--run',
      run.runId,
      '--conversation',
      entry.conversationId,
      '--message',
      entry.messageId,
      '--review-body',
      output.answer.sha256,
      '--revision',
      'publication:' + output.answer.sha256,
      '--out',
      bundle
    ];
    const exportFromOwner = (args) =>
      execFileSync(process.execPath, [cli, ...args], {
        cwd: isolated,
        env: Object.fromEntries(
          ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].map((key) => [
            key,
            process.env[key]
          ])
        ),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
    const wrong = [...exportArgs];
    wrong[wrong.indexOf('--message') + 1] = 'day-2030-01-04';
    assert.throws(() => exportFromOwner(wrong), { status: 1 });
    const transfer = JSON.parse(exportFromOwner(exportArgs));
    const original = await readFile(bundle, 'utf8');
    assert.doesNotMatch(
      original,
      /synthetic-no-external-provider-key|onDailyCompleted|destination|toAddress|receiptId|publication-receipt|bindingHash/
    );
    // A new checkout has no origin Project, accounts, plans, or credentials.
    await writeFile(join(isolated, 'project.json'), '{"config":{"gateway":"unrelated"}}\n');
    const recover = () =>
      execFileSync(
        process.execPath,
        [
          '--permission',
          '--allow-fs-read=*',
          cli,
          'recover',
          '--bundle',
          bundle,
          '--expect-manifest',
          transfer.manifestSha256,
          '--revision',
          transfer.revisionId
        ],
        { cwd: isolated, env: {}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    const a = recover(),
      recovered = JSON.parse(a);
    assert.equal(recover(), a);
    assert.equal(recovered.body.text, output.answer.text);
    assert.equal(recovered.body.sha256, sha256(output.answer.text));
    assert.equal(recovered.revisionId, 'publication:' + output.answer.sha256);
    assert.deepEqual(recovered.artifacts, []);
    assert.deepEqual(recovered.citations, [
      {
        reference: source.citationRef,
        url: good,
        page: source.page,
        sha256: source.sha256,
        text: source.text
      }
    ]);
    assert.deepEqual((await readdir(isolated)).sort(), ['brief.json', 'project.json']);
    assert.equal(mail, 0);
    assert.equal(evidenceSeen, true);
    assert.equal(n, 3);
    assert.deepEqual(
      net.calls.map((x) => x.url),
      ['https://verified.example/robots.txt', good, 'https://missing.example/robots.txt']
    );
  }
);
