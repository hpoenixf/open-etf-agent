import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { resolve, join } from 'node:path';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { ensureSafeDirectory, publishImmutable } from '../src/storage/files.mts';
const link = fs.link,
  mkdir = fs.mkdir;
const wrap = (error, mode) =>
  mode === 'raw'
    ? error
    : mode === 'cause'
      ? new Error('Synthetic wrapper', { cause: error })
      : new Error(error.message);
async function setup() {
  await fs.mkdir('test-output', { recursive: true });
  const root = await fs.mkdtemp(resolve('test-output/errno-regression-'));
  const store = await openArtifactStore({ directory: root });
  const input = { format: 'markdown', content: '# Synthetic content\n' };
  const receipt = await store.put(input);
  return { root, store, input, receipt };
}
async function patchLink(wrapper, work) {
  fs.link = async (...args) => {
    try {
      return await link(...args);
    } catch (error) {
      assert.equal(error.code, 'EEXIST');
      throw wrapper(error);
    }
  };
  syncBuiltinESMExports();
  try {
    return await work();
  } finally {
    fs.link = link;
    syncBuiltinESMExports();
  }
}
for (const mode of ['raw', 'cause', 'message'])
  test(mode + ' wrapped actual link EEXIST retains exact immutable artifact', async () => {
    const { store, input, receipt } = await setup();
    await patchLink(
      (error) => wrap(error, mode),
      async () => assert.deepEqual(await store.put(input), receipt)
    );
  });
for (const mode of ['raw', 'cause', 'message'])
  test(mode + ' wrapped actual mkdir race verifies the directory', async () => {
    const { root } = await setup();
    const path = join(root, 'race');
    let injected = false;
    fs.mkdir = async (target, ...rest) => {
      if (target !== path) return mkdir(target, ...rest);
      if (!injected) {
        injected = true;
        await mkdir(target, ...rest);
      }
      try {
        return await mkdir(target, ...rest);
      } catch (error) {
        assert.equal(error.code, 'EEXIST');
        throw wrap(error, mode);
      }
    };
    syncBuiltinESMExports();
    try {
      assert.equal(await ensureSafeDirectory(path), path);
    } finally {
      fs.mkdir = mkdir;
      syncBuiltinESMExports();
    }
  });
test('unknown errno-like text and an explicit different code never become success', async () => {
  const { store, input } = await setup();
  for (const wrapper of [
    () => new Error("EEXIST: file already exists, link 'unrelated' -> 'other'"),
    () => Object.assign(new Error('synthetic I/O failure'), { code: 'EIO' }),
    (error) => Object.assign(new Error('permission denied', { cause: error }), { code: 'EACCES' }),
    () => {
      const error = new Error('unknown');
      error.cause = error;
      return error;
    }
  ])
    await patchLink(wrapper, async () => assert.rejects(store.put(input)));
});
test('actual same-path bytes mismatch remains collision after message reconstruction', async () => {
  const { root, store, input, receipt } = await setup();
  await fs.writeFile(join(root, receipt.contentPath), 'different bytes');
  await patchLink(
    (error) => wrap(error, 'message'),
    async () => assert.rejects(store.put(input), /collision/i)
  );
});
test('symlink target is not accepted even when linked bytes would match', async () => {
  const { root, store, input, receipt } = await setup();
  const path = join(root, receipt.contentPath);
  await fs.rename(path, path + '.owned-backup');
  await fs.symlink(path + '.owned-backup', path);
  await patchLink(
    (error) => wrap(error, 'cause'),
    async () => assert.rejects(store.put(input), /ELOOP|link|safe/i)
  );
});
test('abort after link conflict is not swallowed by existing bytes', async () => {
  const { store, input } = await setup();
  const controller = new AbortController();
  await patchLink(
    (error) => {
      controller.abort(new Error('synthetic cancellation'));
      return wrap(error, 'message');
    },
    async () => assert.rejects(store.put(input, { signal: controller.signal }), /cancellation/)
  );
});
test('mkdir race creating symlink still fails postcondition', async () => {
  const { root } = await setup();
  const path = join(root, 'race'),
    target = join(root, 'target');
  await mkdir(target);
  let injected = false;
  fs.mkdir = async (value, ...args) => {
    if (value !== path) return mkdir(value, ...args);
    if (!injected) {
      injected = true;
      await fs.symlink(target, path);
    }
    try {
      return await mkdir(value, ...args);
    } catch (error) {
      throw wrap(error, 'message');
    }
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(ensureSafeDirectory(path), /symlink|safe/i);
  } finally {
    fs.mkdir = mkdir;
    syncBuiltinESMExports();
  }
});

test('mismatched syscall and path metadata cannot surface as a trusted EEXIST', async () => {
  const { store, input } = await setup();
  for (const [key, value] of [
    ['path', 'unrelated-source'],
    ['dest', 'unrelated-target'],
    ['syscall', 'open']
  ])
    for (const mode of ['raw', 'cause'])
      await patchLink(
        (error) => {
          error[key] = value;
          return wrap(error, mode);
        },
        async () => assert.rejects(store.put(input))
      );
});

test('unknown null and undefined filesystem rejections preserve the original reason', async () => {
  for (const reason of [null, undefined]) {
    const { root } = await setup();
    fs.link = async () => {
      throw reason;
    };
    syncBuiltinESMExports();
    let rejected = false;
    try {
      await publishImmutable(root, 'unknown-result', Buffer.from('synthetic bytes'));
    } catch (error) {
      rejected = true;
      assert.equal(error, reason);
    } finally {
      fs.link = link;
      syncBuiltinESMExports();
    }
    assert.equal(rejected, true);
  }
});
