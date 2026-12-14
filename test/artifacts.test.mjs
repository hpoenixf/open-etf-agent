import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openArtifactStore, encodeCsv } from '../src/artifacts/store.mts';
import { readFixturePage } from '../src/artifacts/source.mts';
async function dir() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/artifacts-'));
}
test('6.1 immutable artifacts and revisions survive reopen without latest overwriting old content', async () => {
  const directory = await dir();
  const s = await openArtifactStore({ directory });
  const a = await s.put({ format: 'markdown', content: '# Original' });
  const b = await s.put({ format: 'markdown', content: '# Revised' });
  assert.notEqual(a.artifactId, b.artifactId);
  const source = await readFixturePage({ documentId: 'atlas-a', page: 1 });
  const r1 = await s.revise({ reportId: a.artifactId, attachmentIds: [], sources: [source] });
  const r2 = await s.revise({ reportId: b.artifactId, attachmentIds: [], sources: [source] });
  assert.notEqual(r1.revisionId, r2.revisionId);
  const reopened = await openArtifactStore({ directory });
  assert.equal((await reopened.read(a.artifactId)).bytes.toString(), '# Original');
  assert.equal((await reopened.readRevision(r1.revisionId)).reportId, a.artifactId);
});
test('6.1 fixed format contracts reject mismatched active content', async () => {
  const s = await openArtifactStore({ directory: await dir() });
  await assert.rejects(s.put({ format: 'html', content: 'plain text' }));
  await assert.rejects(s.put({ format: 'svg', content: '<html>not SVG</html>' }));
  await assert.rejects(s.put({ format: 'exe', content: 'x' }));
});
test('6.1 CSV quotes commas, quotes, newlines and neutralizes formula-leading cells deterministically', () => {
  assert.equal(
    encodeCsv([
      ['name', 'value'],
      ['a,b', 'a"b'],
      ['line\nbreak', '=1+1']
    ]),
    'name,value\r\n"a,b","a""b"\r\n"line\nbreak",\'=1+1\r\n'
  );
});
test('6.1 malformed IDs and paths never become filesystem reads', async () => {
  const s = await openArtifactStore({ directory: await dir() });
  for (const id of ['../secret', 'file:///etc/passwd', 'artifact:sha256:bad'])
    await assert.rejects(s.read(id));
});
test('6.1 corrupt or symlinked artifact bytes cannot be acknowledged', async () => {
  const directory = await dir();
  const s = await openArtifactStore({ directory });
  const a = await s.put({ format: 'markdown', content: 'original' });
  assert.ok(a.contentPath);
  await writeFile(join(directory, a.contentPath), 'changed');
  await assert.rejects(s.read(a.artifactId));
  const other = await dir();
  await symlink(directory, join(other, 'linked'));
  await assert.rejects(openArtifactStore({ directory: join(other, 'linked') }));
});
test('6.1 revision requires registered report and validated original source snapshots', async () => {
  const s = await openArtifactStore({ directory: await dir() });
  await assert.rejects(
    s.revise({ reportId: 'artifact:sha256:' + '0'.repeat(64), attachmentIds: [], sources: [] })
  );
  const a = await s.put({ format: 'markdown', content: 'text' });
  await assert.rejects(
    s.revise({
      reportId: a.artifactId,
      attachmentIds: [],
      sources: [{ sourceId: 'invented', text: 'fake' }]
    })
  );
});
test('6.1 CSV aggregate byte budget stops traversal before late cells, not after building all rows', () => {
  const row = Array(32).fill('x'.repeat(64000));
  Object.defineProperty(row, 17, {
    get() {
      throw new Error('late cell should not be visited after budget');
    }
  });
  assert.throws(() => encodeCsv([row]), /CSV too large/);
});
test('6.1 a derived marker cannot be stripped to promote a source-shaped value into original evidence', async () => {
  const s = await openArtifactStore({ directory: await dir() });
  const a = await s.put({ format: 'markdown', content: 'report' });
  const original = await readFixturePage({ documentId: 'atlas-a', page: 1 });
  await assert.rejects(
    s.revise({
      reportId: a.artifactId,
      attachmentIds: [],
      sources: [{ ...original, derived: true }]
    }),
    /derived|original/i
  );
});
