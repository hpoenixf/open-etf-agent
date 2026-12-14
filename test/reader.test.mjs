import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { request } from 'node:http';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { startReader } from '../src/reader/server.mts';
import { readFixturePage, sha256 } from '../src/artifacts/source.mts';
async function setup() {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/reader-'));
  return { directory, store: await openArtifactStore({ directory }) };
}
test('6.2 actual loopback GET and HEAD return immutable exact bytes and close', async () => {
  const { directory, store } = await setup();
  const a = await store.put({ format: 'markdown', content: '# Synthetic report' });
  const reader = await startReader({ directory });
  try {
    const response = await fetch(reader.origin + '/artifacts/' + a.artifactId);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString(), '# Synthetic report');
    assert.equal(sha256(bytes), a.sha256);
    assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
    const head = await fetch(reader.origin + '/artifacts/' + a.artifactId, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.equal(head.headers.get('content-length'), String(bytes.length));
  } finally {
    await reader.close();
  }
});
test('6.2 unknown route, foreign Host, Origin and write methods are rejected', async () => {
  const { directory } = await setup();
  const reader = await startReader({ directory });
  try {
    assert.equal((await fetch(reader.origin + '/arbitrary/secret')).status, 404);
    assert.equal((await fetch(reader.origin + '/', { method: 'POST' })).status, 405);
    assert.equal(
      (await fetch(reader.origin + '/', { headers: { Origin: 'https://untrusted.example' } }))
        .status,
      403
    );
    const status = await new Promise((ok, fail) => {
      const req = request(reader.origin + '/', { headers: { Host: 'untrusted.example' } }, (r) => {
        r.resume();
        r.on('end', () => ok(r.statusCode));
      });
      req.on('error', fail);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await reader.close();
  }
});
test('6.2 HTML and SVG are attachment-only with restrictive browser headers', async () => {
  const { directory, store } = await setup();
  const a = await store.put({
    format: 'html',
    content: '<!doctype html><html><script>synthetic()</script></html>'
  });
  const b = await store.put({
    format: 'svg',
    content: '<svg xmlns="http://www.w3.org/2000/svg"><text>synthetic</text></svg>'
  });
  const reader = await startReader({ directory });
  try {
    for (const id of [a.artifactId, b.artifactId]) {
      const r = await fetch(reader.origin + '/artifacts/' + id);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-disposition'), /^attachment;/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
      await r.arrayBuffer();
    }
  } finally {
    await reader.close();
  }
});
test('6.2 source retrieval is revision-bound and matches actual acquired original bytes', async () => {
  const { directory, store } = await setup();
  const source = await readFixturePage({ documentId: 'atlas-a', page: 1 });
  const a = await store.put({ format: 'markdown', content: 'report' });
  const rev = await store.revise({ reportId: a.artifactId, attachmentIds: [], sources: [source] });
  const reader = await startReader({ directory });
  try {
    const r = await fetch(reader.origin + '/sources/' + rev.revisionId + '/0');
    assert.equal(r.status, 200);
    assert.equal(await r.text(), source.text);
    assert.equal((await fetch(reader.origin + '/sources/' + rev.revisionId + '/99')).status, 404);
  } finally {
    await reader.close();
  }
});
