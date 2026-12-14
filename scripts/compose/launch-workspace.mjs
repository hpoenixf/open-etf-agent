// Compose-only transport. Keep the normal Workspace CLI, loopback listener and
// Host/Origin checks unchanged. Browser Host/Origin bytes (including its port)
// pass through verbatim; the host publishes only 127.0.0.1:19876.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';

const loopback = '127.0.0.1';
const workspacePort = 19876;
const relayPort = 19877;
const databaseUrl = process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL;
if (process.env.OPEN_ETF_AGENT_RUNTIME_STORE !== 'postgres' || !databaseUrl)
  throw new Error('TRYOUT_POSTGRES_REQUIRED');

const peers = new Set();
const relay = createServer({ pauseOnConnect: true }, (client) => {
  const server = createConnection({ host: loopback, port: workspacePort });
  peers.add(client);
  const close = () => {
    peers.delete(client);
    client.destroy();
    server.destroy();
  };
  for (const socket of [client, server]) {
    socket.on('error', close);
    socket.setTimeout(30_000, close);
  }
  client.once('close', () => {
    peers.delete(client);
    server.destroy();
  });
  server.once('close', () => client.end());
  server.once('connect', () => client.pipe(server).pipe(client));
});
relay.maxConnections = 32;
relay.listen(relayPort, '0.0.0.0');
await once(relay, 'listening');
const child = spawn(
  process.execPath,
  [
    '--no-experimental-sqlite',
    'dist/src/gui-cli.mjs',
    '--project',
    'state/workspace',
    '--port',
    String(workspacePort),
    '--role',
    'web'
  ],
  {
    env: {
      PATH: process.env.PATH,
      LANG: 'C',
      OPEN_ETF_AGENT_RUNTIME_STORE: 'postgres',
      OPEN_ETF_AGENT_RUNTIME_DATABASE_URL: databaseUrl
    },
    stdio: ['ignore', 'inherit', 'inherit']
  }
);
const stop = () => child.kill('SIGTERM');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  const [code, signal] = await once(child, 'exit');
  process.exitCode = signal ? 1 : code;
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  for (const client of peers) client.destroy();
  relay.close();
}
