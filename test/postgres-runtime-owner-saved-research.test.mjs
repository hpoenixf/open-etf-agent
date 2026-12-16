import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs, { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import { createLocalGuiWorkspace } from '../src/gui-host/server.mts';
import { readOwnerSavedResearch } from '../src/gui-host/owner-saved-research.mts';
import {
  createResearchProject,
  inspectResearchProject,
  inspectResearchTask,
  readResearchReport,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources, loadProjectSources } from '../src/research-project/sources.mts';

const postgres = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const origin = 'https://saved-research.example.test';
const cookieName = '__Secure-open-etf-account.session_token';
const subjects = ['synthetic-owner-a', 'synthetic-owner-b'];
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
function send(app, path, { cookie, method = 'GET', body } = {}) {
  const bytes = body ? Buffer.from(JSON.stringify(body)) : undefined;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: app.port,
        path,
        method,
        headers: {
          Host: new URL(origin).host,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(method === 'POST' ? { Origin: origin } : {}),
          ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {})
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (part) => chunks.push(part));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          let json;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    req.end(bytes);
  });
}

function sessions() {
  const tokens = new Map();
  return {
    async getSession(headers) {
      return tokens.get(headers.get('cookie')) ?? null;
    },
    async handler(req) {
      const body = await req.json();
      const subject = subjects.find((id) => id + '@example.test' === body.email);
      if (!subject || body.password !== 'synthetic-account-password')
        return new Response(null, { status: 401 });
      const cookie = cookieName + '=' + randomBytes(24).toString('hex');
      tokens.set(cookie, { user: { id: subject } });
      return Response.json(
        {},
        { headers: { 'set-cookie': cookie + '; Secure; HttpOnly; SameSite=Strict; Path=/' } }
      );
    }
  };
}
async function signIn(app, subject) {
  const r = await send(app, '/api/auth/sign-in/email', {
    method: 'POST',
    body: { email: subject + '@example.test', password: 'synthetic-account-password' }
  });
  assert.equal(r.status, 200);
  return r.headers['set-cookie'][0].split(';')[0];
}

async function assertTestDatabase(url) {
  const dsn = new URL(url);
  assert.ok(['postgres:', 'postgresql:'].includes(dsn.protocol));
  assert.ok(['127.0.0.1', '[::1]', 'localhost'].includes(dsn.hostname));
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const { rows } = await client.query(`
      SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR has_database_privilege(current_user,current_database(),'CREATE') AS privileged
      FROM pg_roles WHERE rolname=current_user`);
    assert.equal(rows[0].privileged, false);
  } finally {
    await client.end();
  }
}

