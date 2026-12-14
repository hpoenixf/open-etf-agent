import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, symlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { sha256, validateSource } from '../src/artifacts/source.mts';
const fixtures = JSON.parse(
  await readFile(new URL('../fixtures/local-pdf.json', import.meta.url), 'utf8')
).documents;
const bytes = (id) => Buffer.from(fixtures[id].base64, 'base64');
const api = () => import('../src/pdf/input.mts');
async function setup(id = 'text') {
  const directory = await mkdtemp(join(tmpdir(), 'open-pdf-'));
  const path = join(directory, 'selected.pdf');
  await writeFile(path, bytes(id));
  return { directory, path, store: await openArtifactStore({ directory }) };
}
const reason = (code) => (error) => error?.code === code;
test('11.1 production PDF parser preserves physical pages through a blank page', async () => {
  const { parsePdfBytes } = await api();
  const result = await parsePdfBytes(bytes('text'));
  assert.equal(result.pages.length, 3);
  assert.match(result.pages[0], /Edition A: 120 exported rows\./);
  assert.equal(result.pages[1], '');
  assert.match(result.pages[2], /Physical page three/);
  assert.equal(result.parser, 'pdf2json@4.1.0');
});
test('11.1 wrong signature, encrypted input and byte overflow fail explicitly', async () => {
  const { parsePdfBytes } = await api();
  await assert.rejects(parsePdfBytes(Buffer.from('not a PDF')), reason('PDF_INVALID_FORMAT'));
  await assert.rejects(parsePdfBytes(bytes('encrypted')), reason('PDF_ENCRYPTED'));
  await assert.rejects(parsePdfBytes(Buffer.alloc(1048577)), reason('PDF_LIMIT_BYTES'));
});
test('11.1 corrupted PDF does not become an empty successful source', async () => {
  const { parsePdfBytes } = await api();
  await assert.rejects(
    parsePdfBytes(Buffer.from('%PDF-1.7\ninvalid content\n%%EOF')),
    reason('PDF_PARSE_FAILED')
  );
});
test('11.1 physical-page and text limits reject rather than truncate success', async () => {
  const { parsePdfBytes } = await api();
  await assert.rejects(parsePdfBytes(bytes('too-many-pages')), reason('PDF_LIMIT_PAGES'));
  await assert.rejects(parsePdfBytes(bytes('too-much-text')), reason('PDF_LIMIT_TEXT'));
});
test('11.1 already cancelled parsing never starts a process', async () => {
  const { parsePdfBytes } = await api();
  let started = false;
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    parsePdfBytes(bytes('text'), {
      signal: c.signal,
      onSpawn() {
        started = true;
      }
    }),
    reason('PDF_CANCELLED')
  );
  assert.equal(started, false);
});
test('11.1 actual parser child termination is confirmed on in-flight cancel', async () => {
  const { parsePdfBytes } = await api();
  let pid;
  const c = new AbortController();
  await assert.rejects(
    parsePdfBytes(bytes('text'), {
      signal: c.signal,
      workerUrl: new URL('./fixtures/pdf-hang-worker.mjs', import.meta.url),
      onSpawn(value) {
        pid = value;
      },
      onReady() {
        c.abort();
      }
    }),
    reason('PDF_CANCELLED')
  );
  assert.ok(pid);
  assert.throws(
    () => process.kill(pid, 0),
    (error) => error.code === 'ESRCH'
  );
});
test('11.1 parsing deadline terminates the actual child before returning', async () => {
  const { parsePdfBytes } = await api();
  let pid;
  await assert.rejects(
    parsePdfBytes(bytes('text'), {
      timeoutMs: 100,
      workerUrl: new URL('./fixtures/pdf-hang-worker.mjs', import.meta.url),
      onSpawn(value) {
        pid = value;
      }
    }),
    reason('PDF_TIMEOUT')
  );
  assert.ok(pid);
  assert.throws(
    () => process.kill(pid, 0),
    (error) => error.code === 'ESRCH'
  );
});
test('11.1 exit without parser result is not success', async () => {
  const { parsePdfBytes } = await api();
  await assert.rejects(
    parsePdfBytes(bytes('text'), {
      workerUrl: new URL('./fixtures/pdf-empty-worker.mjs', import.meta.url)
    }),
    reason('PDF_PARSE_FAILED')
  );
});
test('11.1 acquired file snapshot and original binary survive later path replacement', async () => {
  const { openPdfInput } = await api();
  const s = await setup();
  const owner = openPdfInput({ input: { path: s.path }, store: s.store });
  try {
    const first = await owner.readPage(1);
    await writeFile(s.path, bytes('blank'));
    const third = await owner.readPage(3);
    assert.equal(first.pdf.originalSha256, sha256(bytes('text')));
    assert.equal(first.pdf.originalArtifactId, third.pdf.originalArtifactId);
    assert.equal(third.page, 3);
    assert.match(third.text, /Physical page three/);
    assert.equal(third.pdf.synthetic, false);
    assert.deepEqual((await s.store.read(first.pdf.originalArtifactId)).bytes, bytes('text'));
    assert.ok(!JSON.stringify(third).includes(s.path));
  } finally {
    await owner.close();
  }
});
test('11.1 local input refuses symlinks and non-files', async () => {
  const { openPdfInput } = await api();
  const s = await setup();
  const link = join(s.directory, 'link.pdf');
  await symlink(s.path, link);
  const dir = join(s.directory, 'directory.pdf');
  await mkdir(dir);
  for (const path of [link, dir]) {
    const owner = openPdfInput({ input: { path }, store: s.store });
    try {
      await assert.rejects(owner.readPage(1), reason('PDF_UNSAFE_FILE'));
    } finally {
      await owner.close();
    }
  }
});
test(
  '11.1 actual FIFO without a writer is rejected before parsing and close does not hang',
  { skip: process.platform === 'win32' },
  async () => {
    const s = await setup(),
      path = join(s.directory, 'pipe.pdf');
    execFileSync('mkfifo', [path]);
    const script = `import assert from 'node:assert/strict';import{openPdfInput}from${JSON.stringify(new URL('../src/pdf/input.mts', import.meta.url).href)};const owner=openPdfInput({input:{path:${JSON.stringify(path)}},store:{put(){throw new Error('must not store a FIFO');}}});try{await assert.rejects(owner.readPage(1),e=>e.code==='PDF_UNSAFE_FILE');}finally{await owner.close();}process.stdout.write('FIFO rejected and closed');`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 5000
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'FIFO rejected and closed');
  }
);
test('11.1 blank or unselected physical pages are not invented or renumbered', async () => {
  const { openPdfInput } = await api();
  const s = await setup();
  const owner = openPdfInput({ input: { path: s.path }, store: s.store });
  try {
    await assert.rejects(owner.readPage(2), reason('PDF_NO_TEXT'));
    await assert.rejects(owner.readPage(4), reason('PDF_INVALID_PAGE'));
    const page = await owner.readPage(3);
    assert.equal(page.page, 3);
    assert.ok(!page.text.includes('Edition A'));
    assert.equal(page.pdf.pageCount, 3);
  } finally {
    await owner.close();
  }
});
test('11.1 fixture provenance is explicit and PDF source identity rejects tampering', async () => {
  const { openPdfInput } = await api();
  const s = await setup();
  const owner = openPdfInput({ input: {}, store: s.store });
  try {
    const page = await owner.readPage(1);
    assert.equal(page.pdf.synthetic, true);
    assert.deepEqual(validateSource(page), page);
    assert.throws(() =>
      validateSource({ ...page, pdf: { ...page.pdf, originalSha256: 'a'.repeat(64) } })
    );
    assert.throws(() => validateSource({ ...page, pdf: { ...page.pdf, pageCount: 0 } }));
  } finally {
    await owner.close();
  }
});
test('11.1 binary PDF artifacts read exact bytes while old text artifacts stay readable', async () => {
  const s = await setup();
  const original = await s.store.put({ format: 'pdf', content: bytes('text') });
  assert.equal(original.mediaType, 'application/pdf');
  assert.deepEqual((await s.store.read(original.artifactId)).bytes, bytes('text'));
  const old = await s.store.put({ format: 'markdown', content: 'old ordinary report' });
  assert.equal((await s.store.read(old.artifactId)).bytes.toString(), 'old ordinary report');
  await assert.rejects(s.store.put({ format: 'pdf', content: Buffer.from('not PDF') }));
  await writeFile(join(s.directory, original.contentPath), bytes('blank'));
  await assert.rejects(s.store.read(original.artifactId));
});

test('11.1 pooled Buffer slices cannot redirect parser input to backing bytes', async () => {
  const { parsePdfBytes } = await api();
  const original = bytes('text'),
    backing = Buffer.concat([
      Buffer.from('NOT THE PDF PREFIX'),
      original,
      Buffer.from('NOT THE PDF SUFFIX')
    ]);
  const slice = backing.subarray(18, 18 + original.length);
  assert.deepEqual(slice, original);
  const parsed = await parsePdfBytes(slice);
  assert.equal(parsed.pages.length, 3);
  assert.match(parsed.pages[2], /Physical page three/);
});
