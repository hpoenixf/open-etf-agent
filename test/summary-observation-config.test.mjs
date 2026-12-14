import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import {
  createResearchProject,
  inspectResearchProject,
  submitResearchTask,
  inspectResearchTask,
  validateResearchConfig
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
const cfg = {
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'observation' },
  capabilities: ['report', 'compaction']
};
const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const hash = (v) => createHash('sha256').update(canonical(v)).digest('hex');
for (const ms of [undefined, 10000, 120000])
  test('new project summary observation persists explicit bounded value ' + ms, async () => {
    await mkdir('test-output', { recursive: true });
    const dir = await mkdtemp(resolve('test-output/summary-config-'));
    try {
      const record = await createResearchProject({
        directory: dir,
        config: {
          ...cfg,
          ...(ms === undefined
            ? {}
            : { compaction: { thresholdBytes: 1000, summaryTimeoutMs: ms, maxSummaryRounds: 4 } })
        }
      });
      assert.equal(record.config.compaction.summaryTimeoutMs, ms ?? 60000);
      const file = join(dir, 'own.md');
      await writeFile(file, 'Synthetic own document.');
      const b = await importProjectSources({ projectDir: dir, files: [file] });
      await submitResearchTask({
        projectDir: dir,
        runId: 'original',
        question: 'Read the source.',
        sourceManifestSha256: b.manifestSha256
      });
      const info = await inspectResearchTask({ projectDir: dir, runId: 'original' });
      assert.equal(
        info.run.definition.config.workingInput.compaction.summaryTimeoutMs,
        ms ?? 60000
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
test('historical omitted summary setting retains original 10s; upper bound remains explicit', async () => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/summary-old-'));
  try {
    await createResearchProject({ directory: dir, config: cfg });
    const path = join(dir, 'project.json'),
      record = JSON.parse(await readFile(path));
    delete record.config.compaction;
    record.configSha256 = hash(record.config);
    await writeFile(path, JSON.stringify(record));
    assert.equal((await inspectResearchProject({ projectDir: dir })).config.compaction, undefined);
    const file = join(dir, 'own.md');
    await writeFile(file, 'Synthetic old document.');
    const b = await importProjectSources({ projectDir: dir, files: [file] });
    await submitResearchTask({
      projectDir: dir,
      runId: 'old',
      question: 'Read the source.',
      sourceManifestSha256: b.manifestSha256
    });
    const info = await inspectResearchTask({ projectDir: dir, runId: 'old' });
    assert.equal(info.run.definition.config.workingInput.compaction.summaryTimeoutMs, 10000);
    assert.throws(
      () =>
        validateResearchConfig({
          ...cfg,
          compaction: { thresholdBytes: 1000, summaryTimeoutMs: 120001, maxSummaryRounds: 4 }
        }),
      /PROJECT_COMPACTION_CONFIG/
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
