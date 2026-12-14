import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { openResearchMaterials } from '../../src/research-project/materials.mts';

const [projectDir, file] = process.argv.slice(2);
const store = await openResearchMaterials({ projectDir, projectId: 'synthetic' });
const lstat = fs.lstat;
fs.lstat = async (path, ...args) => {
  if (path === file) {
    fs.lstat = lstat;
    syncBuiltinESMExports();
    // The mutation has read its old head, and is still preparing this input.
    // Wait for the other process to reach the same point before either can seal.
    const release = once(process, 'message', { signal: AbortSignal.timeout(10000) });
    process.send('ready');
    assert.equal((await release)[0], 'release');
  }
  return lstat(path, ...args);
};
syncBuiltinESMExports();

let result = 'ok';
try {
  await store.import({ id: 's', file, expectedRevision: 1 });
} catch (error) {
  assert.equal(typeof error.code, 'string', String(error));
  result = error.code;
}
process.send(result);
process.disconnect();