test(
  'Owner Workspace filters saved reports, cold reopens immutable citations, and refuses sibling result and cursor',
  {
    skip: !postgres && 'requires disposable PostgreSQL',
    timeout: 90_000
  },
  async (t) => {
    await assertTestDatabase(postgres);
    const savedEnv = Object.fromEntries(
      ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'].map((key) => [
        key,
        process.env[key]
      ])
    );
    process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
    process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = postgres;

    await mkdir('test-output', { recursive: true });
    const root = await mkdtemp(resolve('test-output/owner-saved-research-'));
    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.close();
      await rm(root, { recursive: true, force: true });
      for (const [key, value] of Object.entries(savedEnv))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    });
    const bindings = new Map();
    for (const subject of subjects) {
      const slug = accountProjectBasename(subject);
      const projectDir = join(root, slug);
      const bootstrap = await createLocalGuiWorkspace({
        projectDir,
        origin,
        env: {},
        processRole: 'web'
      });
      await bootstrap.close();
      const { projectId, persistence } = await inspectResearchProject({ projectDir });
      assert.equal(persistence, 'postgres@1');
      bindings.set(slug, { projectDir, expectedExistingProjectId: projectId });
    }
    const [aProject, bProject] = subjects.map(
      (s) => bindings.get(accountProjectBasename(s)).projectDir
    );

    let modelCalls = 0;
    async function save(projectDir, runId, label) {
      const file = join(projectDir, runId + '-synthetic.md');
      const original = 'Synthetic original for ' + label + '.';
      await writeFile(file, original);
      const { catalog, manifestSha256 } = await importProjectSources({ projectDir, files: [file] });
      const question = label + ' completed research';
      await submitResearchTask({
        projectDir,
        runId,
        question,
        sourceManifestSha256: manifestSha256
      });
      const response = '# ' + label + '\n\nSaved from one synthetic source.';
      const gateway = {
        mode: 'fixture',
        async next({ messages }) {
          modelCalls++;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          const source = results.find((r) => r?.sourceId);
          const call = (id, name, args) => ({
            kind: 'calls',
            calls: [{ id, name, arguments: args }],
            usage: null
          });
          if (!source)
            return call('read', 'read_page', { documentId: catalog.documents[0].id, page: 1 });
          if (!results.some((r) => r?.path === 'report.md'))
            return call('save', 'save_report', { text: response, sourceIds: [source.sourceId] });
          return { kind: 'final', text: 'Synthetic complete.', usage: null };
        }
      };
      const worked = await workResearchTask({ projectDir, runId, gateway });
      assert.equal(worked.run.status, 'completed');
      return { ...(await readResearchReport({ projectDir, runId })), original };
    }
    const own = await save(aProject, 'same-result', 'Blue owner');
    await save(aProject, 'different-result', 'Red owner');
    await save(bProject, 'same-result', 'Other owner');
    const { manifestSha256: pendingManifest } = await importProjectSources({
      projectDir: aProject,
      files: [join(aProject, 'same-result-synthetic.md')]
    });
    await submitResearchTask({
      projectDir: aProject,
      runId: 'not-delivered',
      question: 'Pending owner research',
      sourceManifestSha256: pendingManifest
    });
    assert.notEqual(
      (await inspectResearchTask({ projectDir: aProject, runId: 'not-delivered' })).run.status,
      'completed'
    );
    const seedCalls = modelCalls;
    async function launch() {
      const preparedWorkspaces = new Map();
      for (const [slug, binding] of bindings)
        preparedWorkspaces.set(
          slug,
          await createLocalGuiWorkspace({
            ...binding,
            origin,
            env: {},
            processRole: 'web'
          })
        );
      const app = await startAccountSite({ origin, auth: sessions(), preparedWorkspaces });
      hosts.push(app);
      return app;
    }
    const rootPath = '/api/saved-research';
    const filter = '?q=owner&limit=1';
    let app = await launch();
    let a = await signIn(app, subjects[0]);
    const b = await signIn(app, subjects[1]);
    assert.equal((await send(app, '/saved-research')).status, 401);
    assert.equal((await send(app, rootPath)).status, 401);
    assert.equal((await send(app, rootPath, { cookie: a, method: 'POST', body: {} })).status, 405);
    const workspace = (await send(app, '/api/workspace', { cookie: a })).json;
    assert.ok(workspace.capabilities.includes('owner-saved-research'));
    assert.match((await send(app, '/', { cookie: a })).text, /id="saved-research-link"/);
    assert.match((await send(app, '/saved-research', { cookie: a })).text, /研究成果/);
    const browserAsset = await send(app, '/saved-research.mjs', { cookie: a });
    assert.equal(browserAsset.status, 200);
    assert.match(browserAsset.text, /原报告或原始引用不可用/);
    assert.equal((await send(app, '/saved-research.css', { cookie: a })).status, 200);
    const filtered = await send(app, rootPath + '?q=Blue', { cookie: a });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.json.items.length, 1);
    assert.match(filtered.json.items[0].title, /Blue owner/);
    const ref = filtered.json.items[0].ref;
    assert.equal(filtered.json.items[0].href, '/saved-research#' + ref);
    const route = rootPath + '/' + ref;
    const aliased = await send(app, rootPath + '/unexpected/../' + ref, { cookie: a });
    assert.equal(aliased.status, 400);
    assert.deepEqual(aliased.json, { error: 'ACCOUNT_PATH' });
    const sibling = (await send(app, rootPath, { cookie: b })).json;
    assert.equal(sibling.items.length, 1);
    assert.notEqual(sibling.items[0].ref, ref);
    assert.equal((await send(app, route, { cookie: b })).status, 404);
    const all = (await send(app, rootPath + '?q=owner', { cookie: a })).json;
    assert.equal(all.items.length, 2);
    assert.ok(all.items.every((item) => !item.ref.startsWith('not-delivered~')));
    const first = (await send(app, rootPath + filter, { cookie: a })).json;
    assert.ok(first.nextCursor);
    const nextUrl = rootPath + filter + '&cursor=' + first.nextCursor;
    assert.equal((await send(app, nextUrl, { cookie: b })).status, 404);
    const opened = await send(app, route, { cookie: a });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers['cache-control'], 'no-store');
    assert.equal(opened.json.report.text, own.report.text);
    assert.equal(opened.json.report.sha256, own.report.sha256);
    assert.equal(opened.json.report.revisionId, own.revision.revisionId);
    assert.equal(sha256(opened.json.report.text), own.receipt.sha256);
    assert.equal(opened.json.citations[0].id, own.revision.sources[0].sourceId);
    assert.equal(opened.json.citations[0].sha256, own.revision.sources[0].sha256);
    assert.match(opened.json.citations[0].excerpt, /Synthetic original for Blue owner/);
    assert.strictEqual(Object.hasOwn(opened.json, 'directory'), false);
    await app.close();

    app = await launch();
    a = await signIn(app, subjects[0]);
    assert.deepEqual((await send(app, route, { cookie: a })).json, opened.json);
    const resumed = await send(app, nextUrl, { cookie: a });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json.items.length, 1);
    assert.notEqual(resumed.json.items[0].ref, first.items[0].ref);
    assert.equal(resumed.json.nextCursor, null);
    assert.equal(modelCalls, seedCalls);
    assert.equal(
      (await inspectResearchTask({ projectDir: aProject, runId: 'same-result' })).run.rootUsage
        .model,
      3
    );
    await assert.rejects(access(join(aProject, 'research-workbench')), { code: 'ENOENT' });
    assert.equal((await send(app, route, { cookie: a, method: 'HEAD' })).text, '');

    const query = pg.Client.prototype.query;
    // Reject the Session read once during reference resolution and once while
    // reading the independently verified original. Neither is an absent report.
    for (const faultAt of [1, 2]) {
      let selected = 0;
      const mock = t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
        if (
          typeof sql === 'string' &&
          /SELECT .* FROM runs WHERE run_id=\$1/i.test(sql) &&
          args[0]?.[0] === 'same-result' &&
          ++selected === faultAt
        )
          throw Object.assign(new Error('synthetic private storage error'), { code: 'EIO' });
        return query.call(this, sql, ...args);
      });
      try {
        const failure = await send(app, route, { cookie: a });
        assert.equal(selected, faultAt, 'fault must run at the intended storage read');
        assert.equal(failure.status, 503, 'temporary store fault cannot look missing or gone');
        assert.deepEqual(failure.json, { error: 'SAVED_RESEARCH_UNAVAILABLE' });
        assert.equal(failure.headers['cache-control'], 'no-store');
      } finally {
        mock.mock.restore();
      }
      assert.deepEqual((await send(app, route, { cookie: a })).json, opened.json);
    }
    assert.deepEqual(
      (await send(app, rootPath + '/missing~' + '0'.repeat(64), { cookie: a })).json,
      { error: 'NOT_FOUND' }
    );

    const originalBytes = join(own.directory, 'artifacts', 'objects', own.report.sha256 + '.md');
    await writeFile(originalBytes, 'corrupt synthetic bytes');
    const corrupt = await send(app, route, { cookie: a });
    assert.equal(corrupt.status, 410);
    assert.deepEqual(corrupt.json, { error: 'SAVED_REPORT_UNAVAILABLE' });
    await rm(originalBytes);
    const missing = await send(app, route, { cookie: a });
    assert.equal(missing.status, 410);
    assert.deepEqual(missing.json, { error: 'SAVED_REPORT_UNAVAILABLE' });
    assert.ok(
      (await send(app, rootPath + '?q=Blue', { cookie: a })).json.items.some(
        (item) => item.ref === ref
      )
    );
    assert.equal(modelCalls, seedCalls);
  }
);

