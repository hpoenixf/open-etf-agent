import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createResearchProject } from '../src/research-project.mjs';
import { importProjectSources } from '../src/project-sources.mjs';
import { runResearchCli, parseResearchArguments } from '../src/research-cli.mjs';
test('once CLI confirms, lists, inspects and cancels a real Project without credentials', async () => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/scheduled-cli-'));
  const out = [],
    err = [];
  const io = { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } };
  const cli = (...args) => runResearchCli(['schedule', ...args, '--project', root], io);
  try {
    await createResearchProject({
      directory: root,
      config: {
        schemaVersion: 'research-project@1',
        gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
        capabilities: ['report', 'schedule']
      }
    });
    const source = join(root, 'source.md'),
      question = join(root, 'question.txt'),
      schedule = join(root, 'schedule-input.json');
    await writeFile(source, 'SYNTHETIC source.');
    await writeFile(question, 'Read the source.');
    const bundle = await importProjectSources({ projectDir: root, files: [source] });
    await writeFile(
      schedule,
      JSON.stringify({
        scheduleId: 'cli-once',
        definitionRevision: 1,
        scheduledInstant: new Date(Date.now() + 60000).toISOString(),
        timeZone: 'UTC',
        maxLatenessMs: 10000
      })
    );
    assert.equal(
      await cli(
        'confirm',
        '--run',
        'once',
        '--question',
        question,
        '--manifest',
        bundle.manifestSha256,
        '--schedule',
        schedule,
        '--confirm-once'
      ),
      0,
      err.join('')
    );
    assert.equal(await cli('list'), 0);
    assert.equal(JSON.parse(out.at(-1)).items.length, 1);
    assert.equal(await cli('inspect', '--run', 'once'), 0);
    assert.equal(await cli('run-due'), 0);
    assert.equal(JSON.parse(out.at(-1)).attempted, 0);
    assert.equal(await cli('cancel', '--run', 'once'), 0);
    assert.equal(JSON.parse(out.at(-1)).schedule.state, 'cancelled');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('once CLI rejects recurrence, missing confirmation and invalid batch bounds', () => {
  assert.throws(
    () => parseResearchArguments(['schedule', 'run-due', '--project', 'x', '--cron', '*']),
    { code: 'CLI_UNKNOWN_OPTION' }
  );
  assert.throws(() =>
    parseResearchArguments([
      'schedule',
      'confirm',
      '--project',
      'x',
      '--run',
      'x',
      '--question',
      'q',
      '--manifest',
      'x',
      '--schedule',
      's'
    ])
  );
});
