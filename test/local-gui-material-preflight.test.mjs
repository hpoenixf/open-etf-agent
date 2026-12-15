import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { dailyHttpPostgres, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import { loadProjectSources } from '../src/research-project/sources.mts';
import { inspectResearchTask } from '../src/research-project/project.mts';
import { inspectWebAcquisition } from '../src/web/acquisition.mts';

import {
  digest,
  env,
  liveConfig,
  originalCsv,
  originalPdf,
  originalTaskList,
  register,
  root
} from './fixtures/research-material-workspace.mjs';

const projection = (items) => items.map(({ id, status }) => [id, status]);

test(
  'owner freezes mixed original evidence, then separately submits through the existing PG Run',
  dailyHttpPostgres,
  async (t) => {
    const workspace = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'material-selection'
    });
    let models = 0;
    const response = (call) =>
      Response.json({
        choices: [
          {
            message: { role: 'assistant', ...call },
            finish_reason: call.tool_calls ? 'tool_calls' : 'stop'
          }
        ]
      });
    const tool = (name, args) =>
      response({
        tool_calls: [
          { id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }
        ]
      });
    const options = {
      async fetchImpl(url, init) {
        assert.equal(String(url), liveConfig.gateway.endpoint);
        models++;
        const body = JSON.parse(init.body);
        const names = body.tools.map((entry) => entry.function.name);
        assert.ok(names.includes('read_page'));
        assert.ok(names.includes('read_pdf_page'));
        assert.ok(!names.includes('public_web_read'));
        if (models === 1) return tool('read_pdf_page', { page: 3 });
        if (models === 2)
          return tool('read_page', { documentId: 'text:' + digest(originalCsv), page: 1 });
        if (models === 3) {
          const results = body.messages
            .filter((m) => m.role === 'tool')
            .map((m) => JSON.parse(m.content).value);
          assert.match(results[0].text, /Physical page three/);
          assert.equal(results[1].text, originalCsv.toString('utf8'));
          return tool('save_report', {
            text: '# Frozen evidence\n\nPDF [1], CSV [2].',
            sourceIds: results.map((r) => r.sourceId)
          });
        }
        assert.equal(models, 4);
        return response({ content: 'Saved the two verified originals.' });
      }
    };
    let host = await workspace.launch(options);
    const { store, projectId, pdfFile, csvFile } = await register(workspace, host, {
      pdf: 'source-pdf',
      csv: 'source-csv',
      stale: 'stale-text'
    });
    const prefix = await originalTaskList(workspace);
    const picked = [
      { id: 'source-pdf', version: 1 },
      { id: 'source-csv', version: 1 }
    ];
    const missing = await host
      .post(root + '/preview', {
        projectId,
        items: [{ id: 'missing-source', version: 1 }, picked[0]]
      })
      .then((r) => r.json());
    assert.equal(missing.canFreeze, false);
    assert.deepEqual(projection(missing.items), [
      ['missing-source', 'missing'],
      ['source-pdf', 'readable']
    ]);
    const preview = async (items = picked) => {
      const r = await host.post(root + '/preview', { projectId, items });
      assert.equal(r.status, 200, await r.clone().text());
      return r.json();
    };
    const freeze = async (previewId, items = picked) => {
      const r = await host.post(root + '/freeze', { projectId, items, previewId });
      assert.equal(r.status, 201, await r.clone().text());
      return r.json();
    };
    const choices = await host.get(root).then((r) => r.json());
    assert.deepEqual(choices.items, [
      { id: 'source-csv', version: 1 },
      { id: 'source-pdf', version: 1 },
      { id: 'stale-text', version: 1 }
    ]);
    const unreadableFile = join(workspace.projectDir, 'blank.txt');
    await writeFile(unreadableFile, '  ');
    await store.import({ id: 'unreadable-text', file: unreadableFile });
    const unreadable = await preview([picked[0], { id: 'unreadable-text', version: 1 }]);
    assert.deepEqual(projection(unreadable.items), [
      ['source-pdf', 'readable'],
      ['unreadable-text', 'unreadable']
    ]);
    assert.equal(unreadable.canFreeze, false);
    const view = await preview();
    assert.equal(view.canFreeze, true);
    const pdf = view.items.find((item) => item.kind === 'pdf');
    assert.deepEqual(
      pdf.pages.map(({ page, readable }) => [page, readable]),
      [
        [1, true],
        [2, false],
        [3, true]
      ]
    );
    const text = view.items.find((item) => item.kind === 'text');
    assert.equal(text.preview.text, originalCsv.toString('utf8'));
    assert.doesNotMatch(JSON.stringify(view), /fixture-placeholder/);

    const staleItems = [picked[0], { id: 'stale-text', version: 1 }];
    const stalePreview = await preview(staleItems);
    const stale = await freeze(stalePreview.previewId, staleItems);
    await store.remove({ id: 'stale-text', expectedRevision: 1 });
    assert.equal(
      (
        await host.post(root + '/freeze', {
          projectId,
          items: staleItems,
          previewId: stalePreview.previewId
        })
      ).status,
      409
    );
    assert.deepEqual(projection((await preview(staleItems)).items), [
      ['source-pdf', 'readable'],
      ['stale-text', 'removed']
    ]);
    const frozen = await freeze(view.previewId);
    assert.equal((await freeze(view.previewId)).id, frozen.id);
    assert.deepEqual(await originalTaskList(workspace), prefix);
    assert.equal(models, 0);

    // A claimed but uncertain optional acquisition stays unknown and is never
    // eligible for this PDF/text-only profile, even with a forged preview field.
    const acquired = { projectDir: workspace.projectDir, acquisitionId: 'held-original' };
    await mkdir(join(workspace.projectDir, 'web-acquisitions', acquired.acquisitionId), {
      recursive: true
    });
    const held = await inspectWebAcquisition(acquired);
    assert.equal(held.status, 'unknown');
    assert.equal(
      (
        await host.post(root + '/preview', {
          projectId,
          items: picked,
          acquisitionId: acquired.acquisitionId
        })
      ).status,
      400
    );
    assert.deepEqual(await inspectWebAcquisition(acquired), held);
    assert.equal(models, 0);

    const other = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'material-second-owner'
    });
    const otherHost = await other.launch();
    const sameNamed = await register(other, otherHost, {
      pdf: 'source-pdf',
      csv: 'source-csv',
      stale: 'stale-text'
    });
    assert.notEqual(sameNamed.projectId, projectId);
    assert.equal(
      (await otherHost.post(root + '/preview', { projectId, items: picked })).status,
      404
    );
    assert.equal((await otherHost.get(root + '/selections/' + frozen.id)).status, 404);
    await otherHost.close();

    await writeFile(pdfFile, 'changed original input path');
    await writeFile(csvFile, 'changed original input path');
    await host.close();
    host = await workspace.launch(options);
    assert.deepEqual(
      await host.get(root + '/selections/' + frozen.id).then((r) => r.json()),
      frozen
    );
    assert.equal(models, 0);
    const { id: conversationId } = await host.post('/api/conversations', {}).then((r) => r.json());
    const conversation = '/api/conversations/' + conversationId;
    const send = (materialSelectionId, messageId, approveLive) =>
      host.post(conversation + '/messages', {
        materialSelectionId,
        messageId,
        approveLive,
        question: 'Compare results from both frozen materials.'
      });
    assert.equal((await send(stale.id, 'not-sent', true)).status, 409);
    assert.equal((await send(frozen.id, 'consent-absent', false)).status, 400);
    assert.equal((await host.get(conversation).then((r) => r.json())).messages.length, 0);
    assert.equal(models, 0);
    const frozenRecord = JSON.parse(
      await readFile(
        join(workspace.projectDir, 'research-material-selections', frozen.id + '.json'),
        'utf8'
      )
    );
    const manifest = join(
      workspace.projectDir,
      'sources',
      'manifests',
      frozenRecord.sourceManifestSha256 + '.json'
    );
    await rename(manifest, manifest + '.fixture-held');
    try {
      assert.equal(
        (await host.get(root + '/selections/' + frozen.id).then((r) => r.json())).canSubmit,
        false
      );
      assert.equal((await send(frozen.id, 'missing-bundle', true)).status, 409);
      assert.equal(models, 0);
    } finally {
      await rename(manifest + '.fixture-held', manifest);
    }
    assert.deepEqual(await originalTaskList(workspace), prefix);
    const accepted = await send(frozen.id, 'selected-evidence', true);
    assert.equal(accepted.status, 202, await accepted.clone().text());
    const { runId } = await accepted.json();
    let turn;
    for (let attempt = 0; attempt < 240; attempt++) {
      [turn] = (await host.get(conversation).then((r) => r.json())).messages;
      if (turn && !turn.working && ['completed', 'failed'].includes(turn.status)) break;
      await delay(40);
    }
    assert.equal(turn?.status, 'completed', JSON.stringify(turn));
    assert.equal(turn.frozenMaterials, true);
    assert.equal(models, 4);
    const task = await inspectResearchTask({ projectDir: workspace.projectDir, runId });
    const source = await loadProjectSources({
      projectDir: workspace.projectDir,
      manifestSha256: task.definition.sourceManifestSha256
    });
    assert.deepEqual(Buffer.from(source.pdfSnapshot.originalBase64, 'base64'), originalPdf);
    assert.equal(source.manifest.files[1].originalSha256, digest(originalCsv));
    assert.equal(source.catalog.documents[0].pages[0], originalCsv.toString('utf8'));
    const reportPath = conversation + '/messages/selected-evidence/report.md';
    const original = await host.get(reportPath).then((r) => r.text());
    assert.match(original, /Frozen evidence/);

    await store.remove({ id: 'source-csv', expectedRevision: 1 });
    await host.close();
    host = await workspace.launch(options);
    const retired = await host.get(root + '/selections/' + frozen.id).then((r) => r.json());
    assert.equal(retired.canSubmit, false);
    assert.deepEqual(projection(retired.items), [
      ['source-csv', 'removed'],
      ['source-pdf', 'readable']
    ]);
    const replay = await send(frozen.id, 'selected-evidence', true);
    assert.equal(replay.status, 202);
    assert.equal((await replay.json()).runId, runId);
    assert.equal((await send(frozen.id, 'removed-now', true)).status, 409);
    assert.equal(await host.get(reportPath).then((r) => r.text()), original);
    assert.equal(models, 4);
    assert.deepEqual(await originalTaskList(workspace), [runId + '.json']);
  }
);

test('default Workspace does not expose the preflight or accept an arbitrary source manifest', async (t) => {
  const workspace = await dailyHttpWorkspace(t, {
    liveConfig: undefined,
    env,
    prefix: 'disabled-materials'
  });
  const host = await workspace.launch();
  const loaded = await host.get('/api/workspace').then((r) => r.json());
  assert.ok(!loaded.capabilities.includes('research-material-preflight'));
  assert.equal((await host.get(root)).status, 404);
  assert.equal(
    (await host.post(root + '/preview', { projectId: loaded.projectId, items: [] })).status,
    404
  );
  const { id } = await host.post('/api/conversations', {}).then((r) => r.json());
  assert.equal(
    (
      await host.post('/api/conversations/' + id + '/messages', {
        materialSelectionId: 'a'.repeat(64),
        messageId: 'not-preflight',
        question: 'Do not submit.'
      })
    ).status,
    400
  );
});
