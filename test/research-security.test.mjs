import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
async function files(dir) {
  const found = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) found.push(...(await files(p)));
    else if (e.isFile()) found.push(p);
  }
  return found;
}
for (const mode of ['json-final', 'json-tool', 'sse-final', 'fetch-error'])
  test('research refuses credential echo before durable result: ' + mode, async (t) => {
    await mkdir('test-output', { recursive: true });
    const root = await mkdtemp(resolve('test-output/credential-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const key = 'SYNTHETIC_CREDENTIAL_ECHO_\"_\\_740';
    await createResearchProject({
      directory: root,
      config: {
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'live',
          provider: 'synthetic',
          protocol: 'chat-completions',
          model: 'synthetic',
          endpoint: 'https://synthetic.invalid/v1/chat/completions',
          apiKeyEnv: 'SYNTHETIC_KEY',
          stream: mode === 'sse-final'
        },
        capabilities: ['report']
      }
    });
    const selected = join(root, 'input.md');
    await writeFile(selected, 'Synthetic source.');
    const bundle = await importProjectSources({ projectDir: root, files: [selected] });
    await submitResearchTask({
      projectDir: root,
      runId: 'echo',
      question: 'Read original source and report.',
      sourceManifestSha256: bundle.manifestSha256,
      authorization: { providerApproved: true, dataApproved: true, costApproved: true }
    });
    let requests = 0;
    const fetchImpl = async () => {
      requests++;
      if (mode === 'fetch-error') throw new Error(key);
      if (mode === 'sse-final')
        return new Response(
          'data: ' +
            JSON.stringify({
              choices: [{ index: 0, delta: { content: key }, finish_reason: 'stop' }]
            }) +
            '\n\ndata: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } }
        );
      const tool = mode === 'json-tool';
      return new Response(
        JSON.stringify({
          choices: [
            {
              index: 0,
              finish_reason: tool ? 'tool_calls' : 'stop',
              message: tool
                ? {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'leak',
                        type: 'function',
                        function: {
                          name: 'save_report',
                          arguments: JSON.stringify({ text: key, sourceIds: [] })
                        }
                      }
                    ]
                  }
                : { role: 'assistant', content: key }
            }
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        }),
        { headers: { 'content-type': 'application/json' } }
      );
    };
    const result = await workResearchTask({
      projectDir: root,
      runId: 'echo',
      apiKey: key,
      fetchImpl
    });
    assert.equal(requests, 1);
    assert.equal(result.run.status, 'failed');
    assert.equal(result.run.rootUsage.model, 1);
    assert.equal(result.run.snapshot.gatewayOutcome, 'unknown');
    for (const path of await files(root))
      assert.equal((await readFile(path)).includes(Buffer.from(key)), false, path);
    const before = requests;
    await workResearchTask({ projectDir: root, runId: 'echo', apiKey: key, fetchImpl });
    assert.equal(requests, before);
  });
test('research Schedule uses its original task-time anchor and rejects invalid windows before record', async (t) => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/schedule-time-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await createResearchProject({
    directory: root,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'test' },
      capabilities: ['report', 'schedule', 'task-time'],
      timeZone: 'UTC'
    }
  });
  const selected = join(root, 'input.md');
  await writeFile(selected, 'Synthetic time evidence.');
  const bundle = await importProjectSources({ projectDir: root, files: [selected] });
  const base = {
      projectDir: root,
      runId: 'scheduled',
      question: 'Report when due.',
      sourceManifestSha256: bundle.manifestSha256
    },
    schedule = {
      scheduleId: 'later',
      definitionRevision: 1,
      scheduledInstant: new Date(Date.now() + 60000).toISOString(),
      timeZone: 'Asia/Shanghai',
      maxLatenessMs: 1000
    };
  await assert.rejects(
    submitResearchTask({ ...base, schedule: { ...schedule, maxLatenessMs: 300000 } }),
    (e) => e.code === 'PROJECT_SCHEDULE_WINDOW'
  );
  await assert.rejects(readFile(join(root, 'tasks/scheduled.json')), (e) => e.code === 'ENOENT');
  await submitResearchTask({ ...base, schedule });
  const inspected = await inspectResearchTask(base);
  assert.equal(inspected.definition.taskTime.anchorInstant, schedule.scheduledInstant);
  assert.equal(inspected.definition.taskTime.timeZone, schedule.timeZone);
  assert.equal(inspected.run, null);
  await submitResearchTask({ ...base, schedule });
});
