import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { finalizeFromOriginals } from '../src/runtime/protected-final-originals.mts';

const digest = (value) => createHash('sha256').update(value).digest('hex');
function original(id, name = 'public_web_read') {
  const text = 'Synthetic **source** ' + id;
  const value = {
    url: 'https://example.org/' + id,
    page: 1,
    pages: 1,
    text,
    originalSha256: digest('original ' + id),
    ...(name === 'public_web_linked_pdf_page'
      ? {
          kind: 'web-pdf-original-page',
          sourceRef: 'web-pdf-page:sha256:' + digest(id),
          sha256: digest(text)
        }
      : { kind: 'public-web-page@2', manifestSha256: digest(id), textSha256: digest(text) })
  };
  return [
    { role: 'assistant', calls: [{ id, name, arguments: {} }] },
    {
      role: 'tool',
      callId: id,
      result: { callId: id, status: 'succeeded', dispatched: true, value }
    }
  ];
}

test('protected fallback uses paired originals only, escapes excerpts and deduplicates both URL and reference', () => {
  const web = original('web');
  const pdf = original('pdf', 'public_web_linked_pdf_page');
  const sameUrl = original('duplicate-url');
  sameUrl[1].result.value.url = web[1].result.value.url;
  const sameRef = original('duplicate-ref');
  sameRef[1].result.value.manifestSha256 = web[1].result.value.manifestSha256;
  const out = finalizeFromOriginals('给我原文', [...web, ...sameUrl, ...sameRef, ...pdf]);
  assert.equal(out.excerptCount, 2);
  assert.ok(out.text.startsWith('**部分交付：已读原文摘录**'));
  assert.ok(out.text.includes('Synthetic \\*\\*source\\*\\* web [[WEB:' + digest('web') + ':1]]'));
  assert.ok(out.text.includes('[[PDF:web-pdf-page:sha256:' + digest('pdf') + ']]'));
  assert.doesNotMatch(out.text, /duplicate-/);
});

test('a tampered, undispatched, mismatched, or out-of-order original cannot become a protected answer', () => {
  for (const change of [
    (r) => {
      r.effective = { name: 'public_web_search' };
    },
    (r) => {
      r.original = { name: 'public_web_search' };
    },
    (r) => {
      r.callId = 'elsewhere';
    },
    (r) => {
      r.dispatched = false;
    },
    (r) => {
      r.status = 'unknown';
    },
    (r) => {
      r.value.text = 'changed';
    },
    (r) => {
      r.value.url = 'http://example.org/1';
    },
    (r) => {
      r.value.page = 2;
    },
    (r) => {
      r.value = null;
    }
  ]) {
    const messages = original('x');
    change(messages[1].result);
    assert.equal(finalizeFromOriginals('q', messages), null);
  }
  const [left, a] = original('a'),
    [right, b] = original('b');
  assert.equal(
    finalizeFromOriginals('q', [
      { role: 'assistant', calls: [...left.calls, ...right.calls] },
      b,
      a
    ]),
    null
  );
  assert.equal(finalizeFromOriginals('q', original('x', 'public_web_search')), null);
  assert.equal(
    finalizeFromOriginals('q', Array.from({ length: 8 }, (_, i) => original('r' + i)).flat())
      .excerptCount,
    5
  );
});
