import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-host/server.mts';
import { createScheduleManagementReader } from '../src/schedule/management-read.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';

test('full schedule page mount enforces owner access and preserves a management 503', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const projectDir = await mkdtemp(resolve(output, 'schedule-page-'));
  let gui,
    reads = 0,
    fail = false;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const cookie = 'owner=fixture',
    workspaceId = 'fixture-owner-schedule';
  const scheduleManagement = {
    available: (req) => req.headers.cookie === cookie,
    handle: createScheduleManagementReader({
      resolveSession: (req) =>
        req.headers.get('cookie') === cookie ? { role: 'owner', workspaceId } : null,
      listOnce: (scope) => {
        assert.equal(scope, workspaceId);
        reads++;
        return { items: [] };
      },
      listWatch: (scope) => {
        assert.equal(scope, workspaceId);
        if (fail) throw Error('private storage failure');
        return {
          autorun: true,
          items: [
            { id: 'fixture-watch-1', enabled: true, localTime: '08:30', timeZone: 'Asia/Shanghai' }
          ]
        };
      }
    })
  };
  gui = await startLocalGui({
    projectDir,
    processRole: 'web',
    scheduleManagement,
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-not-a-secret' },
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
      throw Error('unexpected model call');
    }
  });
  const call = (path, opt) => fetch(gui.origin + path, opt);
  const managed = '/api/schedule-management';
  assert.equal((await call(managed)).status, 404);
  assert.equal(reads, 0);
  const headers = { cookie };
  const ws = await (await call('/api/workspace', { headers })).json();
  assert.ok(ws.capabilities.includes('schedule-management'));
  const list = await call(managed, { headers });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'private, no-store');
  assert.equal((await list.json()).items[0].id, 'fixture-watch-1');
  assert.equal((await call('/schedule-management-page.mjs')).status, 200);
  assert.equal((await call('/schedule-management-page.css')).status, 200);
  fail = true;
  const down = await call(managed, { headers });
  assert.equal(down.status, 503);
  assert.deepEqual(await down.json(), { error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' });
});
