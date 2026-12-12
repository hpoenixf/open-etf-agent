import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as generated from '../src/gui/brand-mark.mjs';
import * as typed from '../src/gui/brand-mark.mts';
import {
  assertBrowserBrandMarkCurrent,
  brandMarkTypeSource,
  verifyBrowserBrandMark
} from '../scripts/browser-brand-mark.mjs';

test('browser brand asset is reproducible from the pinned TypeScript source and rejects drift', async () => {
  await verifyBrowserBrandMark();
  const source = await readFile(brandMarkTypeSource, 'utf8');
  const asset = await readFile(new URL('../src/gui/brand-mark.mjs', import.meta.url), 'utf8');
  assert.throws(
    () => assertBrowserBrandMarkCurrent(source, asset + '\n'),
    /Stale browser brand asset/
  );
  assert.deepEqual(Object.keys(generated), Object.keys(typed));
  assert.deepEqual(generated.brandPaths, typed.brandPaths);
  assert.equal(generated.brandViewBox, typed.brandViewBox);
  assert.equal(generated.drawBrandMark.length, typed.drawBrandMark.length);
});
