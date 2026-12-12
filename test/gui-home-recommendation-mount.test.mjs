import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startLocalGui } from '../src/gui-server.mjs';
import { OPENCODE_GO_CURRENT_ENDPOINT, OPENCODE_GO_OWNER_PROVIDER } from '../src/gateway.mjs';
import { createHomeRecommendationHandler } from '../src/home-recommendations/http.mts';

test('authenticated GUI exposes recommendation reads and consumes without calling a model', async (t) => {
  const output = resolve('test-output');
  await mkdir(output, { recursive: true });
  const projectDir = await mkdtemp(resolve(output, 'home-rec-gui-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const scope = { role: 'owner', ownerId: 'owner-test', workspaceId: 'workspace-test' };
  const batchId = '00000000-0000-0000-0000-000000000001';
  const ownerCookie = 'owner=fixture';
  const card = {
    id: 'c1',
    title: '合成卡片',
    description: '合成说明',
    prompt: '下一步',
    action: 'chat'
  };
  const consumed = [];
  let reads = 0,
    gui,
    route;
  const available = (request) => request.headers.cookie === ownerCookie;
  const homeRecommendations = {
    available,
    async handle(request, verifyReceipt) {
      route ??= createHomeRecommendationHandler({
        trustedOrigin: gui.origin,
        resolveSession: async (input) =>
          input.headers.get('cookie') === ownerCookie ? scope : null,
        store: {
          async read(session) {
            assert.equal(session.ownerId, scope.ownerId);
            assert.equal(session.workspaceId, scope.workspaceId);
            reads++;
            return [{ batchId, generatedAt: '2026-12-10T00:00:00.000Z', items: [card], consumed }];
          },
          async consume(session, id, cardId) {
            assert.equal(session.ownerId, scope.ownerId);
            assert.equal(id, batchId);
            if (!consumed.includes(cardId)) consumed.push(cardId);
            return true;
          }
        }
      });
      return route(request, verifyReceipt);
    }
  };
  gui = await startLocalGui({
    projectDir,
    processRole: 'web',
    homeRecommendations,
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
      throw new Error('unexpected model call');
    }
  });
  t.after(() => gui.close());
  const call = (path, opts = {}) => fetch(gui.origin + path, opts);
  const authenticated = { cookie: ownerCookie };
  const capabilities = async (headers) =>
    (await (await call('/api/workspace', { headers })).json()).capabilities;
  assert.ok((await capabilities(authenticated)).includes('home-recommendations'));
  assert.ok(!(await capabilities({})).includes('home-recommendations'));
  assert.equal(reads, 0);
  const anonymous = await call('/api/home-recommendations');
  assert.equal(anonymous.status, 404);
  assert.equal(anonymous.headers.get('cache-control'), 'private, no-store');
  assert.equal(anonymous.headers.get('vary'), 'Cookie');
  assert.equal(reads, 0);
  const response = await call('/api/home-recommendations', { headers: authenticated });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('vary'), 'Cookie');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual((await response.json()).items, [card]);
  const consume = (origin, receipt) =>
    call('/api/home-recommendations/consume', {
      method: 'POST',
      headers: { ...authenticated, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ batchId, id: card.id, ...(receipt ? { receipt } : {}) })
    });
  assert.equal((await consume('http://localhost:1234')).status, 403);
  assert.deepEqual(consumed, []);
  assert.equal((await consume(gui.origin)).status, 400);
  const unconfirmed = await consume(gui.origin, {
    kind: 'chat',
    conversationId: 'synthetic-conversation',
    messageId: 'm' + 'a'.repeat(24),
    runId: 'conversation-' + 'a'.repeat(40)
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal((await unconfirmed.json()).error, 'HOME_ACTION_UNCONFIRMED');
  const after = await call('/api/home-recommendations', { headers: authenticated });
  assert.deepEqual((await after.json()).items, [card]);
});
