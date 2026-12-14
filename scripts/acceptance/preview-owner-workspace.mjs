// Synthetic, loopback-only preview. No real accounts, model calls, mail, or periodic worker.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLocalGuiWorkspace } from '../../src/gui-host/server.mts';
import { createOwnerMemoryHandler } from '../../src/owner-memory/http.mjs';
import { createScheduleManagementReader } from '../../src/schedule/management-read.mts';
import { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } from '../../src/providers/chat.mts';

export async function launchOwnerWorkspacePreview(port = 0) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/owner-workspace-preview-'));
  const cookie = 'fixture-owner=synthetic',
    workspaceId = 'fixture-owner-workspace';
  const now = '2026-12-10T12:00:00.000Z';
  const memoryRow = (body, enabled = true) => ({
    id: randomUUID(),
    body,
    enabled,
    version: 1,
    source: 'manual',
    created_at: now,
    updated_at: now
  });
  let memories = [
    memoryRow('日报先写最值得关注的变化，再解释它和持仓的关系。'),
    memoryRow('暂不跟踪日常收盘价，优先查企业公告和政策原文。', false)
  ];
  const session = () => ({ role: 'owner', workspaceId }),
    authorized = (req) => req.headers.cookie === cookie;
  const bridgeSession = (req) => (req.headers.get('cookie') === cookie ? session() : null);
  const store = {
    list: () => memories,
    get: (_scope, id) => memories.find((row) => row.id === id) ?? null,
    create: (_scope, body, { enabled = true }) => {
      const row = memoryRow(body, enabled);
      memories = [row, ...memories];
      return row;
    },
    edit: (_scope, id, version, patch) => {
      const current = memories.find((row) => row.id === id && row.version === version);
      if (!current) return null;
      const next = { ...current, ...patch, version: version + 1 };
      memories = memories.map((row) => (row.id === id ? next : row));
      return next;
    },
    remove: (_scope, id, version) => {
      const count = memories.length;
      memories = memories.filter((row) => row.id !== id || row.version !== version);
      return count !== memories.length;
    }
  };
  let workspace,
    failSchedules = false;
  const server = createServer((req, res) => {
    if (req.url === '/preview/sign-in') {
      res.writeHead(303, {
        'set-cookie': cookie + '; Path=/; HttpOnly; SameSite=Strict',
        location: '/',
        'cache-control': 'no-store'
      });
      res.end();
      return;
    }
    if (!authorized(req)) {
      res.writeHead(403);
      res.end('Open /preview/sign-in on loopback.');
      return;
    }
    void workspace.handle(req, res);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const close = async () => {
    await workspace?.close();
    await new Promise((done) => server.close(done));
    await rm(projectDir, { recursive: true, force: true });
  };
  try {
    const call = async (path, payload) =>
      fetch(origin + path, {
        headers: { cookie, ...(payload ? { 'content-type': 'application/json', origin } : {}) },
        ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {})
      });
    workspace = await createLocalGuiWorkspace({
      projectDir,
      origin,
      processRole: 'web',
      env: { ETF_GUI_PROVIDER_KEY: 'synthetic-no-provider-call', ETF_GUI_DAILY_AUTORUN: '1' },
      liveConfig: {
        gateway: {
          provider: OPENCODE_GO_OWNER_PROVIDER,
          endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
          model: 'glm-5.3-flash',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 4 }
      },
      fetchImpl() {
        throw Error('Unexpected external model attempt in synthetic preview');
      },
      ownerMemoryManagement: {
        available: authorized,
        handle: createOwnerMemoryHandler({
          trustedOrigin: origin,
          resolveSession: bridgeSession,
          store
        })
      },
      scheduleManagement: {
        available: authorized,
        handle: createScheduleManagementReader({
          resolveSession: bridgeSession,
          listOnce: () => ({ items: [] }),
          listWatch: async () => {
            if (failSchedules) throw Error('synthetic management unavailable');
            const response = await call('/api/daily-watch');
            if (!response.ok) throw Error('synthetic daily watch unavailable');
            return response.json();
          }
        })
      }
    });
    for (const row of [
      { question: '每个工作日关注黄金与纳指的增量信息', localTime: '09:00', enabled: true },
      { question: '整理当日值得跟进的基金公告', localTime: '20:00', enabled: false }
    ]) {
      if (!(await call('/api/daily-watch', row)).ok) throw Error('Synthetic schedule seed failed');
    }
    return {
      origin,
      close,
      setScheduleUnavailable: (flag) => {
        failSchedules = flag;
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const app = await launchOwnerWorkspacePreview(Number(process.argv[2] ?? 8786));
  console.log(app.origin + '/preview/sign-in');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
}
