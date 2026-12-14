import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../src/storage/files.mts';
import { openSession } from '../src/session/owner.mts';

test(
  'macOS /var alias works for durable storage and a cold Session read',
  {
    skip: process.platform !== 'darwin'
  },
  async (t) => {
    const systemTemp = await realpath(tmpdir());
    assert.match(systemTemp, /^\/private\/var\/folders\//);
    const root = await mkdtemp(join(systemTemp, 'open-etf-path-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const alias = root.slice('/private'.length);
    const nested = join(alias, 'new', 'artifacts');
    assert.equal(await safeDirectory(alias), root);
    assert.equal(await ensureSafeDirectory(nested), join(root, 'new', 'artifacts'));
    await publishImmutable(nested, 'note.txt', 'public sample');
    assert.equal(
      await readFile(join(root, 'new', 'artifacts', 'note.txt'), 'utf8'),
      'public sample'
    );
    const directory = join(alias, 'session');
    const session = await openSession({ directory });
    session.close();
    const cold = await openSession({ directory, readOnly: true });
    cold.close();
  }
);

test('storage rejects user symlinks at the root and inside parent paths', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'open-etf-unsafe-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const actual = join(root, 'actual');
  await mkdir(join(actual, 'child'), { recursive: true });
  const link = join(root, 'arbitrary-link');
  await symlink(actual, link);
  const exposed =
    process.platform === 'darwin' && link.startsWith('/private/var/')
      ? link.slice('/private'.length)
      : link;
  await assert.rejects(safeDirectory(exposed), /Unsafe directory or symlink/);
  await assert.rejects(safeDirectory(join(exposed, 'child')), /Unsafe directory or symlink/);
  await assert.rejects(
    ensureSafeDirectory(join(exposed, 'not-created')),
    /Unsafe directory or symlink/
  );
  await assert.rejects(
    openSession({ directory: join(exposed, 'child'), readOnly: true }),
    /UNSAFE_SESSION_DIRECTORY/
  );
});
