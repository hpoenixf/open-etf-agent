import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as brand from '../src/gui/brand-mark.mjs';
import * as brandType from '../src/gui/brand-mark.mts';
import * as image from '../src/gui/answer-image.mjs';
import * as imageType from '../src/gui/answer-image.mts';
import {
  assertBrowserAssetCurrent,
  browserTypeSources,
  renderBrowserAsset,
  verifyBrowserAssets
} from '../scripts/browser-assets.mjs';

function guiFile(name) {
  return new URL('../src/gui/' + name, import.meta.url);
}

test('the fixed browser list matches both typed sources; generated asset drift fails closed', async () => {
  await verifyBrowserAssets();
  assert.deepEqual([...browserTypeSources].map((path) => path.split(/[\\/]/).at(-1)).sort(), [
    'answer-image.mts',
    'brand-mark.mts'
  ]);
  for (const name of ['answer-image', 'brand-mark']) {
    const source = await readFile(guiFile(name + '.mts'), 'utf8');
    const asset = await readFile(guiFile(name + '.mjs'), 'utf8');
    assert.equal(asset, renderBrowserAsset(name, source));
    assert.throws(
      () => assertBrowserAssetCurrent(name, source, asset + '\n'),
      /Stale browser asset/
    );
  }
  assert.throws(() => renderBrowserAsset('gui', ''), /Unknown typed browser asset/);
});

test('generated module keeps the brand and answer-image JavaScript public exports', () => {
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
