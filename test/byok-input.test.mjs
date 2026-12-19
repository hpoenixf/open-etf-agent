import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { readProviderKey } from '../src/providers/byok-input.mts';
import { parseResearchArguments } from '../src/research-project/cli.mts';

const bytes = (...chunks) => Readable.from(chunks.map((part) => Buffer.from(part)));
test('explicit BYOK accepts one bounded ASCII key and at most one terminal line ending', async () => {
  assert.equal(await readProviderKey(bytes('fake-', 'credential', '\r', '\n')), 'fake-credential');
  assert.equal(await readProviderKey(bytes('fake-credential')), 'fake-credential');
  assert.equal((await readProviderKey(bytes('a'.repeat(4096) + '\r\n'))).length, 4096);
  for (const sample of [
    'fake-credential\n\n',
    'fake\ncredential',
    ' fake',
    'fake ',
    'fake\0credential',
    '测试',
    'fake\r'
  ])
    await assert.rejects(readProviderKey(bytes(sample)), { code: 'CLI_API_KEY_STDIN_INVALID' });
  await assert.rejects(readProviderKey(bytes('')), { code: 'CLI_API_KEY_STDIN_REQUIRED' });
  await assert.rejects(readProviderKey(bytes('a'.repeat(4097))), {
    code: 'CLI_API_KEY_STDIN_TOO_LONG'
  });
});

test('TTY and broken pipe are refused without emitting source errors', async () => {
  const tty = bytes('unused');
  tty.isTTY = true;
  await assert.rejects(readProviderKey(tty), { code: 'CLI_API_KEY_STDIN_PIPE_REQUIRED' });
  const fail = async function* () {
    yield Buffer.from('some-value');
    throw Object.assign(new Error('do-not-repeat-source-content'), { code: 'UNSAFE_SOURCE_CODE' });
  };
  await assert.rejects(readProviderKey(fail()), { code: 'CLI_API_KEY_STDIN_UNAVAILABLE' });
});

test('only explicit live work and ask accept stdin; duplicates or key file are rejected', () => {
  const args = ['run', 'work', '--project', 'local', '--run', 'sample'];
  assert.equal(parseResearchArguments([...args, '--key-stdin']).options['key-stdin'], true);
  assert.throws(() => parseResearchArguments([...args, '--key-stdin', '--key-stdin']), {
    code: 'CLI_REPEATED_OPTION'
  });
  assert.throws(() => parseResearchArguments([...args, '--key-stdin', '--key-file', 'local']), {
    code: 'CLI_UNKNOWN_OPTION'
  });
  assert.throws(() => parseResearchArguments(['run', 'report', ...args.slice(2), '--key-stdin']), {
    code: 'CLI_UNKNOWN_OPTION'
  });
});
