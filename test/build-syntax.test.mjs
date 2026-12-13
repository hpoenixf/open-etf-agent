import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { openSyntaxChecker } from '../scripts/build-syntax.mjs';

// Keep the previous per-file Node invocation as an independent oracle.
function nodeAccepts(source, text) {
  const typed = source.endsWith('.mts');
  let input;
  if (typed) {
    try {
      input = stripTypeScriptTypes(text);
    } catch (error) {
      if (
        ['ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX', 'ERR_INVALID_TYPESCRIPT_SYNTAX'].includes(error.code)
      )
        return false;
      throw error;
    }
  }
  const args = typed ? ['--input-type=module', '--check'] : ['--check', source];
  const result = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result.status === 0;
}

test('build parser matches Node per module without linking or executing it', async () => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp('test-output/build-parse-');
  const syntax = openSyntaxChecker();
  try {
    const first = syntax.check('first.mjs', 'export {};');
    await assert.rejects(syntax.check('other.mjs', 'return 1;'), /Concurrent syntax check/);
    await first;
    for (const [name, text, expected] of [
      ['entry.mjs', '#!/usr/bin/env node\nexport const shared = import.meta.url;', true],
      ['unlinked.mjs', 'import "./missing.mjs"; await 0; throw Error("never run");', true],
      ['types-in-js.mjs', 'const value: number = 1;', false],
      ['bad-export.mjs', 'export const a = 1; export { a };', false],
      ['script-only.mjs', 'return 1;', false],
      ['types.mts', 'import type { T } from "./missing.mts"; export const shared: T = 1;', true],
      ['strip-only.mts', 'enum E { A }', false],
      ['bad-types.mts', 'const n: = 1;', false],
      ['early-error.mts', 'const n: number = 1; export { missing };', false],
      ['last.mts', 'const shared: string = "ok"; throw Error("never run");', true]
    ]) {
      const source = join(root, name);
      await writeFile(source, text);
      assert.equal(nodeAccepts(source, text), expected, name);
      if (expected) await syntax.check(source, text);
      else
        await assert.rejects(syntax.check(source, text), {
          message: 'Syntax check failed: ' + source
        });
    }
  } finally {
    await syntax.close();
  }
});
