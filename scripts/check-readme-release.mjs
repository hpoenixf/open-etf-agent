import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const stable = /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/;
const row = /^- \*\*\[(v[0-9.]+)\]\(https:\/\/github\.com\/hpoenixf\/fundlix\/releases\/tag\/(v[0-9.]+)\)/;
const files = [
  ['README.md', '**Three recent GitHub releases**'],
  ['README.zh-CN.md', '**最近三个 GitHub 正式发布**']
];

function isNewer(left, right) {
  const a = left.slice(1).split('.').map((part) => BigInt(part));
  const b = right.slice(1).split('.').map((part) => BigInt(part));
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

export function checkReadmeRelease(request, read) {
  assert.ok(request?.publish === true && typeof request.version === 'string' &&
    stable.test(request.version), 'Expected an approved stable release request');
  const expected = 'v' + request.version;
  const lists = files.map(([path, heading]) => {
    const lines = read(path).replaceAll('\r\n', '\n').split('\n');
    const start = lines.indexOf(heading);
    assert.ok(start >= 0 && start === lines.lastIndexOf(heading), path + ': expected one release heading');
    const block = lines.slice(start + 1).join('\n').trimStart().split(/\n[ \t]*\n/, 1)[0];
    const tags = block.split('\n').map((line) => {
      const match = row.exec(line);
      assert.ok(match && match[1] === match[2] && stable.test(match[1].slice(1)),
        path + ': invalid official release link');
      return match[1];
    });
    assert.ok(tags.length === 3 && new Set(tags).size === 3, path + ': expected three distinct releases');
    assert.equal(tags[0], expected, path + ': list the requested release first');
    assert.ok(tags.slice(1).every((tag, index) => isNewer(tags[index], tag)),
      path + ': expected strictly descending release versions');
    return tags;
  });
  assert.deepEqual(lists[0], lists[1], 'English and Chinese release lists must match');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // This is a repository consistency check, not confirmation that GitHub published.
  const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  checkReadmeRelease(JSON.parse(read('.github/release.json')), read);
  console.log('Bilingual README release lists match the checked-in release request.');
}
