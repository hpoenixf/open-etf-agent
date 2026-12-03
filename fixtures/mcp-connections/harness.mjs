import { StdioClientTransport, DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSource } from '../../src/source.mjs';

export async function connectionFixture(directory, id = 'source', mode = 'healthy') {
  await mkdir(directory, { recursive: true });
  const controlPath = join(directory, id + '-control.json'), effectsPath = join(directory, id + '-effects.jsonl');
  const server = fileURLToPath(new URL('./server.mjs', import.meta.url));
  await writeFile(controlPath, JSON.stringify({ mode }), { mode: 0o600 });
  const transports = [];
  const config = { id, serverName: 'connection-fixture',
    createTransport() {
      const env = Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.map(name => [name, '']));
      const transport = new StdioClientTransport({ command: process.execPath, args: [server, controlPath, effectsPath],
        cwd: dirname(server), env, stderr: 'pipe' });
      transport.stderr?.on('data', () => {}); transports.push(transport); return transport;
    },
    tools: [{ name: 'read_page', effect: 'read-only', sourceResult: true,
      validateResult(value, args) { validateSource(value); if (value.documentId !== args.documentId || value.page !== args.page) throw Error('source identity'); }
    }, { name: 'record_marker', effect: 'side-effect' }] };
  return { config, transports,
    async mode(next) { await writeFile(controlPath, JSON.stringify({ mode: next })); },
    async calls() { try { return (await readFile(effectsPath, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } }
  };
}
