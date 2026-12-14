import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const testRoot = join(root, 'test-output');
mkdirSync(testRoot, { recursive: true });
const out = mkdtempSync(join(testRoot, 'agent-boundary-'));
test.after(() => rmSync(out, { recursive: true, force: true }));
// An actual load (including a dynamic import) fails rather than merely checking import spellings.
const forbidProduct =
  'data:text/javascript,' +
  encodeURIComponent(`
 import { registerHooks } from 'node:module';
 registerHooks({resolve(spec, ctx, next) {
   const r = next(spec,ctx);
   if (/[/]src[/](?:gui[/.-]|guest-ui[/]|finance[/]|portfolio[-/]|owner-portfolio|financial-chart|filing-answer|research-(?:project[/])?(?:control|budget)-policy|daily-brief|account-|schedule-delivery[/]|watch-worker)/.test(r.url))
     throw Error('Business module imported from Agent CLI: ' + r.url);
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

test('bare workspace command starts only a local offline product, with no config or model calls', async () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.agent, 'node src/agent/cli.mjs');
  assert.equal(pkg.scripts.workspace, 'node src/gui-cli.mjs');
  const child = spawn(process.execPath, [join(root, 'src/gui-cli.mjs')], {
    cwd: out,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const stopped = once(child, 'exit');
  const stream = createInterface({ input: child.stdout });
  const signal = AbortSignal.timeout(15000);
  try {
    const [first] = await Promise.race([
      once(stream, 'line', { signal }),
      stopped.then(() => {
        throw Error('Workspace exited before ready');
      })
    ]);
    const boot = JSON.parse(first);
    assert.equal(boot.mode, 'offline-demo');
    assert.equal(boot.providerCalls, 0);
    assert.equal(new URL(boot.origin).hostname, '127.0.0.1');
    const res = await fetch(boot.origin, { signal });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<html/i);
  } finally {
    stream.close();
    child.kill('SIGTERM');
    await stopped;
  }
});
