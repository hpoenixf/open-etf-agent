import assert from 'node:assert/strict';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startLocalGui } from '../src/gui-host/server.mts';
import { browserAssetUrl, readBrowserAsset } from '../src/gui-host/browser-assets.mts';
import test from 'node:test';
import * as brand from '../dist/browser/brand-mark.mjs';
import * as brandType from '../src/gui/brand-mark.mts';
import * as image from '../dist/browser/answer-image.mjs';
import * as imageType from '../src/gui/answer-image.mts';
import * as markdown from '../dist/browser/markdown.mjs';
import * as markdownType from '../src/gui/markdown.mts';
import {
  assertBrowserAssetCurrent,
  browserOnlyTypeSources,
  browserOutput,
  renderBrowserAsset,
  verifyBrowserAssets
} from '../scripts/browser-assets.mjs';

function guiFile(name) {
  return new URL('../src/gui/' + name, import.meta.url);
}

test('only browser-only authors are excluded; compiled output matches every named source', async () => {
  await verifyBrowserAssets();
  assert.deepEqual([...browserOnlyTypeSources].map((path) => path.split(/[\\/]/).at(-1)).sort(), [
    'answer-feedback.mts',
    'answer-image.mts',
    'brand-mark.mts',
    'clarification.mts',
    'financial-chart-view.mts',
    'guest.mts',
    'gui.mts',
    'home-recommendations.mts',
    'login.mts',
    'owner-memory.mts',
    'owner-timeline.mts',
    'planning-panel.mts',
    'public-pdf-navigation.mts',
    'request-usage.mts',
    'saved-research.mts',
    'schedule-management-page.mts'
  ]);
  for (const name of [
    'answer-feedback',
    'answer-image',
    'brand-mark',
    'clarification',
    'financial-chart-view',
    'guest',
    'home-recommendations',
    'gui',
    'login',
    'markdown',
    'owner-memory',
    'owner-timeline',
    'request-usage',
    'saved-research',
    'schedule-management-page',
    'planning-panel',
    'portfolio-intent',
    'public-pdf-navigation'
  ]) {
    const source = await readFile(
      guiFile(name === 'login' ? '../account-ui/login.mts' : name + '.mts'),
      'utf8'
    );
    const obsolete =
      name === 'guest'
        ? '../guest-ui/guest.mjs'
        : name === 'login'
          ? '../account-ui/login.mjs'
          : name + '.mjs';
    await assert.rejects(access(guiFile(obsolete)), { code: 'ENOENT' });
    const output = new URL(name + '.mjs', browserOutput);
    assert.equal(browserAssetUrl(name + '.mjs').href, output.href);
    const asset = await readFile(output, 'utf8');
    assert.equal(asset, renderBrowserAsset(name, source));
    assert.throws(
      () => assertBrowserAssetCurrent(name, source, asset + '\n'),
      /Stale browser asset/
    );
  }
  assert.throws(() => renderBrowserAsset('unknown', ''), /Unknown typed browser asset/);
});

test('release verification rejects stale and missing browser build files', async (t) => {
  await mkdir('test-output', { recursive: true });
  const folder = await mkdtemp(resolve('test-output/browser-assets-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const output = pathToFileURL(folder + '/');
  await cp(browserOutput, output, { recursive: true });
  await verifyBrowserAssets(output);
  const unexpected = new URL('old-gui.mjs', output);
  await writeFile(unexpected, '// obsolete');
  await assert.rejects(verifyBrowserAssets(output), /Unexpected browser build file/);
  await rm(unexpected);
  const generated = new URL('gui.mjs', output);
  await writeFile(generated, 'stale');
  await assert.rejects(verifyBrowserAssets(output), /Stale browser asset gui/);
  await rm(generated);
  await assert.rejects(
    verifyBrowserAssets(output),
    /Missing browser asset.*gui\.mjs.*npm run build/
  );
  await assert.rejects(
    readBrowserAsset('not-built.mjs'),
    /Missing browser build asset.*npm run build/
  );
  assert.throws(() => browserAssetUrl('../gui.mjs'), /Invalid browser build asset/);
});

test('Workspace serves exact built GUI and financial chart bytes over their normal URLs', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/browser-workspace-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const workspace = await startLocalGui({ projectDir });
  t.after(() => workspace.close());
  for (const path of [
    '/saved-research',
    '/saved-research.mjs',
    '/api/saved-research',
    '/timeline',
    '/owner-timeline.css',
    '/owner-timeline.mjs',
    '/api/owner-timeline'
  ])
    assert.equal((await fetch(workspace.origin + path)).status, 404, path);
  for (const file of ['gui.mjs', 'financial-chart-view.mjs', 'vendor/marked-16.4.2.mjs']) {
    const response = await fetch(workspace.origin + '/' + file);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readBrowserAsset(file));
  }
});

test('generated modules keep the brand, image, and Markdown JavaScript public exports', () => {
  assert.deepEqual(Object.keys(brand), Object.keys(brandType));
  assert.deepEqual(brand.brandPaths, brandType.brandPaths);
  assert.equal(brand.brandViewBox, brandType.brandViewBox);
  assert.equal(brand.drawBrandMark.length, brandType.drawBrandMark.length);
  assert.deepEqual(Object.keys(image), Object.keys(imageType));
  assert.deepEqual(Object.keys(image), [
    'answerImageBlocks',
    'downloadAnswerImage',
    'wrapAnswerImageText'
  ]);
  for (const k of Object.keys(image)) assert.equal(image[k].length, imageType[k].length);
  const text = '甲👩‍💻乙\n\n丙';
  const graphemes = (v) => [...new Intl.Segmenter().segment(v)].length;
  assert.deepEqual(image.wrapAnswerImageText(text, 1, graphemes), ['甲', '👩‍💻', '乙', '', '丙']);
});

test('server and browser use the same pinned GFM citation identity projection', () => {
  assert.deepEqual(Object.keys(markdown), [
    'dailyBriefMarkdown',
    'markdownCitationRefs',
    'renderMarkdown'
  ]);
  assert.deepEqual(Object.keys(markdown), Object.keys(markdownType));
  assert.equal(markdownType.renderMarkdown.length, markdown.renderMarkdown.length);
  const paragraph = 'WEB:' + '1'.repeat(64) + ':10';
  const input = '没有提供上期简报。合成公告。[[' + paragraph + ']][[TOOL:internal]]';
  assert.equal(markdown.dailyBriefMarkdown(input), '合成公告。[[' + paragraph + ']]');
  assert.equal(markdown.dailyBriefMarkdown(input), markdownType.dailyBriefMarkdown(input));
  const cell = 'PDF:web-pdf-cell:sha256:' + 'a'.repeat(64);
  const code = 'PDF:web-pdf-page:sha256:' + '2'.repeat(64);
  const markdownInput =
    'claim [[' +
    paragraph +
    ']]\n\n| Marker |\n| --- |\n| [[' +
    cell +
    ']] |\n\n' +
    String.fromCharCode(96) +
    '[[' +
    code +
    ']]' +
    String.fromCharCode(96);
  assert.deepEqual([...markdown.markdownCitationRefs(markdownInput)], [paragraph, cell]);
  assert.deepEqual(
    markdown.markdownCitationRefs(markdownInput),
    markdownType.markdownCitationRefs(markdownInput)
  );
});
