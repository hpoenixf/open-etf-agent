import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { safeDirectory, publishImmutable } from '../storage/files.mts';
import { createPortfolioLedger } from './store.mts';
import { readFundPdf, reviewFundPdf, type Statement } from './fund-pdf.mts';
import { UPLOADED_PDF_LIMITS } from '../pdf/parse-limits.mts';

async function body(req: IncomingMessage, max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Error('LIMIT');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function localBook(directory: string) {
  if (!isAbsolute(directory) || !process.getuid) throw Error('PRIVATE_DIRECTORY');
  const context = Object.freeze({});
  const ownerId = 'local-os:' + process.getuid(),
    workspaceId = 'portfolio-local';
  const ledger = createPortfolioLedger({
    directory,
    ownerId,
    workspaceId,
    authorize: (c) =>
      c === context ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  return { ledger, context };
}
async function save(directory: string, view: ReturnType<typeof reviewFundPdf>, accepted: unknown) {
  const { checked, revision, audit } = view;
  if (!checked || !revision || accepted !== revision) throw Error('STALE');
  const { ledger, context } = localBook(directory);
  const draft = await ledger.prepare(context, checked.input);
  if (!('versionId' in draft)) throw Error();
  let versionId: string, duplicate: boolean;
  if (!('draftId' in draft)) {
    versionId = draft.versionId;
    duplicate = true;
  } else {
    const request = { draftId: draft.draftId, inputSha256: checked.inputSha256 };
    const reviewed = await ledger.review(context, {
      ...request,
      acknowledge: checked.anomalies.map((a) => a.id)
    });
    if (!('reviewSha256' in reviewed) || !reviewed.reviewSha256) throw Error();
    const receipt = await ledger.confirm(context, {
      ...request,
      reviewSha256: reviewed.reviewSha256
    });
    if (receipt.status !== 'confirmed' || !receipt.version) throw Error();
    versionId = receipt.version.versionId;
    duplicate = receipt.duplicate;
  }
  const record = JSON.stringify({ versionId, revision, ...audit });
  const name = 'fund-pdf-' + revision + '.json';
  const file = join(directory, name);
  let retained = false;
  try {
    await publishImmutable(directory, name, record);
    retained = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      try {
        const st = await lstat(file);
        retained =
          st.isFile() &&
          (st.mode & 0o077) === 0 &&
          st.size === Buffer.byteLength(record) &&
          (await readFile(file, 'utf8')) === record;
      } catch {
        /* The confirmed ledger entry remains authoritative. */
      }
    }
  }
  return { versionId, duplicate, retained };
}

// One in-memory review for the OS owner. The fragment is never an HTTP URL parameter.
export async function openFundPdfReview(directory: string) {
  if (!isAbsolute(directory) || !process.getuid) throw Error();
  const st = await lstat(await safeDirectory(directory));
  if (st.uid !== process.getuid() || (st.mode & 0o077) !== 0) throw Error();
  const key = randomBytes(32).toString('hex');
  const html = await readFile(new URL('./fund-pdf.html', import.meta.url));
  const script = await readFile(new URL('./fund-pdf-page.mjs', import.meta.url));
  let origin = '',
    busy = false,
    selected: Statement | undefined,
    reviewed: string | null = null,
    expired = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    if (expired || 'http://' + req.headers.host !== origin) return send(403, { error: 'DENIED' });
    if (req.method === 'GET' && (req.url === '/' || req.url === '/review.mjs')) {
      const page = req.url === '/';
      res.writeHead(200, {
        'content-type': page ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8'
      });
      res.end(page ? html : script);
      return;
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers.authorization !== 'Bearer ' + key
    )
      return send(403, { error: 'DENIED' });
    if (busy) return send(409, { error: 'BUSY' });
    busy = true;
    try {
      if (req.url === '/cancel') {
        selected = undefined;
        reviewed = null;
        return send(200, { cancelled: true });
      }
      if (req.url === '/pdf' && req.headers['content-type'] === 'application/pdf') {
        selected = undefined;
        reviewed = null;
        selected = await readFundPdf(await body(req, UPLOADED_PDF_LIMITS.bytes));
        return send(200, selected);
      }
      if (!selected || req.headers['content-type'] !== 'application/json') throw Error('STALE');
      const input = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await body(req, 512 * 1024))
      );
      if (expired) throw Error('STALE');
      if (req.url === '/review') {
        reviewed = null;
        const { checked, revision, ...result } = reviewFundPdf(selected, input);
        reviewed = revision;
        return send(200, { ...result, revision, anomalies: checked?.anomalies ?? [] });
      }
      if (
        req.url === '/confirm' &&
        reviewed &&
        input.revision === reviewed &&
        input.acknowledge === true
      ) {
        const accepted = reviewed;
        reviewed = null;
        const answer = await save(directory, reviewFundPdf(selected, input.edits), accepted);
        selected = undefined;
        return send(200, answer);
      }
      throw Error('STALE');
    } catch (error) {
      const failure = error instanceof Error ? error.message : '';
      const code = failure.startsWith('PDF_LIMIT_') ? 'LIMIT' : failure;
      send(400, {
        error: [
          'PDF_ENCRYPTED',
          'SCAN',
          'DATE',
          'LAYOUT',
          'COLUMNS',
          'PAGE',
          'TOTAL',
          'LIMIT',
          'STALE'
        ].includes(code)
          ? code
          : 'CHECK_INPUT'
      });
    } finally {
      busy = false;
    }
  });
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  origin = 'http://127.0.0.1:' + address.port;
  function close() {
    expired = true;
    selected = undefined;
    reviewed = null;
    clearTimeout(timer);
    server.close();
  }
  const timer = setTimeout(close, 15 * 60 * 1000);
  return { origin, key, close };
}
