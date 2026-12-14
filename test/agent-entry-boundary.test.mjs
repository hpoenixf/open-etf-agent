import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const testRoot = join(root, 'test-output');
mkdirSync(testRoot, { recursive: true });
const out = mkdtempSync(join(testRoot, 'agent-boundary-'));
test.after(() => rmSync(out, { recursive: true, force: true }));
// An actual load (including a dynamic import) fails rather than merely checking
// import spellings. These four leaves project needs and already committed
// delivery parts for the shared Runtime; they don't open a Project or a store.
const forbidProduct =
  'data:text/javascript,' +
  encodeURIComponent(`
 import { registerHooks } from 'node:module';
 const sharedProjections = new Set([
   'research-project/needs-input.mts',
   'research-project/needs.mts',
   'research-project/delivery-contract.mts',
   'research-project/delivery-parts.mts'
 ]);
 // The native Session graph currently references pg during import. Don't load
 // its implementation in this test; neither pure CLI path may construct a client.
 const deniedPostgres = 'data:text/javascript,' + encodeURIComponent(
   "export class Client { constructor() { throw Error('PostgreSQL client used from pure Agent CLI'); } }" +
   "export const Pool = Client;" +
   "export class DatabaseError extends Error {};" +
   "export default { Client, Pool, DatabaseError };"
 );
 registerHooks({resolve(spec, ctx, next) {
   if (spec === 'node:sqlite') throw Error('SQLite module used from pure Agent CLI');
   if (['pg', 'pg-pool', 'pg-native'].includes(spec))
     return { shortCircuit: true, url: deniedPostgres };
   const r = next(spec,ctx);
   const source = r.url.split('/src/').at(-1);
   if (r.url === 'node:sqlite')
     throw Error('SQLite module used from pure Agent CLI');
   if (r.url.includes('/node_modules/pg/') || r.url.includes('/node_modules/pg-pool/'))
     throw Error('PostgreSQL package loaded from pure Agent CLI');
   if (source !== r.url && !sharedProjections.has(source) &&
       /^(?:gui[/.-]|guest-ui[/]|finance[/]|portfolio[-/]|owner-portfolio|financial-chart|filing-answer|research-(?:project[/])?(?:control|budget)-policy|research-project[/.-]|home-recommendations[/.-]|daily-brief|account[/.-]|schedule-delivery[/]|watch-worker)/.test(source))
     throw Error('Business module imported from Agent CLI: ' + source);
   return r;
 }});
`);
function cli(args, input = '', gated = true, entry = 'src/agent/cli.mjs') {
  const r = spawnSync(
    process.execPath,
    [...(gated ? ['--import', forbidProduct] : []), entry, ...args],
    { cwd: root, input, encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024 }
  );
  if (r.error) throw r.error;
  return r;
}
test('the pure entry guard actually refuses Project ownership and database access', () => {
  for (const [input, diagnostic] of [
    [
      "await import('./src/research-project/project.mts')",
      'Business module imported from Agent CLI: research-project/project.mts'
    ],
    ["await import('node:sqlite')", 'SQLite module used from pure Agent CLI'],
    [
      "const { Client } = await import('pg'); new Client()",
      'PostgreSQL client used from pure Agent CLI'
    ]
  ]) {
    const child = spawnSync(
      process.execPath,
      ['--import', forbidProduct, '--input-type=module', '--eval', input],
      { cwd: root, encoding: 'utf8', timeout: 15000 }
    );
    if (child.error) throw child.error;
    assert.equal(child.status, 1);
    assert.ok(child.stderr.includes('Error: ' + diagnostic), child.stderr);
  }
});

