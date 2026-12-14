import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bindResearchEvidence } from '../src/research-project/evidence-selection.mts';
import { openResearchMaterials } from '../src/research-project/materials.mts';
import { loadProjectSources } from '../src/research-project/sources.mts';

const pdf = Buffer.from(
  JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url), 'utf8'))
    .documents.text.base64,
  'base64'
);
const selection = [
  { id: 'disclosure', revision: 1 },
  { id: 'notes', revision: 1 }
];
const portUrl = new URL('../src/research-project/evidence-selection.mts', import.meta.url).href;

async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/evidence-selection-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('external request'));
  const projects = await Promise.all(
    ['one', 'two'].map(async (projectId) => {
      const projectDir = join(root, projectId);
      await mkdir(projectDir);
      const pdfPath = join(projectDir, 'disclosure.pdf');
      const textPath = join(projectDir, 'notes.txt');
      await writeFile(pdfPath, pdf);
      await writeFile(textPath, 'Synthetic policy\nOriginal text remains after replacement.\n');
      const materials = await openResearchMaterials({ projectDir, projectId, create: true });
      await materials.import({ id: 'disclosure', file: pdfPath });
      await materials.import({ id: 'notes', file: textPath });
      return { projectDir, projectId, materials, textPath };
    })
  );
  const [primary, secondary] = projects;
  const mount = ({ projectDir, projectId }, ownerId = 'owner-a') => ({
    role: 'owner',
    workspaceId: 'workspace-' + projectId,
    ownerId,
    projectId,
    projectDir
  });
  const owners = new Map([
    ['primary', mount(primary)],
    ['secondary', mount(secondary)],
    ['different-owner-on-same-mount', mount(primary, 'owner-b')],
    ['guest', { ...mount(primary), role: 'guest' }]
  ]);
  const bound = bindResearchEvidence((session) => owners.get(session) ?? null);
  return { bound, primary, secondary, owners, fetch };
}
const confirm = (bound, session, options = selection) =>
  bound
    .preview(session, options)
    .then(({ previewSha256 }) => bound.freeze(session, { materials: options, previewSha256 }));
const manifestDir = (project) => join(project.projectDir, 'sources', 'manifests');

