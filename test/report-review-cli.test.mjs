import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runSpecialistDemo } from '../src/specialist-demo.mjs';
const cli = (...args) =>
  spawnSync(process.execPath, ['src/report-review-cli.mjs', ...args], {
    encoding: 'utf8',
    timeout: 10000
  });
test('separate CLI processes prepare run and cold read identical result', async () => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/review-cli-'));
  const original = await runSpecialistDemo({ directory: root + '/source' });
  const before = await readFile(original.directory + '/report.md');
  const prepared = cli(
    'prepare',
    '--session',
    root + '/review',
    '--source',
    original.directory,
    '--revision',
    original.receipt.revisionId,
    '--request',
    'cli'
  );
  assert.equal(prepared.status, 0, prepared.stderr);
  const { runId } = JSON.parse(prepared.stdout);
  const first = cli('run', '--session', root + '/review', '--run', runId);
  assert.equal(first.status, 0, first.stderr);
  const cold = cli('read', '--session', root + '/review', '--run', runId);
  assert.equal(cold.status, 0, cold.stderr);
  assert.deepEqual(JSON.parse(cold.stdout), JSON.parse(first.stdout));
  assert.deepEqual(await readFile(original.directory + '/report.md'), before);
  assert.equal(JSON.parse(first.stdout).rootUsage.model, 1);
  assert.equal(
    cli('cancel', '--session', root + '/review', '--run', runId, '--extra', 'x').status,
    2
  );
});
test('trusted CLI Gateway factory receives original Session; prepare and terminal reread do not invoke it', async () => {
  const { writeFile, access } = await import('node:fs/promises');
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/review-module-'));
  const original = await runSpecialistDemo({ directory: root + '/source' });
  const module = root + '/host.mjs',
    marker = root + '/calls';
  const gatewayUrl = new URL('../src/providers/chat.mts', import.meta.url).href,
    admissionUrl = new URL('../src/admission/owner.mts', import.meta.url).href;
  await writeFile(
    module,
    `import {appendFile} from 'node:fs/promises';\nimport {createChatGateway} from ${JSON.stringify(gatewayUrl)};\nimport {createSharedAdmission} from ${JSON.stringify(admissionUrl)};\nexport const gatewayBinding={mode:'live',provider:'offline',protocol:'chat-completions',model:'synthetic',version:'1'};\nexport async function createGateway({session,directory,runId}){await appendFile(${JSON.stringify(marker)},'factory\\n');const admission=await createSharedAdmission({directory:directory+'/capacity',routeId:'synthetic'});const native=createChatGateway({endpoint:'https://synthetic.invalid/chat/completions',model:'synthetic',apiKey:'synthetic-placeholder',authorization:{providerApproved:true,syntheticDataApproved:true,costApproved:true},fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({findings:[],unchecked:['Offline fixture only.']})}}]}),{status:200})});return {gateway:admission.wrap(native,{session,runId}),close:()=>admission.close()};}`
  );
  const prepared = cli(
    'prepare',
    '--session',
    root + '/review',
    '--source',
    original.directory,
    '--revision',
    original.receipt.revisionId,
    '--request',
    'module',
    '--gateway-module',
    module
  );
  assert.equal(prepared.status, 0, prepared.stderr);
  await assert.rejects(access(marker), { code: 'ENOENT' });
  const { runId } = JSON.parse(prepared.stdout);
  const args = ['run', '--session', root + '/review', '--run', runId, '--gateway-module', module];
  const executed = cli(...args);
  assert.equal(executed.status, 0, executed.stderr);
  assert.equal(JSON.parse(executed.stdout).status, 'completed');
  assert.equal(cli(...args).status, 0);
  assert.equal(await readFile(marker, 'utf8'), 'factory\n');
  assert.equal(
    cli(
      'read',
      '--session',
      root + '/review',
      '--run',
      runId,
      '--gateway-module',
      root + '/missing.mjs'
    ).status,
    2
  );
});
