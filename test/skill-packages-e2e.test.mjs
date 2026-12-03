import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, cp, writeFile, readFile, rm, stat} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openSkillPackageStore} from '../src/skill-packages.mjs';
import {prepareSkillMcpExtensions} from '../src/extensions.mjs';
import {connectFixtureMcp} from '../src/mcp.mjs';
import {run} from '../src/runtime.mjs';

const exec = promisify(execFile), skillId = 'synthetic-research/review-evidence';
const cli = async (...args) => JSON.parse((await exec(process.execPath, ['src/skill-package-cli.mjs', ...args])).stdout);
test('cold CLI install -> explicit enable -> existing runtime -> upgrade -> rollback -> disable -> restart', async t => {
  await mkdir('test-output', {recursive: true});
  const root = await mkdtemp(resolve('test-output/skill-packages-e2e-')), directory = join(root, 'store');
  t.after(() => rm(root, {recursive: true, force: true}));
  const v1 = resolve('fixtures/skill-packages/v1'), v2 = resolve('fixtures/skill-packages/v2');
  const inspected = await cli('inspect', '--source', v1);
  assert.equal(inspected.bodyLoaded, false); assert.equal(inspected.execution, 'not-executed');
  const installed = await cli('install', '--store', directory, '--source', v1);
  const originalDigest = installed.package.digest;
  assert.equal(installed.package.enabled, false);
  assert.deepEqual((await cli('catalog', '--store', directory)).skills, []);
  await cli('enable', '--store', directory, '--id', 'synthetic-research', '--version', '1.0.0');
  const enabled = await cli('read', '--store', directory, '--skill', skillId);
  assert.equal(enabled.text, await readFile(join(v1, 'skills/review-evidence/SKILL.md'), 'utf8'));

  // This is the original registry/extension seam and an actual native Runtime
  // invocation, with the repository's real local stdio MCP fixture connector.
  const store = await openSkillPackageStore({directory, readOnly: true});
  const prepared = await prepareSkillMcpExtensions({catalog: await store.catalog(), connect: connectFixtureMcp});
  let method, resource;
  try {
    const output = await run({question: 'Use the explicitly enabled synthetic evidence method.', outputRoot: join(root, 'runs'),
      requireReport: false, extensions: prepared.extensions, allowedTools: ['list_skills', 'read_skill', 'read_skill_resource'],
      limits: {maxRounds: 5, maxTools: 3, timeoutMs: 15000}, gateway: {mode: 'fixture', async next({messages}) {
        const results = messages.filter(m => m.role === 'tool');
        const call = (id, name, args) => ({kind: 'calls', calls: [{id, name, arguments: args}]});
        if (!results.length) return call('discover', 'list_skills', {});
        assert.ok(results.every(r => r.result.status === 'succeeded'));
        if (results.length === 1) {assert.equal(results[0].result.value.skills[0].id, skillId); return call('method', 'read_skill', {skillId});}
        if (results.length === 2) {method = results[1].result.value; return call('resource', 'read_skill_resource', {skillId, path: 'checklist.txt'});}
        resource = results[2].result.value;
        return {kind: 'final', text: 'Synthetic method and checklist read through existing extensions. Semantic quality is not claimed.'};
      }}});
    assert.equal(output.status, 'completed'); assert.equal(method.package.digest, originalDigest);
    assert.equal(method.text, enabled.text); assert.match(resource.text, /Version one/);
  } finally {await prepared.close(); store.close();}

  const upgraded = await cli('upgrade', '--store', directory, '--source', v2, '--expected-version', '1.0.0');
  assert.equal(upgraded.package.version, '1.1.0'); assert.equal(upgraded.package.enabled, true);
  assert.match((await cli('read', '--store', directory, '--skill', skillId)).text, /version two/);
  const lock = await cli('lock', '--store', directory);
  assert.equal(lock.packages[0].versions.length, 2);
  assert.equal(lock.packages[0].selectedVersion, '1.1.0');

  const broken = join(root, 'bad-package'); await cp(v2, broken, {recursive: true});
  const metadata = JSON.parse(await readFile(join(broken, 'package.json'), 'utf8')); metadata.version = '1.2.0';
  await writeFile(join(broken, 'package.json'), JSON.stringify(metadata));
  await writeFile(join(broken, 'skills/review-evidence/SKILL.md'), 'invalid Skill frontmatter');
  await assert.rejects(cli('upgrade', '--store', directory, '--source', broken, '--expected-version', '1.1.0'), e => {
    assert.equal(e.code, 1); assert.equal(JSON.parse(e.stderr).error, 'SKILL_PACKAGE_SKILLS_INVALID'); return true;
  });
  assert.deepEqual(await cli('lock', '--store', directory), lock);
  assert.match((await cli('read', '--store', directory, '--skill', skillId)).text, /version two/);

  const rolled = await cli('rollback', '--store', directory, '--id', 'synthetic-research', '--version', '1.0.0');
  assert.equal(rolled.package.digest, originalDigest);
  const restarted = await cli('read', '--store', directory, '--skill', skillId);
  assert.equal(restarted.text, enabled.text); assert.equal(restarted.sha256, enabled.sha256);
  await cli('disable', '--store', directory, '--id', 'synthetic-research');
  assert.deepEqual((await cli('catalog', '--store', directory)).skills, []);
  assert.equal((await cli('list', '--store', directory)).packages[0].enabled, false);
  await assert.rejects(cli('read', '--store', directory, '--skill', skillId), e => e.code === 1 && JSON.parse(e.stderr).error === 'SKILL_PACKAGE_SKILL_UNAVAILABLE');
  for (const rootPath of [v1, v2, join(directory, 'objects', originalDigest, 'content'), join(directory, 'objects', upgraded.package.digest, 'content')]) {
    await assert.rejects(stat(join(rootPath, 'script-executed')), {code: 'ENOENT'});
  }
});
