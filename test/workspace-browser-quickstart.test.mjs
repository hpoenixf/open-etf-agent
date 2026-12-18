import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertWorkspaceBrowserModules,
  planWorkspaceBrowserModules
} from '../scripts/ci/workspace-browser-smoke.mjs';

const files = new Map([
  [
    '/gui.mjs',
    'import "./shell-tools.mjs"; import "./financial-chart-view.mjs"; import "./markdown.mjs";'
  ],
  ['/shell-tools.mjs', 'export { usage } from "./request-usage.mjs";'],
  ['/request-usage.mjs', 'export const usage = true;'],
  ['/financial-chart-view.mjs', 'export const chart = true;'],
  ['/markdown.mjs', 'import "./vendor/marked-16.4.2.mjs";'],
  ['/vendor/marked-16.4.2.mjs', 'export const marked = true;']
]);

function getFixture(breakResponse) {
  const paths = [];
  return {
    paths,
    get: async (path) => {
      paths.push(path);
      if (path === '/')
        return new Response('<script type="module" src="/gui.mjs"></script>', {
          headers: { 'content-type': 'text/html' }
        });
      assert.ok(files.has(path), 'fixture accepts only static same-origin GETs');
      const broken = breakResponse?.(path);
      if (broken) return broken;
      return new Response(files.get(path), {
        headers: { 'content-type': 'text/javascript; charset=utf-8' }
      });
    }
  };
}

test('Workspace shell smoke detects missing or wrong-MIME transitive static modules', async () => {
  const modules = await planWorkspaceBrowserModules((path) => files.get(path));
  assert.deepEqual([...modules.keys()], [...files.keys()]);
  const healthy = getFixture();
  await assertWorkspaceBrowserModules(healthy.get, modules);
  assert.deepEqual(healthy.paths, ['/', ...files.keys()]);

  for (const [response, code] of [
    [new Response(null, { status: 404 }), 'browser-asset-status'],
    [
      new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
      'browser-asset-mime'
    ],
    [
      new Response('export const wrong = true;', {
        headers: { 'content-type': 'text/javascript' }
      }),
      'browser-asset-bytes'
    ]
  ]) {
    const broken = getFixture((path) => (path === '/request-usage.mjs' ? response : null));
    assert.equal((await broken.get('/')).status, 200);
    // The old smoke only checked this list, so it would still be green.
    for (const path of ['/gui.mjs', '/financial-chart-view.mjs', '/vendor/marked-16.4.2.mjs']) {
      const reply = await broken.get(path);
      assert.equal(reply.status, 200);
      assert.equal(await reply.text(), files.get(path));
    }
    await assert.rejects(assertWorkspaceBrowserModules(broken.get, modules), {
      code,
      asset: '/request-usage.mjs'
    });
  }
});

test('Workspace shell smoke refuses off-origin and missing built dependencies without echoing imports', async () => {
  await assert.rejects(
    planWorkspaceBrowserModules(() => 'import "https://other.invalid/private-query";'),
    { code: 'browser-asset-graph', asset: '/gui.mjs' }
  );
  await assert.rejects(
    planWorkspaceBrowserModules((path) =>
      path === '/gui.mjs' ? 'import "./missing.mjs";' : undefined
    ),
    { code: 'browser-asset-graph', asset: '/missing.mjs' }
  );
});
