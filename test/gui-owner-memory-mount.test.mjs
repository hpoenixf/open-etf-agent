import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-host/server.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { createOwnerMemoryHandler } from '../src/owner-memory/http.mjs';

test('owner-only GUI mounts memory management; PATCH and DELETE preserve the API receipt', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const projectDir = await mkdtemp(resolve(output, 'owner-memory-gui-'));
  let gui, handle;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const cookie = 'owner=fixture';
  const id = '00000000-0000-0000-0000-000000000001';
  const workspaceId = 'fictional-owner-workspace';
  const row = { id, body: 'Synthetic memory', enabled: true, version: 1 };
  let deleted = false;
  const store = {
    list: (scope) => {
      assert.equal(scope, workspaceId);
      return deleted ? [] : [{ ...row }];
    },
    create: (scope, body) => {
      assert.equal(scope, workspaceId);
      row.body = body;
      return row;
    },
    edit: (scope, key, version, patch) => {
      assert.equal(scope, workspaceId);
      assert.equal(key, id);
      if (version !== row.version) return null;
      Object.assign(row, patch, { version: version + 1 });
      return row;
    },
    remove: (scope, key, version) => {
      assert.equal(scope, workspaceId);
      assert.equal(key, id);
      if (version !== row.version) return false;
      deleted = true;
      return true;
    }
  };
  gui = await startLocalGui({
    projectDir,
    processRole: 'web',
    ownerMemoryManagement: {
      available: (req) => req.headers.cookie === cookie,
      handle: (request) => {
        handle ??= createOwnerMemoryHandler({
          trustedOrigin: gui.origin,
          resolveSession: async (candidate) =>
            candidate.headers.get('cookie') === cookie ? { role: 'owner', workspaceId } : null,
          store
        });
        return handle(request);
      }
    },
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
      throw new Error('management must not call a model');
    }
  });
  const call = (path, options) => fetch(gui.origin + path, options);
  const memory = '/api/owner/memories';
  const headers = { cookie };
  const getCaps = async (h) =>
    (await (await call('/api/workspace', { headers: h })).json()).capabilities;
  assert.ok((await getCaps(headers)).includes('owner-memory'));
  assert.ok(!(await getCaps({})).includes('owner-memory'));
  assert.equal((await call(memory)).status, 404);
  const send = (method, payload, origin = gui.origin) =>
    call(memory + '/' + id, {
      method,
      headers: { ...headers, origin, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
  assert.equal(
    (await send('PATCH', { version: 1, enabled: false }, 'http://localhost:4567')).status,
    403
  );
  const quoteHeavy = '"'.repeat(8192);
  const create = await call(memory, {
    method: 'POST',
    headers: { ...headers, origin: gui.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ body: quoteHeavy })
  });
  assert.equal(create.status, 201);
  assert.equal((await create.json()).body, quoteHeavy);
  const edited = await send('PATCH', { version: 1, body: '\\'.repeat(8192) });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).body, '\\'.repeat(8192));
  assert.equal((await send('PATCH', { version: 2, body: 'a'.repeat(8193) })).status, 400);
  assert.equal((await send('PATCH', { version: 2, body: 'a'.repeat(50000) })).status, 413);
  const patch = await send('PATCH', { version: 2, enabled: false });
  assert.equal(patch.status, 200);
  assert.equal(patch.headers.get('cache-control'), 'private, no-store');
  assert.equal((await patch.json()).enabled, false);
  assert.equal((await send('PATCH', { version: 1, body: 'Conflict' })).status, 409);
  const deletion = await send('DELETE', { version: 3 });
  assert.equal(deletion.status, 204);
  assert.equal(await deletion.text(), '');
  assert.deepEqual(await (await call(memory, { headers })).json(), { memories: [] });
});
