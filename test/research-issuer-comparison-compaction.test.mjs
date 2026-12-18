import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { sha256, readCatalogPage } from '../src/artifacts/source.mts';
import { compareIssuerPages } from '../src/finance/issuer-evidence.mts';
import { workResearchTask } from '../src/research-project/project.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';

const exec = promisify(execFile);
const pair = JSON.parse(await readFile('fixtures/etf-compare/issuer-pair.json', 'utf8'));
const question = 'fixtures/etf-compare/issuer-question.txt';
const start = '2026-10-01',
  end = '2026-10-30';

test('the same two issuer pages survive real history compaction and network-disabled cold readback', async (t) => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/comparison-compacted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // The same padded, synthetic bytes are used on both sides of the comparison.
  // Padding makes dropping an earlier source from model context observable.
  const docs = await Promise.all(
    pair.map(async (p, i) => {
      const original = JSON.parse(await readFile(p, 'utf8'));
      const path = join(dir, 'issuer-' + i + '.txt');
      await writeFile(path, JSON.stringify(original) + ' '.repeat(4000) + '\n');
      return path;
    })
  );
  const fileList = join(dir, 'sources.json');
  await writeFile(fileList, JSON.stringify(docs));
  const cli = async (args, cold = false) => {
    const guard =
      'data:text/javascript,' + encodeURIComponent('globalThis.fetch=()=>process.exit(95)');
    const result = await exec(
      process.execPath,
      [...(cold ? ['--import', guard] : []), 'src/research-cli.mjs', ...args],
      { timeout: 30000 }
    );
    return JSON.parse(result.stdout);
  };
  const outcomes = [];
  for (const compact of [false, true]) {
    const project = join(dir, compact ? 'with' : 'without');
    const base = ['--project', project],
      run = 'same-pair';
    const config = join(dir, (compact ? 'with' : 'without') + '.json');
    await writeFile(
      config,
      JSON.stringify({
        schemaVersion: 'research-project@1',
        gateway: {
          mode: 'fixture',
          provider: 'test',
          protocol: 'fixture@1',
          model: 'compaction-fixture'
        },
        capabilities: compact ? ['report', 'compaction'] : ['report'],
        limits: { model: 12, tool: 7, maxRounds: 11, maxTools: 7, timeoutMs: 45000 },
        contextBytes: 65536,
        ...(compact ? { compaction: { thresholdBytes: 1, maxSummaryRounds: 4 } } : {})
      })
    );
    await cli(['project', 'init', ...base, '--config', config]);
    const { manifestSha256 } = await cli(['source', 'import', ...base, '--files', fileList]);
    const { catalog } = await loadProjectSources({ projectDir: project, manifestSha256 });
    const sources = catalog.documents.map((d) =>
      readCatalogPage(catalog, { documentId: d.id, page: 1 })
    );
    const expected = compareIssuerPages(sources, start, end);
    const frozen = expected.text + '\n[1] [2]';
    await cli([
      'run',
      'submit',
      ...base,
      '--run',
      run,
      '--question',
      question,
      '--manifest',
      manifestSha256,
      '--report-delivery',
      'artifact-required@1'
    ]);
    let main = 0,
      summaries = 0,
      coveredFirst = false;
    const call = (id, name, args) => ({
      kind: 'calls',
      calls: [{ id, name, arguments: args }],
      usage: null
    });
    const finished = await workResearchTask({
      projectDir: project,
      runId: run,
      gateway: {
        mode: 'fixture',
        async next({ messages, tools }) {
          if (!tools.length && main < 4) {
            summaries++;
            return {
              kind: 'final',
              text: 'Retain the original issuer references and their frozen as-of dates.'
            };
          }
          const note = messages.find((m) => m.result?.value?.kind === 'derived-working-note')
            ?.result.value;
          if (
            note?.sourceRefs.some((ref) => ref.sourceId === sources[0].sourceId) &&
            !messages.some((m) => m.callId === 'early')
          )
            coveredFirst = true;
          const n = main++;
          if (n < 3)
            return call(['early', 'late', 'reread'][n], 'read_page', {
              documentId: sources[n === 0 ? 0 : 1].documentId,
              page: 1
            });
          if (n === 3)
            return call('save', 'save_report', {
              text: frozen,
              sourceIds: sources.map((x) => x.sourceId)
            });
          return { kind: 'final', text: 'Frozen comparison saved.' };
        }
      }
    });
    assert.equal(finished.run.status, 'completed', finished.run.snapshot.code);
    assert.equal(coveredFirst, compact);
    assert.equal(summaries > 0, compact);
    const args = [...base, '--run', run];
    const original = await cli(['run', 'report', ...args], true);
    const saved = await cli(
      ['report', 'compare-etf', ...args, '--start', start, '--as-of', end],
      true
    );
    const reopened = await cli(['report', 'read-etf', ...args, '--digest', saved.digest], true);
    const body = await cli(['run', 'report', ...args], true);
    assert.equal(original.report.text.split('\n\n## Acquired sources\n')[0], frozen);
    assert.deepEqual(body.report, original.report);
    assert.deepEqual(reopened, saved);
    assert.deepEqual(reopened.comparison, expected.comparison);
    const checkScript = `import {loadProjectSources} from './src/research-project/sources.mts';import {readCatalogPage} from './src/artifacts/source.mts';globalThis.fetch=()=>process.exit(96);const [projectDir,manifestSha256,documentId]=process.argv.slice(1);const {catalog}=await loadProjectSources({projectDir,manifestSha256});console.log(JSON.stringify(readCatalogPage(catalog,{documentId,page:1}))); `;
    const cold = JSON.parse(
      (
        await exec(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            checkScript,
            project,
            manifestSha256,
            sources[0].documentId
          ],
          { timeout: 30000 }
        )
      ).stdout
    );
    assert.deepEqual(cold, sources[0]);
    assert.equal(sha256(cold.text), cold.sha256);
    assert.equal(reopened.citations[0].sourceId, cold.sourceId);
    outcomes.push({
      text: body.report.text.split('\n\n## Acquired sources\n')[0],
      citations: reopened.citations,
      comparison: reopened.comparison
    });
  }
  assert.deepEqual(outcomes[0], outcomes[1]);
});
