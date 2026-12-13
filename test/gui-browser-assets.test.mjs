import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as brand from '../src/gui/brand-mark.mjs';
import * as brandType from '../src/gui/brand-mark.mts';
import * as image from '../src/gui/answer-image.mjs';
import * as imageType from '../src/gui/answer-image.mts';
import * as markdown from '../src/gui/markdown.mjs';
import * as markdownType from '../src/gui/markdown.mts';
import {
  assertBrowserAssetCurrent,
  browserTypeSources,
  renderBrowserAsset,
  verifyBrowserAssets
} from '../scripts/browser-assets.mjs';

function guiFile(name) {
  return new URL('../src/gui/' + name, import.meta.url);
}

test('the fixed browser list matches the typed sources; generated asset drift fails closed', async () => {
  await verifyBrowserAssets();
  assert.deepEqual([...browserTypeSources].map((path) => path.split(/[\\/]/).at(-1)).sort(), [
    'answer-image.mts',
    'brand-mark.mts',
    'financial-chart-view.mts',
    'guest.mts',
    'gui.mts',
    'home-recommendations.mts',
    'login.mts',
    'markdown.mts',
    'owner-memory.mts',
    'public-pdf-navigation.mts',
    'schedule-management-page.mts'
  ]);
  for (const name of [
    'answer-image',
    'brand-mark',
    'financial-chart-view',
    'guest',
    'home-recommendations',
    'gui',
    'login',
    'markdown',
    'owner-memory',
    'schedule-management-page',
    'public-pdf-navigation'
  ]) {
    const source = await readFile(
      guiFile(name === 'login' ? '../account-ui/login.mts' : name + '.mts'),
      'utf8'
    );
    const generated =
      name === 'guest'
        ? '../guest-ui/guest.mjs'
        : name === 'login'
          ? '../account-ui/login.mjs'
          : name + '.mjs';
    const asset = await readFile(guiFile(generated), 'utf8');
    assert.equal(asset, renderBrowserAsset(name, source));
    assert.throws(
      () => assertBrowserAssetCurrent(name, source, asset + '\n'),
      /Stale browser asset/
    );
  }
  assert.throws(() => renderBrowserAsset('unknown', ''), /Unknown typed browser asset/);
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
  assert.deepEqual(Object.keys(markdown), ['markdownCitationRefs', 'renderMarkdown']);
  assert.deepEqual(Object.keys(markdown), Object.keys(markdownType));
  assert.equal(markdownType.renderMarkdown.length, markdown.renderMarkdown.length);
  const paragraph = 'WEB:' + '1'.repeat(64) + ':10';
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
