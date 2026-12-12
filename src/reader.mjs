import { createServer } from 'node:http';
import { openArtifactStore } from './artifacts.mjs';
import { DOCUMENT_REVOCATION_PROFILE } from './source.mjs';
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const artifact = /^\/artifacts\/(artifact:sha256:[a-f0-9]{64})$/;
const metadata = /^\/metadata\/(artifact:sha256:[a-f0-9]{64})$/;
const revision = /^\/revisions\/(revision:sha256:[a-f0-9]{64})$/;
const source = /^\/sources\/(revision:sha256:[a-f0-9]{64})\/(0|[1-9][0-9]?)$/;
export async function startReader({
  directory,
  port = 0,
  protectedContext,
  readAnswer,
  readOutput
}) {
  if (
    readOutput !== undefined &&
    (typeof readOutput !== 'function' || protectedContext !== undefined || readAnswer !== undefined)
  )
    throw new Error('Invalid output Reader context');
  if (
    readAnswer !== undefined &&
    (typeof readAnswer !== 'function' || protectedContext !== undefined)
  )
    throw new Error('Invalid answer Reader context');
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid reader port');
  let protection, protectedRead;
  if (protectedContext !== undefined) {
    if (
      !protectedContext ||
      Object.keys(protectedContext).sort().join(',') !== 'runId,store' ||
      protectedContext.store?.schemaVersion !== 4 ||
      typeof protectedContext.store.readProtectedOutput !== 'function' ||
      typeof protectedContext.store.listProtectedOutputs !== 'function'
    )
      throw new Error('Protected Reader context required');
    const { store, runId } = protectedContext;
    const methods = ['inspect', 'protectedOutput', 'readProtectedOutput', 'listProtectedOutputs'];
    const native = methods.every((name) => typeof store[name + 'Async'] === 'function');
    protectedRead = (name, ...args) => store[native ? name + 'Async' : name](runId, ...args);
    const state = await protectedRead('inspect');
    if (state.directory !== directory || state.rootId !== state.runId || state.parentRunId !== null)
      throw new Error('Protected Reader root mismatch');
    protection = {
      profile: DOCUMENT_REVOCATION_PROFILE,
      ...state.definition.config.documentProtection,
      rootId: state.rootId,
      runId: state.runId
    };
  }
  let store =
    readAnswer || readOutput
      ? null
      : await openArtifactStore({ directory, readOnly: true, protection });
  let origin;
  async function current(request) {
    const output = await protectedRead('protectedOutput');
    if (!output) throw new Error('Protected output unavailable');
    const proof = await store.protectedOutputProof(output.reportReceipt);
    await store.verifyProtection();
    return protectedRead('readProtectedOutput', request, proof);
  }
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    const headers = {
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store'
    };
    const send = (status, bytes = Buffer.alloc(0), extra = {}) => {
      res.writeHead(status, { ...headers, 'Content-Length': bytes.length, ...extra });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    };
    if (
      req.headers.host !== origin.slice('http://'.length) ||
      (req.headers.origin && req.headers.origin !== origin)
    ) {
      send(403);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      send(405, Buffer.alloc(0), { Allow: 'GET, HEAD' });
      return;
    }
    try {
      if (protection) await store.verifyProtection();
      if (
        (readAnswer || readOutput) &&
        (req.url === '/' || req.url === '/answer' || req.url === '/output')
      ) {
        const view = await (readOutput ?? readAnswer)();
        if (readOutput && view.kind === 'report') {
          if (view.directory !== directory || typeof view.report?.text !== 'string')
            throw new Error('Report view changed');
          store ??= await openArtifactStore({ directory, readOnly: true });
          const revision = await store.readRevision(view.revision.revisionId),
            record = await store.read(revision.reportId);
          if (
            revision.reportId !== view.report.artifactId ||
            record.sha256 !== view.report.sha256 ||
            record.bytes.toString('utf8') !== view.report.text
          )
            throw new Error('Report bytes changed');
          if (req.url === '/answer') {
            send(404);
            return;
          }
          if (req.url === '/output') {
            send(200, Buffer.from(JSON.stringify(view) + '\n'), {
              'Content-Type': 'application/json; charset=utf-8'
            });
            return;
          }
          const revisions = await store.listRevisions();
          const html =
            '<!doctype html><html><head><meta charset="utf-8"><title>Saved report</title></head><body><h1>已保存报告</h1><p>Run: ' +
            escape(view.status) +
            ' / ' +
            escape(view.code) +
            '</p><p role="status">' +
            escape(view.deliveryWarning) +
            '</p><p>报告正文与原始引用保留；模型结论的语义质量未核验。刷新页面不会调用模型。</p><pre>' +
            escape(record.bytes.toString('utf8')) +
            '</pre><h2>下载与原始工件</h2><ul>' +
            revisions
              .map(
                (r) =>
                  '<li><a href="/revisions/' +
                  r.revisionId +
                  '">' +
                  r.revisionId +
                  '</a> <a href="/artifacts/' +
                  r.reportId +
                  '">download report</a></li>'
              )
              .join('') +
            '</ul><a href="/output">Output JSON</a></body></html>';
          send(200, Buffer.from(html), { 'Content-Type': 'text/html; charset=utf-8' });
          return;
        }
        if (
          !['degraded-answer', 'published-answer'].includes(view.kind) ||
          view.publicationStatus !== 'published' ||
          view.directory !== directory
        )
          throw new Error('Answer view changed');
        if (req.url === '/answer' || req.url === '/output') {
          send(200, Buffer.from(JSON.stringify(view) + '\n'), {
            'Content-Type': 'application/json; charset=utf-8'
          });
          return;
        }
        const a = view.answer;
        const html =
          '<!doctype html><html><head><meta charset="utf-8"><title>Published answer</title></head><body><h1>已发布回答</h1><p role="status">' +
          escape(view.deliveryWarning) +
          '</p><p>' +
          escape(a.warning) +
          '</p><p>Run: ' +
          escape(view.status) +
          ' / ' +
          escape(view.code) +
          '; publication: published; Report: ' +
          escape(view.reportStatus) +
          '</p><pre>' +
          escape(a.text) +
          '</pre><h2>引用核验（发布时核验）</h2><p>' +
          escape(
            a.markerAudit && !a.markerAudit.complete
              ? '引用标记较多，仅列出前 512 种；全部未核验标记数：' + a.markerAudit.unverified
              : ''
          ) +
          '</p><ul>' +
          a.citations
            .map(
              (c) =>
                '<li>' +
                escape(
                  c.marker + ' ' + c.sourceId + ' — ' + c.status + (c.reason ? ': ' + c.reason : '')
                ) +
                (c.source ? '<pre>' + escape(c.source.text) + '</pre>' : '') +
                '</li>'
            )
            .join('') +
          a.markers
            .filter((m) => m.status === 'unverified')
            .map((m) => '<li>' + escape(m.marker + ' — unverified: ' + m.reason) + '</li>')
            .join('') +
          '</ul><h2>已登记计算（不验证回答语义）</h2><pre>' +
          escape(JSON.stringify(a.calculations, null, 2)) +
          '</pre><a href="/answer">Answer JSON</a></body></html>';
        send(200, Buffer.from(html), { 'Content-Type': 'text/html; charset=utf-8' });
        return;
      }
      store ??= await openArtifactStore({ directory, readOnly: true, protection });
      if (req.url === '/') {
        const revisions = protection
          ? await protectedRead('listProtectedOutputs')
          : await store.listRevisions();
        const html =
          '<!doctype html><html><head><title>Local report reader</title></head><body><h1>Immutable report artifacts</h1><p>Downloads only. Refresh does not run a model.</p><ul>' +
          revisions
            .map(
              (r) =>
                '<li><a href="/revisions/' +
                r.revisionId +
                '">' +
                r.revisionId +
                '</a> <a href="/artifacts/' +
                r.reportId +
                '">download report</a></li>'
            )
            .join('') +
          '</ul></body></html>';
        send(200, Buffer.from(html), { 'Content-Type': 'text/html; charset=utf-8' });
        return;
      }
      let match;
      if ((match = artifact.exec(req.url))) {
        const meta = protection ? await current({ kind: 'metadata', artifactId: match[1] }) : null;
        const record = protection
          ? {
              ...meta,
              bytes: await current({
                kind: meta.format === 'csv' ? 'attachment' : 'report',
                artifactId: match[1]
              })
            }
          : await store.read(match[1]);
        send(200, record.bytes, {
          'Content-Type': record.mediaType,
          'Content-Disposition':
            'attachment; filename="artifact-' +
            record.sha256 +
            '.' +
            {
              'web-original': 'bin',
              markdown: 'md',
              html: 'html',
              csv: 'csv',
              svg: 'svg',
              pdf: 'pdf'
            }[record.format] +
            '"',
          ETag: '"' + record.sha256 + '"'
        });
        return;
      }
      if ((match = metadata.exec(req.url))) {
        const value = protection
          ? await current({ kind: 'metadata', artifactId: match[1] })
          : await store.read(match[1]);
        const { bytes, ...record } = value;
        send(
          200,
          Buffer.from(
            JSON.stringify({ ...record, bytes: protection ? bytes : bytes.length }) + '\n'
          ),
          { 'Content-Type': 'application/json; charset=utf-8' }
        );
        return;
      }
      if ((match = revision.exec(req.url))) {
        send(
          200,
          Buffer.from(
            JSON.stringify(
              protection
                ? await current({ kind: 'revision', revisionId: match[1] })
                : await store.readRevision(match[1])
            ) + '\n'
          ),
          { 'Content-Type': 'application/json; charset=utf-8' }
        );
        return;
      }
      if ((match = source.exec(req.url))) {
        const r = protection ? null : await store.readRevision(match[1]);
        const s = protection
          ? await current({ kind: 'source', revisionId: match[1], index: Number(match[2]) })
          : r.sources[Number(match[2])];
        if (!s) {
          send(404);
          return;
        }
        send(200, Buffer.from(s.text), {
          'Content-Type': s.mediaType,
          ETag: '"' + s.sha256 + '"',
          'Content-Disposition': 'attachment; filename="source.txt"'
        });
        return;
      }
      send(404);
    } catch {
      send(404);
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', fail);
      ok();
    });
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  let closing;
  return {
    origin,
    async close() {
      if (!closing) {
        closing = new Promise((ok, fail) => server.close((error) => (error ? fail(error) : ok())));
        server.closeAllConnections();
      }
      return closing;
    }
  };
}