function syntheticTablePdf() {
  const stream = [
    [740, [[26, 'PERFORMANCE (%)']]],
    [
      722,
      [
        [142, '2025'],
        [232, '2026']
      ]
    ],
    [
      706,
      [
        [28, 'NAV'],
        [142, '0.32'],
        [232, '0.33']
      ]
    ],
    [
      690,
      [
        [28, 'Benchmark'],
        [142, '1.10'],
        [232, '1.20']
      ]
    ]
  ]
    .flatMap(([y, cells]) =>
      cells.map(([x, text]) => {
        const escaped = text.replace(/[()]/g, '\\$&');
        return `BT /F1 10 Tf 1 0 0 1 ${x} ${y} Tm (${escaped}) Tj ET\n`;
      })
    )
    .join('');
  let pdf = '%PDF-1.4\n';
  const offsets = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`
  ].map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(
    pdf +
      'xref\n0 6\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
      pdf.length +
      '\n%%EOF\n'
  );
}

test(
  'authenticated PDF-cell saved report distinguishes missing retained evidence from source I/O failure',
  { skip: !postgres && 'requires disposable PostgreSQL', timeout: 90_000 },
  async (t) => {
    await assertTestDatabase(postgres);
    const env = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
    const prior = env.map((name) => process.env[name]);
    process.env[env[0]] = 'postgres';
    process.env[env[1]] = postgres;
    await mkdir('test-output', { recursive: true });
    const root = await mkdtemp(resolve('test-output/owner-saved-pdf-'));
    let app;
    t.after(async () => {
      await app?.close();
      await rm(root, { recursive: true, force: true });
      for (let i = 0; i < env.length; i++)
        if (prior[i] === undefined) delete process.env[env[i]];
        else process.env[env[i]] = prior[i];
    });

    const projectDir = join(root, accountProjectBasename(subjects[0]));
    const { projectId } = await createResearchProject({
      directory: projectDir,
      config: {
        schemaVersion: 'research-project@1',
        gateway: { mode: 'fixture', provider: 'fixture', protocol: 'fixture@1', model: 'pdf-cell' },
        capabilities: ['pdf', 'report']
      }
    });
    const file = join(root, 'table.pdf');
    await writeFile(file, syntheticTablePdf());
    const { manifestSha256, pdfSnapshot } = await importProjectSources({
      projectDir,
      files: [file]
    });
    assert.equal(pdfSnapshot.tables[0][0].rows[0].cells[1].text, '0.33');
    const runId = 'saved-pdf-cell';
    await submitResearchTask({
      projectDir,
      runId,
      question: 'Read the exact synthetic NAV cell',
      sourceManifestSha256: manifestSha256
    });
    const call = (name, args) => ({
      kind: 'calls',
      calls: [{ id: name, name, arguments: args }],
      usage: null
    });
    let modelCalls = 0;
    const outcome = await workResearchTask({
      projectDir,
      runId,
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          ++modelCalls;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          if (!results.length) return call('read_pdf_page', { page: 1 });
          const cell = results.find((value) => value?.pdf?.cell);
          if (!cell) return call('read_pdf_cell', { page: 1, table: 1, row: 1, column: 2 });
          assert.equal(cell.pdf.cell.header, '2026');
          if (!results.some((r) => r?.path === 'report.md'))
            return call('save_report', {
              text: 'Synthetic NAV 0.33% [1].',
              sourceIds: [cell.sourceId]
            });
          return { kind: 'final', text: 'Synthetic table report saved.', usage: null };
        }
      }
    });
    assert.equal(outcome.run.status, 'completed', JSON.stringify(outcome.run.snapshot));
    const original = await readResearchReport({ projectDir, runId });
    assert.equal(original.revision.sources[0].pdf.cell.header, '2026');
    const seedCalls = modelCalls;
    const manifestPath = join(projectDir, 'sources', 'manifests', manifestSha256 + '.json');
    const retained = JSON.parse(await fs.readFile(manifestPath));
    const snapshotPath = join(
      projectDir,
      'sources',
      'objects',
      retained.files[0].snapshotSha256 + '.json'
    );
    const pdfPath = join(
      projectDir,
      'sources',
      'objects',
      retained.files[0].originalSha256 + '.pdf'
    );

    // Mount the same read handler behind a real AccountSite with a fixture
    // authenticator. The standard GUI mount only supports a restricted live PDF profile.
    app = await startAccountSite({
      origin,
      auth: sessions(),
      preparedWorkspaces: new Map([
        [
          accountProjectBasename(subjects[0]),
          {
            async handle(req, res) {
              const dto = await readOwnerSavedResearch(req.url, { projectDir, projectId });
              res.writeHead(dto?.status ?? 404, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store'
              });
              res.end(JSON.stringify(dto?.body ?? { error: 'NOT_FOUND' }));
            },
            close() {}
          }
        ]
      ])
    });
    const list = '/api/saved-research';
    assert.equal((await send(app, list)).status, 401);
    const cookie = await signIn(app, subjects[0]);
    const page = await send(app, list, { cookie });
    assert.equal(page.status, 200);
    assert.equal(page.json.items.length, 1);
    const route = list + '/' + page.json.items[0].ref;
    const first = await send(app, route, { cookie });
    assert.equal(first.status, 200);
    assert.equal(first.json.report.text, original.report.text);

    for (const path of [manifestPath, pdfPath, snapshotPath]) {
      // POSIX ENOENT is produced naturally; same bytes are restored after the check.
      await rename(path, path + '.held');
      try {
        const gone = await send(app, route, { cookie });
        assert.equal(gone.status, 410, 'missing retained PDF evidence must be classified as gone');
        assert.deepEqual(gone.json, { error: 'SAVED_REPORT_UNAVAILABLE' });
        await assert.rejects(loadProjectSources({ projectDir, manifestSha256 }), {
          code: 'PROJECT_SOURCE_UNAVAILABLE'
        });
      } finally {
        await rename(path + '.held', path);
      }

      let intercepted = 0;
      const realpath = fs.realpath;
      const mock = t.mock.method(fs, 'realpath', (...args) => {
        if (args[0] === path) {
          intercepted++;
          throw Object.assign(new Error('synthetic source disk read failure'), { code: 'EIO' });
        }
        return realpath(...args);
      });
      syncBuiltinESMExports();
      try {
        const unavailable = await send(app, route, { cookie });
        assert.equal(intercepted, 1, 'inject EIO only in retained source readback');
        assert.equal(unavailable.status, 503);
        assert.deepEqual(unavailable.json, { error: 'SAVED_RESEARCH_UNAVAILABLE' });
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual((await send(app, route, { cookie })).json, first.json);
    }
    assert.equal(modelCalls, seedCalls);
  }
);