test('generic catalog excludes finance, legacy explicit example still works', () => {
  const list = cli(['--list']);
  assert.equal(list.status, 0, list.stderr);
  const ids = JSON.parse(list.stdout).cases;
  assert.ok(ids.includes('skill-mcp'));
  assert.ok(!ids.includes('portfolio-rebalance'));
  assert.equal(cli(['--case', 'portfolio-rebalance']).status, 2);
  const r = cli(['--case', 'portfolio-rebalance', '--output', out], '', false, 'src/cli.mjs');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).status, 'completed');
});
test('generic report uses the tool loop and a real stdio MCP child, then observes without rerunning', () => {
  const r = cli(['--case', 'skill-mcp', '--output', out]);
  assert.equal(r.status, 0, r.stderr);
  const x = JSON.parse(r.stdout);
  assert.equal(x.status, 'completed');
  assert.equal(x.mcp.closed, true);
  assert.equal(x.rounds, 6);
  assert.equal(x.toolsDispatched, 5);
  assert.equal(
    createHash('sha256')
      .update(readFileSync(join(x.directory, x.receipt.path)))
      .digest('hex'),
    x.receipt.sha256
  );
  const observed = cli(['--observe', x.directory]);
  assert.equal(observed.status, 0, observed.stderr);
  const { entries, replayable } = JSON.parse(observed.stdout);
  assert.equal(replayable, false);
  assert.ok(entries.some((e) => e.type === 'tool_proposal' && e.name === 'mcp_read_page'));
});
function frames(x) {
  return x.trim().split('\n').map(JSON.parse);
}
test('external driver proposes a valid MCP call and uses the settled result before final', () => {
  const call = (id, args) => ({
    kind: 'calls',
    calls: [{ id, name: 'mcp_read_page', arguments: args }]
  });
  const input = [
    call('valid', { documentId: 'atlas-a', page: 1 }),
    { kind: 'final', text: 'A new arbitrary task finished.' }
  ]
    .map(JSON.stringify)
    .join('\n');
  const r = cli(
    [
      '--task',
      'Inspect a page I selected, not a canned question.',
      '--fixture-mcp',
      '--output',
      out
    ],
    input
  );
  assert.equal(r.status, 0, r.stderr);
  const [first, second, end] = frames(r.stdout);
  assert.equal(first.messages[0].content, 'Inspect a page I selected, not a canned question.');
  assert.deepEqual(first.tools.map((t) => t.name).sort(), [
    'calculate_change',
    'mcp_read_page',
    'read_page',
    'save_report'
  ]);
  const ok = second.messages.findLast((m) => m.role === 'tool').result;
  assert.equal(ok.status, 'succeeded');
  assert.equal(ok.dispatched, true);
  assert.equal(end.result.toolsDispatched, 1);
  assert.equal(end.result.answer, 'A new arbitrary task finished.');
});
test('EOF is not a successful answer; no MCP on a task unless selected', () => {
  const r = cli(['--task', 'Finish without a driver', '--output', out]);
  assert.equal(r.status, 1, r.stderr);
  const [input, end] = frames(r.stdout);
  assert.ok(!input.tools.some((t) => t.name === 'mcp_read_page'));
  assert.equal(end.result.status, 'failed');
  assert.equal(end.result.receipt, null);
});
test('invalid MCP arguments stop without dispatch; proposed follow-up is not executed', () => {
  const r = cli(
    ['--task', 'A rejected tool must not run', '--fixture-mcp', '--output', out],
    [
      JSON.stringify({
        kind: 'calls',
        calls: [{ id: 'invalid', name: 'mcp_read_page', arguments: { page: 1 } }]
      }),
      JSON.stringify({ kind: 'final', text: 'must not be accepted' })
    ].join('\n')
  );
  assert.equal(r.status, 1, r.stderr);
  const [request, end] = frames(r.stdout);
  assert.ok(request.tools.some((t) => t.name === 'mcp_read_page'));
  assert.equal(end.result.code, 'TOOL_REJECTED');
  assert.equal(end.result.toolsDispatched, 0);
  assert.equal(end.result.receipt, null);
});
test('every independent example in the public catalog works without product implementations', () => {
  const ids = JSON.parse(cli(['--list']).stdout).cases;
  const mem = join(out, 'explicit-test-library');
  const argsByCase = {
    'retrieve-reread': ['--query', 'export'],
    'explicit-memory': ['--memory-library', mem],
    'memory-recall': ['--memory-library', mem, '--query', 'review'],
    'local-pdf': ['--pdf', join(root, 'fixtures/financial-report/orion-fy2025.pdf')]
  };
  for (const id of ids) {
    // The default compare exercises T1–T4 together; skill-mcp has a stronger check above.
    if (['T1', 'T2', 'T3', 'T4', 'skill-mcp'].includes(id)) continue;
    const r = cli(['--case', id, '--output', out, ...(argsByCase[id] ?? [])]);
    assert.equal(r.status, 0, `${id}: ${r.stderr}`);
    if (id === 'document-compare')
      assert.deepEqual(
        JSON.parse(r.stdout).cases.map((c) => [c.caseId, c.status]),
        ['T1', 'T2', 'T3', 'T4'].map((k) => [k, 'completed'])
      );
  }
});

test('public Workspace and Agent CLI are distinct; the bare Workspace requires PostgreSQL', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.agent, 'node src/agent/cli.mjs');
  assert.equal(pkg.scripts.workspace, 'node src/gui-cli.mjs');
  const child = spawnSync(process.execPath, [join(root, 'src/gui-cli.mjs')], {
    cwd: out,
    env: {},
    encoding: 'utf8',
    timeout: 15000
  });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.match(
    child.stderr,
    /^GUI_START_FAILED: WORKSPACE_POSTGRES_REQUIRED .*OPEN_ETF_AGENT_RUNTIME_DATABASE_URL/
  );
  assert.equal(existsSync(join(out, 'research-example')), false);
});
