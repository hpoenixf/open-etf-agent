import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReadmeRelease } from '../scripts/check-readme-release.mjs';

const request = { version: '1.2.7', publish: true };
const recent = ['v1.2.7', 'v1.2.6', 'v1.2.5'];
const english = '**Three recent GitHub releases**';
const chinese = '**最近三个 GitHub 正式发布**';

function readme(heading, tags) {
  const rows = tags.map(
    (tag) => `- **[${tag}](https://github.com/hpoenixf/fundlix/releases/tag/${tag}) · Note**`
  );
  return [heading, '', ...rows, '', 'Older archive'].join('\n');
}

test('reads the approved release, not an in-progress package version', () => {
  checkReadmeRelease(request, (path) => readme(path === 'README.md' ? english : chinese, recent));
});

test('rejects a stale or mismatched latest release', () => {
  assert.throws(
    () => checkReadmeRelease(request, () => readme(english, ['v1.2.6', 'v1.2.5', 'v1.2.4'])),
    /requested release first/
  );
  const badLink = readme(english, recent).replace('/tag/v1.2.7', '/tag/v1.2.8');
  assert.throws(() => checkReadmeRelease(request, () => badLink), /invalid official release link/);
});

test('requires the canonical Fundlix release repository', () => {
  for (const slug of ['open-etf-agent', 'unrelated-fundlix']) {
    const oldLink = readme(english, recent).replaceAll(
      '/hpoenixf/fundlix/',
      '/hpoenixf/' + slug + '/'
    );
    assert.throws(
      () => checkReadmeRelease(request, () => oldLink),
      /invalid official release link/
    );
  }
});

test('rejects divergent bilingual history and duplicate releases', () => {
  const lastVersionDiffers = ['v1.2.7', 'v1.2.6', 'v1.2.4'];
  const read = (path) =>
    path === 'README.md' ? readme(english, recent) : readme(chinese, lastVersionDiffers);
  assert.throws(() => checkReadmeRelease(request, read), /lists must match/);
  assert.throws(
    () => checkReadmeRelease(request, () => readme(english, ['v1.2.7', 'v1.2.6', 'v1.2.6'])),
    /three distinct releases/
  );
});

test('rejects matching bilingual histories with older releases out of order', () => {
  const reversed = ['v1.2.7', 'v1.2.5', 'v1.2.6'];
  assert.throws(
    () =>
      checkReadmeRelease(request, (path) =>
        readme(path === 'README.md' ? english : chinese, reversed)
      ),
    /strictly descending/
  );
});

test('rejects a newer release below the requested release', () => {
  const misplaced = ['v1.2.7', 'v1.2.8', 'v1.2.6'];
  assert.throws(
    () =>
      checkReadmeRelease(request, (path) =>
        readme(path === 'README.md' ? english : chinese, misplaced)
      ),
    /strictly descending/
  );
});

test('accepts numerically descending multi-digit versions', () => {
  for (const tags of [
    ['v1.2.10', 'v1.2.9', 'v1.2.8'],
    ['v2.0.0', 'v1.10.0', 'v1.9.99'],
    ['v1.2.9007199254740993', 'v1.2.9007199254740992', 'v1.2.9007199254740991']
  ]) {
    checkReadmeRelease({ version: tags[0].slice(1), publish: true }, (path) =>
      readme(path === 'README.md' ? english : chinese, tags)
    );
  }
});