test('owner previews without writing, freezes exactly once, and cold reads the original mixed selection', async (t) => {
  const { bound, primary, owners, fetch } = await fixture(t);
  const originalManifests = await readdir(manifestDir(primary));
  const originalObjects = await readdir(join(primary.projectDir, 'sources', 'objects'));
  const originalDirs = await readdir(primary.projectDir);
  const before = await bound.preview('primary', selection.toReversed());
  assert.deepEqual(await readdir(manifestDir(primary)), originalManifests);
  assert.deepEqual(await readdir(primary.projectDir), originalDirs);
  assert.deepEqual(
    before.materials.map((m) => [m.selection.id, m.name, m.kind, m.status, m.pageCount]),
    [
      ['disclosure', 'disclosure.pdf', 'pdf', 'readable', 3],
      ['notes', 'notes.txt', 'text', 'readable', 1]
    ]
  );
  assert.equal(before.materials[0].sample.page, 1);
  assert.match(before.materials[1].sample.text, /Synthetic policy/);
  assert(!JSON.stringify(before).includes(primary.projectDir));
  await assert.rejects(bound.freeze('primary', { materials: selection }), {
    code: 'EVIDENCE_PREVIEW_REQUIRED'
  });
  const result = await bound.freeze('primary', {
    materials: selection,
    previewSha256: before.previewSha256
  });
  assert.deepEqual(await confirm(bound, 'primary', selection.toReversed()), result);
  assert.deepEqual(await readdir(join(primary.projectDir, 'sources', 'objects')), originalObjects);
  assert.deepEqual(await readdir(primary.projectDir), originalDirs);
  assert.equal((await readdir(manifestDir(primary))).length, originalManifests.length + 2);
  const originals = await loadProjectSources({
    projectDir: primary.projectDir,
    manifestSha256: result.sourceManifestSha256
  });
  assert.deepEqual(Buffer.from(originals.pdfSnapshot.originalBase64, 'base64'), pdf);
  assert.equal(originals.pdfSnapshot.pages[1], '');
  assert.match(originals.pdfSnapshot.pages[2], /Physical page three/);
  assert.match(originals.catalog.documents[0].pages[0], /Original text remains/);
  assert.deepEqual(
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {bindResearchEvidence} from ${JSON.stringify(portUrl)};
      globalThis.fetch = () => { throw new Error('unexpected outbound'); };
      const port = bindResearchEvidence(() => JSON.parse(process.argv[1]));
      console.log(JSON.stringify(await port.resolveFrozen(null, process.argv[2])));
    `,
          JSON.stringify(owners.get('primary')),
          result.frozenSha256
        ],
        { encoding: 'utf8', timeout: 5000 }
      )
    ),
    result
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('authentication and scope binding refuse guests, cross-owner or copied cross-project receipts and naked digests', async (t) => {
  const { bound, primary, secondary, fetch } = await fixture(t);
  const before = await bound.preview('primary', selection);
  const frozen = await confirm(bound, 'primary');
  await assert.rejects(bound.preview('guest', selection), { code: 'EVIDENCE_OWNER_REQUIRED' });
  await assert.rejects(bound.resolveFrozen('anonymous', frozen.frozenSha256), {
    code: 'EVIDENCE_OWNER_REQUIRED'
  });
  await assert.rejects(bound.resolveFrozen('primary', frozen.sourceManifestSha256), {
    code: 'EVIDENCE_FREEZE_NOT_FOUND'
  });
  await assert.rejects(
    bound.freeze('secondary', { materials: selection, previewSha256: before.previewSha256 }),
    { code: 'EVIDENCE_PREVIEW_STALE' }
  );
  await assert.rejects(bound.resolveFrozen('different-owner-on-same-mount', frozen.frozenSha256), {
    code: 'EVIDENCE_FREEZE_NOT_FOUND'
  });
  const copied = frozen.frozenSha256 + '.json';
  await cp(join(manifestDir(primary), copied), join(manifestDir(secondary), copied));
  await assert.rejects(bound.resolveFrozen('secondary', frozen.frozenSha256), {
    code: 'EVIDENCE_FREEZE_NOT_FOUND'
  });
  await assert.rejects(
    bound.preview('primary', [{ id: 'notes', revision: 1, path: primary.textPath }]),
    { code: 'EVIDENCE_INVALID_SELECTION' }
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('changed, removed, missing, or damaged materials cannot be frozen or resurrected by a prior receipt', async (t) => {
  const { bound, primary, fetch } = await fixture(t);
  const first = await bound.preview('primary', selection);
  const frozen = await confirm(bound, 'primary');
  await writeFile(primary.textPath, 'Updated observation.\n');
  await primary.materials.import({ id: 'notes', file: primary.textPath, expectedRevision: 1 });
  await primary.materials.remove({ id: 'disclosure', expectedRevision: 1 });
  const stalled = await bound.preview('primary', selection);
  assert.equal(stalled.previewSha256, null);
  assert.deepEqual(
    stalled.materials.map((x) => x.status),
    ['removed', 'changed']
  );
  assert.deepEqual((await bound.preview('primary', [{ id: 'absent', revision: 1 }])).materials, [
    {
      selection: { id: 'absent', revision: 1 },
      status: 'missing'
    }
  ]);
  await assert.rejects(
    bound.freeze('primary', { materials: selection, previewSha256: first.previewSha256 }),
    { code: 'EVIDENCE_PREVIEW_STALE' }
  );
  await assert.rejects(bound.resolveFrozen('primary', frozen.frozenSha256), {
    code: 'EVIDENCE_PREVIEW_STALE'
  });
  const originals = await loadProjectSources({
    projectDir: primary.projectDir,
    manifestSha256: frozen.sourceManifestSha256
  });
  assert.match(originals.catalog.documents[0].pages[0], /Original text remains/);
  assert.deepEqual(Buffer.from(originals.pdfSnapshot.originalBase64, 'base64'), pdf);
  const newest = (await primary.materials.read('notes')).versions.at(-1);
  const stored = await loadProjectSources({
    projectDir: primary.projectDir,
    manifestSha256: newest.manifestSha256
  });
  await writeFile(
    join(
      primary.projectDir,
      'sources',
      'objects',
      stored.manifest.files[0].originalSha256 + '.bin'
    ),
    'tamper'
  );
  assert.equal(
    (await bound.preview('primary', [{ id: 'notes', revision: 2 }])).materials[0].status,
    'unreadable'
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('fresh owner checks and exact content refuse revoked preview/freeze and corrupted receipts', async (t) => {
  const { bound, primary, owners } = await fixture(t);
  const normal = await bound.preview('primary', selection);
  let revalidate = 0;
  const volatile = bindResearchEvidence(() => (++revalidate === 1 ? owners.get('primary') : null));
  const before = await readdir(manifestDir(primary));
  await assert.rejects(
    volatile.freeze(null, { materials: selection, previewSha256: normal.previewSha256 }),
    { code: 'EVIDENCE_OWNER_REQUIRED' }
  );
  assert.deepEqual(await readdir(manifestDir(primary)), before);
  const frozen = await confirm(bound, 'primary');
  await writeFile(join(manifestDir(primary), frozen.frozenSha256 + '.json'), '{}');
  await assert.rejects(bound.resolveFrozen('primary', frozen.frozenSha256), {
    code: 'PROJECT_SOURCE_HASH_MISMATCH'
  });
  owners.delete('primary');
  await assert.rejects(bound.resolveFrozen('primary', frozen.frozenSha256), {
    code: 'EVIDENCE_OWNER_REQUIRED'
  });
});

test('a selected revision removed during same-owner authorization cannot enter the freeze CAS', async (t) => {
  const { bound, primary, owners, fetch } = await fixture(t);
  const preview = await bound.preview('primary', selection);
  const before = await readdir(manifestDir(primary));
  let access = 0;
  const interleaved = bindResearchEvidence(async () => {
    if (++access === 2) await primary.materials.remove({ id: 'disclosure', expectedRevision: 1 });
    return owners.get('primary');
  });
  await assert.rejects(
    interleaved.freeze(null, {
      materials: selection,
      previewSha256: preview.previewSha256
    }),
    { code: 'MATERIAL_CONFLICT' }
  );
  assert.deepEqual(await readdir(manifestDir(primary)), before);
  assert.equal((await bound.preview('primary', selection)).materials[0].status, 'removed');
  assert.equal(fetch.mock.callCount(), 0);
});
