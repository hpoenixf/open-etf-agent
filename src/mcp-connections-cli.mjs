import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMcpConnectionReplay } from './mcp-connections-demo.mjs';

const args = process.argv.slice(2);
if (args[0] !== 'replay' || ![1, 3].includes(args.length) || args.length === 3 && (args[1] !== '--directory' || !args[2])) {
  process.stderr.write('Usage: node src/mcp-connections-cli.mjs replay [--directory EMPTY_DIRECTORY]\n'); process.exitCode = 2;
} else {
  try {
    const directory = args[2] ?? await mkdtemp(join(tmpdir(), 'open-etf-mcp-replay-'));
    process.stdout.write(JSON.stringify(await runMcpConnectionReplay(directory), null, 2) + '\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ status: 'failed', code: /^MCP_[A-Z_]+$/.test(error.code ?? '') ? error.code : 'MCP_REPLAY_FAILED' }) + '\n'); process.exitCode = 1;
  }
}
