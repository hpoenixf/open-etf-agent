import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createToolHost } from '../src/tools/host.mts';
import { createChatGateway } from '../src/providers/chat.mts';
async function dir() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/typed-reader-'));
}
const call = (id, args) => ({ id, name: 'read_result', arguments: args });
const options = (directory) => ({
  directory,
  hostProjection: 'host-results@2',
  projectionOwner: { runId: 'parent', rootId: 'root' },
  confirmDerivedConsumption: async () => true
});
test('v2 reader branches preserve disjoint source and derived wire constraints', async () => {
  const host = await createToolHost(options(await dir())),
    def = host.definitions.find((x) => x.name === 'read_result'),
    s = def.parameters;
  assert.equal(s.oneOf.length, 2);
  assert.deepEqual(s.oneOf[0], {
    type: 'object',
    properties: { resultRef: { type: 'string', pattern: '^result:sha256:[a-f0-9]{64}$' } },
    required: ['resultRef'],
    additionalProperties: false
  });
  assert.equal(s.oneOf[1].properties.resultRef.pattern, '^derived:sha256:[a-f0-9]{64}$');
  assert.deepEqual(s.oneOf[1].required, ['resultRef']);
  assert.equal(s.oneOf[1].additionalProperties, false);
  assert.deepEqual(s.oneOf[1].properties.selection, s.properties.selection);
  assert.match(def.description, /do not supply selection for source refs/);
  let wire = 0;
  const gateway = createChatGateway({
    endpoint: 'https://synthetic.invalid/chat/completions',
    model: 'fixture',
    apiKey: 'fake-only',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    fetchImpl: async (_u, i) => {
      wire++;
      assert.deepEqual(
        JSON.parse(i.body).tools.find((t) => t.function.name === 'read_result').function,
        def
      );
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'fixture' } }]
      });
    }
  });
  await gateway.next({ tools: host.definitions, messages: [{ role: 'user', content: 'schema' }] });
  assert.equal(wire, 1);
});
test('v2 source selection is still rejected; exact source and derived defaults/pages retain bounds and owners', async () => {
  const directory = await dir();
  let consumed = false;
  const value = {
    sources: [],
    child: {
      schemaVersion: 'child-execution-handoff@1',
      parentRunId: 'parent',
      rootId: 'root',
      runId: 'child',
      callId: 'delegate',
      methodDescriptor: { id: 'method', version: '1' },
      derived: true,
      summary: '中🙂'.repeat(2500)
    }
  };
  const extension = {
    name: 'delegate_child',
    description: 'Offline original producer',
    parameters: { type: 'object' },
    sourceResults: true,
    validate() {},
    async execute() {
      return structuredClone(value);
    },
    async verifyResult(v) {
      assert.deepEqual(v, value);
    }
  };
  const config = {
      ...options(directory),
      extensions: [extension],
      confirmDerivedConsumption: async () => consumed
    },
    host = await createToolHost(config);
  const source = await host.execute({
    id: 'src',
    name: 'read_page',
    arguments: { documentId: 'atlas-a', page: 1 }
  });
  assert.equal(source.status, 'succeeded');
  const ref = source.value.resultRef;
  const bad = await host.execute(
    call('bad', { resultRef: ref, selection: { offset: 0, limit: 1024 } })
  );
  assert.equal(bad.status, 'rejected');
  assert.equal(bad.dispatched, false);
  const correct = await host.execute(call('correct', { resultRef: ref }));
  assert.equal(correct.status, 'succeeded');
  assert.equal(correct.value.sha256, source.value.sha256);
  assert.equal(
    (await host.execute({ id: 'delegate', name: 'delegate_child', arguments: {} })).status,
    'succeeded'
  );
  const derived = host.snapshot().results.find((r) => r.kind === 'derived').resultRef;
  assert.equal((await host.execute(call('early', { resultRef: derived }))).status, 'failed');
  consumed = true;
  const first = await host.execute(call('first', { resultRef: derived }));
  assert.equal(first.status, 'succeeded');
  assert.equal(first.value.coverage.returned, 1024);
  const args = { resultRef: derived, selection: { offset: 1024, limit: 4096 } },
    next = await host.execute(call('next', args));
  assert.equal(next.status, 'succeeded');
  assert.equal(next.value.coverage.nextOffset, null);
  for (const selection of [
    { offset: -1, limit: 1 },
    { offset: 0, limit: 4097 },
    { offset: 0, limit: 0 }
  ])
    assert.equal(
      (await host.execute(call('range', { resultRef: derived, selection }))).status,
      'rejected'
    );
  const cold = await createToolHost({ ...config, restore: host.snapshot(), readOnly: true });
  await cold.verifyResult(call('next', args), next);
  const foreign = await createToolHost({
    ...config,
    projectionOwner: { runId: 'foreign', rootId: 'root' }
  });
  assert.equal((await foreign.execute(call('foreign', { resultRef: derived }))).status, 'failed');
});
test('absent-policy reader remains original-only and v1 retains original union shape', async () => {
  const legacy = await createToolHost({ directory: await dir() }),
    v1 = await createToolHost({ ...options(await dir()), hostProjection: 'host-results@1' });
  assert.equal(
    legacy.definitions.find((x) => x.name === 'read_result').parameters.properties.resultRef
      .pattern,
    '^result:sha256:[a-f0-9]{64}$'
  );
  assert.equal(v1.definitions.find((x) => x.name === 'read_result').parameters.oneOf, undefined);
  assert.equal(
    (await legacy.execute(call('no', { resultRef: 'derived:sha256:' + 'a'.repeat(64) }))).status,
    'rejected'
  );
});
test(
  'old fixed binary Host snapshot reopens under new binary without definitions drift',
  { skip: !process.env.OLD_READER_BASELINE },
  async () => {
    const directory = await dir(),
      baseline = resolve(process.env.OLD_READER_BASELINE),
      outfile = join(directory, 'old.safe.json');
    const code = `import {createToolHost} from ${JSON.stringify(pathToFileURL(join(baseline, 'src/tools.mjs')).href)};import {writeFile} from 'node:fs/promises';const host=await createToolHost({...${JSON.stringify({ ...options(directory), confirmDerivedConsumption: undefined, hostProjection: 'host-results@1' })},confirmDerivedConsumption:async()=>true});const call={id:'src',name:'read_page',arguments:{documentId:'atlas-a',page:1}};const result=await host.execute(call);await writeFile(${JSON.stringify(outfile)},JSON.stringify({definitions:host.definitions,snapshot:host.snapshot(),call,result,pid:process.pid}));`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
      timeout: 10000
    });
    assert.equal(child.status, 0, child.stderr);
    const old = JSON.parse(await readFile(outfile));
    assert.notEqual(old.pid, process.pid);
    const reopened = await createToolHost({
      ...options(directory),
      hostProjection: 'host-results@1',
      restore: old.snapshot,
      readOnly: true
    });
    assert.deepEqual(reopened.definitions, old.definitions);
    await reopened.verifyResult(old.call, old.result);
  }
);
test(
  'old d249 task checkpoint resumes with new binary v1 policy; newly submitted task freezes v3',
  { skip: !process.env.OLD_READER_BASELINE },
  async () => {
    const directory = await dir(),
      projectDir = join(directory, 'project'),
      out = join(directory, 'old-task.safe.json'),
      baseline = resolve(process.env.OLD_READER_BASELINE);
    const script = `import * as p from ${JSON.stringify(pathToFileURL(join(baseline, 'src/research-project.mjs')).href)};import {importProjectSources} from ${JSON.stringify(pathToFileURL(join(baseline, 'src/project-sources.mjs')).href)};import {writeFile} from 'node:fs/promises';const projectDir=${JSON.stringify(projectDir)};await p.createResearchProject({directory:projectDir,config:{schemaVersion:'research-project@1',gateway:{mode:'fixture',provider:'synthetic',protocol:'fixture@1',model:'fixture'},capabilities:['report']}});const file=${JSON.stringify(join(directory, 'source.txt'))};await writeFile(file,'Synthetic source: enrollment is not approval.');const sources=await importProjectSources({projectDir,files:[file]});const args={projectDir,runId:'old-task',question:'Read source and save a report.',sourceManifestSha256:sources.manifestSha256};await p.submitResearchTask(args);const stop=new AbortController();const result=await p.workResearchTask({...args,hostSignal:stop.signal,onCheckpoint:async e=>{if(e.phase==='result-consumed')stop.abort();},gateway:{mode:'fixture',async next(){return{kind:'calls',calls:[{id:'read',name:'read_page',arguments:{documentId:sources.catalog.documents[0].id,page:1}}]};}}});await writeFile(${JSON.stringify(out)},JSON.stringify({args,pid:process.pid,state:await p.inspectResearchTask(args)}));`;
    const first = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 10000
    });
    assert.equal(first.status, 0, first.stderr);
    const old = JSON.parse(await readFile(out));
    assert.equal(old.state.definition.hostProjection, 'host-results@1');
    assert.equal(old.state.run.status, 'active');
    assert.notEqual(old.pid, process.pid);
    const p = await import('../src/research-project/project.mts');
    let requests = 0;
    await p.workResearchTask({
      ...old.args,
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          requests++;
          const results = messages.filter((m) => m.role === 'tool');
          if (!results.some((m) => m.result.value?.path === 'report.md'))
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'save',
                  name: 'save_report',
                  arguments: {
                    text: '# Synthetic resumed report',
                    sourceIds: results
                      .filter((m) => m.result.value?.sourceId)
                      .map((m) => m.result.value.sourceId)
                  }
                }
              ]
            };
          return { kind: 'final', text: 'Saved.' };
        }
      }
    });
    const end = await p.inspectResearchTask(old.args);
    assert.equal(end.run.status, 'completed');
    assert.equal(end.definition.hostProjection, 'host-results@1');
    assert.equal(requests, 2);
    await p.readResearchReport(old.args);
    await p.submitResearchTask({ ...old.args, runId: 'new-task' });
    assert.equal(
      (await p.inspectResearchTask({ ...old.args, runId: 'new-task' })).definition.hostProjection,
      'host-results@3'
    );
  }
);
