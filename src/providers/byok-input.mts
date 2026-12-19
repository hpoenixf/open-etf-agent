/** A single, bounded bearer credential supplied by a trusted local process. */
export type KeyInput = AsyncIterable<Uint8Array> & { readonly isTTY?: boolean };

const LIMIT = 4096;
class KeyInputError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function failure(code: string): never {
  throw new KeyInputError(code);
}

export async function readProviderKey(input: KeyInput): Promise<string> {
  if (input.isTTY) failure('CLI_API_KEY_STDIN_PIPE_REQUIRED');
  const bytes = Buffer.alloc(LIMIT + 2);
  let count = 0;
  try {
    try {
      for await (const chunk of input) {
        if (!(chunk instanceof Uint8Array)) failure('CLI_API_KEY_STDIN_INVALID');
        if (chunk.byteLength > bytes.length - count) failure('CLI_API_KEY_STDIN_TOO_LONG');
        bytes.set(chunk, count);
        count += chunk.byteLength;
      }
    } catch (error) {
      if (error instanceof KeyInputError) throw error;
      failure('CLI_API_KEY_STDIN_UNAVAILABLE');
    }
    if (bytes[count - 1] === 10) {
      count--;
      if (bytes[count - 1] === 13) count--;
    }
    if (!count) failure('CLI_API_KEY_STDIN_REQUIRED');
    if (count > LIMIT) failure('CLI_API_KEY_STDIN_TOO_LONG');
    for (let i = 0; i < count; i++) {
      if (bytes[i] < 33 || bytes[i] > 126) failure('CLI_API_KEY_STDIN_INVALID');
    }
    return bytes.toString('ascii', 0, count);
  } finally {
    bytes.fill(0);
  }
}
