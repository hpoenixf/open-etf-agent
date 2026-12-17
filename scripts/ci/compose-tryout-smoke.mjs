import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';

const origin = 'http://127.0.0.1:19876';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [phase, receiptPath, socketMode] = process.argv.slice(2);
// Without a container engine, qualify the exact relay over local TCP. Keep the
// browser-facing Host/Origin unchanged, and alter only the transport target.
assert.ok(socketMode === undefined || socketMode === 'direct-relay');
const socketOrigin = socketMode ? 'http://127.0.0.1:19877' : origin;
const browserHost = new URL(origin).host;
assert.ok(['config', 'preview-config', 'warm', 'cold'].includes(phase));
if (phase === 'config' || phase === 'preview-config') {
  let input = '';
  for await (const bytes of process.stdin) input += bytes;
  const config = JSON.parse(input);
  const { postgres, workspace } = config.services;
  assert.deepEqual(Object.keys(config.services).sort(), ['postgres', 'workspace']);
  assert.match(postgres.image, /^postgres:17\.12-bookworm@sha256:[0-9a-f]{64}$/);
  if (phase === 'preview-config') {
    assert.equal(workspace.build, undefined, 'A preview must have no build configuration');
    assert.ok(process.env.FUNDLIX_PREVIEW_IMAGE, 'Set the verified image reference');
    assert.equal(workspace.image, process.env.FUNDLIX_PREVIEW_IMAGE);
  } else {
    assert.equal(workspace.build.dockerfile, 'scripts/compose/Dockerfile');
  }
  assert.deepEqual(postgres.ports ?? [], []);
  assert.deepEqual(Object.keys(postgres.networks), ['database']);
  assert.equal(config.networks.database.internal, true);
  assert.equal(workspace.ports.length, 1);
  const [port] = workspace.ports;
  assert.equal(port.host_ip, '127.0.0.1');
  assert.equal(Number(port.published), 19876);
  assert.equal(Number(port.target), 19877);
  assert.equal(port.protocol, 'tcp');
  assert.equal(workspace.depends_on.postgres.condition, 'service_healthy');
  assert.deepEqual(Object.keys(workspace.environment).sort(), [
    'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL',
    'OPEN_ETF_AGENT_RUNTIME_STORE'
  ]);
  const dsn = new URL(workspace.environment.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL);
  assert.equal(dsn.hostname, 'postgres');
  assert.equal(dsn.username, 'open_etf_tryout_runtime');
  assert.equal(dsn.pathname, '/open_etf_tryout');
  assert.ok(Object.values(config.volumes).every((v) => !v.external));
  assert.deepEqual(
    workspace.volumes.map(({ type, source, target }) => [type, source, target]),
    [['volume', 'workspace-data', '/app/state']]
  );
  console.log(
    JSON.stringify({ composeShape: 'loopback-only', externallyPublishedDatabase: false })
  );
  process.exit(0);
}

assert.ok(receiptPath, 'pass a private fixture-receipt path');
function exchange(path, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    const req = request(
      socketOrigin + path,
      {
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        headers: {
          host: browserHost,
          ...(body === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body)
              }),
          ...headers
        },
        signal: AbortSignal.timeout(5000)
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve(
            new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })
          )
        );
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}
async function http(path, status, payload) {
  const response = await exchange(path, payload, payload === undefined ? {} : { origin });
  assert.equal(response.status, status, path);
  return response;
}
async function json(path, status, payload) {
  return (await http(path, status, payload)).json();
}
async function until(action, message) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const data = await action();
    if (data) return data;
    await wait(100);
  }
  throw new Error(message);
}
async function blocked(headers) {
  const response = await exchange('/api/conversations', {}, headers);
  return [response.status, (await response.json()).error];
}
const overview = await until(async () => {
  try {
    return await json('/api/workspace', 200);
  } catch {
    return null;
  }
}, 'synthetic Workspace did not become ready');
assert.equal(overview.mode, 'offline-demo');
assert.equal(overview.sources.length, 2);
assert.equal((await http('/', 200)).headers.get('content-type').startsWith('text/html'), true);

if (phase === 'warm') {
  const before = overview.conversations;
  for (const headers of [
    { host: 'other.invalid:19876', origin },
    { origin: 'http://other.invalid:19876' },
    { origin, 'sec-fetch-site': 'cross-site' },
    {}
  ])
    assert.deepEqual(await blocked(headers), [403, 'GUI_ORIGIN_REQUIRED']);
  assert.deepEqual((await json('/api/workspace', 200)).conversations, before);
  const { id } = await json('/api/conversations', 201, {});
  const path = '/api/conversations/' + id;
  const turn = {
    messageId: 'compose-synthetic',
    question: '核对 Alpha ETF 费率',
    sourceId: overview.sources[0].id
  };
  const { runId } = await json(path + '/messages', 202, turn);
  const original = await until(async () => {
    const [row] = (await json(path, 200)).messages;
    assert.notEqual(row?.status, 'failed');
    return row?.status === 'completed' && row.working === false ? row : null;
  }, 'synthetic report was not published');
  assert.equal(original.runId, runId);
  assert.equal(original.output.publicationStatus, 'published');
  const reportPath = path + '/messages/' + turn.messageId + '/report.md';
  const bytes = Buffer.from(await (await http(reportPath, 200)).arrayBuffer());
  assert.match(bytes.toString('utf8'), /Alpha ETF 的年管理费率为 0\.20%/);
  assert.equal(sha(bytes), original.output.report.sha256);
  assert.equal(original.output.sources.length, 1);
  assert.equal(sha(original.output.sources[0].text), original.output.sources[0].sha256);
  await writeFile(
    receiptPath,
    JSON.stringify({
      turn,
      path,
      reportPath,
      bytes: bytes.toString('base64'),
      original,
      projectId: overview.projectId
    }),
    { flag: 'wx', mode: 0o600 }
  );
  console.log(JSON.stringify({ published: true, hostOriginRefusals: 4, reportSha256: sha(bytes) }));
} else {
  const warm = JSON.parse(await readFile(receiptPath, 'utf8'));
  assert.equal(overview.projectId, warm.projectId);
  const bytes = Buffer.from(await (await http(warm.reportPath, 200)).arrayBuffer());
  assert.deepEqual(bytes, Buffer.from(warm.bytes, 'base64'));
  assert.deepEqual((await json(warm.path, 200)).messages, [warm.original]);
  const duplicate = await json(warm.path + '/messages', 202, warm.turn);
  assert.equal(duplicate.runId, warm.original.runId);
  assert.deepEqual((await json(warm.path, 200)).messages, [warm.original]);
  assert.deepEqual(Buffer.from(await (await http(warm.reportPath, 200)).arrayBuffer()), bytes);
  console.log(
    JSON.stringify({ originalBytesAfterRestart: true, stableRun: true, reportSha256: sha(bytes) })
  );
}
