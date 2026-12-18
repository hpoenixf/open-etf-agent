#!/usr/bin/env node
// Synthetic npm subprocess for the CI verifier test; never used by Workspace.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';

const args = process.argv.slice(2);
const [project, roleFlag, role] = args.slice(5);
assert.deepEqual(args.slice(0, 5), ['run', '--silent', 'workspace', '--', '--project']);
assert.ok(roleFlag === undefined || (roleFlag === '--role' && role === 'web'));
const cold = role === 'web';
const scenario = basename(process.cwd());
const workspace = { projectId: 'fixture-project', sources: [{ id: 'alpha' }, { id: 'beta' }] };
if (!cold) {
  mkdirSync(project);
  writeFileSync(
    join(project, 'project.json'),
    JSON.stringify({ persistence: 'postgres@1', projectId: workspace.projectId })
  );
}

const report = 'Alpha ETF 的年管理费率为 0.20%';
const hash = (text) => createHash('sha256').update(text).digest('hex');
const conv = '/api/conversations/fixture-conversation';
const message = {
  messageId: 'workspace-quickstart',
  question: '核对 Alpha ETF 费率',
  sourceId: 'alpha'
};
const row = {
  runId: 'original-run',
  status: 'completed',
  output: {
    publicationStatus: 'published',
    report: { sha256: hash(report) },
    sources: [{ text: report, sha256: hash(report) }]
  }
};
let warmSnapshots = 0;
const server = createServer(async (req, res) => {
  const respond = (status, object) => res.writeHead(status).end(JSON.stringify(object));
  if (req.method === 'GET' && req.url === '/')
    return res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end('<script type="module" src="/gui.mjs"></script>');
  if (
    req.method === 'GET' &&
    [
      '/gui.mjs',
      '/shell-tools.mjs',
      '/request-usage.mjs',
      '/financial-chart-view.mjs',
      '/markdown.mjs',
      '/vendor/marked-16.4.2.mjs'
    ].includes(req.url)
  ) {
    if (scenario === 'missing-browser' && req.url === '/request-usage.mjs')
      return respond(404, { error: 'private-fixture-missing-browser-marker' });
    const content =
      cold && scenario === 'changed-browser' && req.url === '/financial-chart-view.mjs'
        ? 'private-fixture-wrong-browser-marker'
        : readFileSync(join(process.cwd(), 'dist/browser', req.url.slice(1)));
    return res.writeHead(200, { 'content-type': 'text/javascript' }).end(content);
  }
  if (req.url === '/api/workspace') return respond(200, workspace);
  if (req.method === 'POST' && req.url === '/api/conversations')
    return respond(201, { id: 'fixture-conversation' });
  if (req.method === 'POST' && req.url === conv + '/messages') {
    let payload = '';
    for await (const chunk of req) payload += chunk;
    assert.deepEqual(JSON.parse(payload), message);
    return respond(202, {
      runId: cold && scenario === 'changed-duplicate' ? 'different-run' : row.runId
    });
  }
  if (req.url === conv) {
    // Always expose the legitimate terminal-but-still-working window on the
    // first warm read, and transition only on the verifier's next request.
    return respond(200, { messages: [{ ...row, working: !cold && warmSnapshots++ === 0 }] });
  }
  if (req.url === conv + '/messages/' + message.messageId + '/report.md') {
    return res
      .writeHead(200)
      .end(cold && scenario === 'changed-report' ? 'private-fixture-report-marker' : report);
  }
  return respond(404, {});
});

console.error('private-fixture-subprocess-marker');
server.listen(0, '127.0.0.1', () =>
  console.log(
    JSON.stringify({
      mode: 'offline-demo',
      origin: 'http://127.0.0.1:' + server.address().port,
      providerCalls: 0,
      role
    })
  )
);
