import { open, constants, lstat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { publishImmutable, safeDirectory } from '../storage/files.mts';
import { verifyPortableArtifact, type ArtifactFormat, openArtifactStore } from './store.mts';
import { sha256, validateSource } from './source.mts';
import { normalizeWebUrl } from '../web/policy.mts';
import { webOriginalArtifactId } from './web-source.mts';

const SCHEMA = 'open-etf-recovery-bundle@1';
const MAX = 12 * 1024 * 1024;
// The repository's original-pdf-fixtures@1 text sample. A model/attachment
// cannot mark arbitrary uploaded bytes synthetic to obtain portability.
const publicPdfFixtureSha256 = 'e044fbd56469b1782a312236a8adf76cd776148611dd2322cf57b43695c9ecbf';
const formats = ['markdown', 'pdf', 'csv', 'svg', 'web-original'] as const;
type Wire = Record<string, unknown>;
type Member = { id: string; format: ArtifactFormat; sha256: string; base64: string };
type PublicCitation = {
  reference: string;
  url: string;
  page: number;
  sha256: string;
  text: string;
};
type VerifyRequest = { bundle: string; manifest: string; revision: string; artifact?: string };
type ExportRequest = {
  projectDir: string;
  runId: string;
  conversationId?: string;
  messageId?: string;
  reviewSha256: string;
  revision: string;
  out: string;
};
function fail(code = 'RECOVERY_BUNDLE_INVALID'): never {
  throw Object.assign(new Error(code), { code });
}
function object(value: unknown): value is Wire {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function exact(value: unknown, fields: string[]): value is Wire {
  return (
    object(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
const digest = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 64 && /^[a-f0-9]+$/.test(v);
const runIdentity = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 200 &&
  /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(v) &&
  v.trim() === v;
const bytes = (v: unknown) => Buffer.from(JSON.stringify(v) + '\n');
const acceptRevision = (v: unknown): v is string =>
  typeof v === 'string' &&
  ['revision:sha256:', 'publication:'].some(
    (prefix) => v.startsWith(prefix) && digest(v.slice(prefix.length))
  );
const version = (v: unknown) => v === 1 || v === 2 || v === 3;
function publicUrl(url: unknown): url is string {
  try {
    return typeof url === 'string' && !url.includes('?') && normalizeWebUrl(url) === url;
  } catch {
    return false;
  }
}
function validatedPublicSource(raw: unknown) {
  const s = validateSource(raw);
  if (
    !exact(raw, [
      'sourceId',
      'documentId',
      'name',
      'version',
      'page',
      'text',
      'sha256',
      'mediaType',
      ...(s.web ? ['web'] : []),
      ...(s.pdf ? ['pdf'] : [])
    ])
  )
    return fail('RECOVERY_PUBLIC_SOURCE_REQUIRED');
  if (s.web && !s.pdf && publicUrl(s.web.requestedUrl) && publicUrl(s.web.finalUrl)) return s;
  // A local PDF is not public evidence by default. Only the fixture adapter's
  // typed synthetic PDF is admitted here, never a user-uploaded local original.
  if (s.pdf?.originalSha256 === publicPdfFixtureSha256 && !s.pdf.cell && !s.web) return s;
  return fail('RECOVERY_PUBLIC_SOURCE_REQUIRED');
}
function verifiedRevision(raw: unknown, expected: string) {
  if (!exact(raw, ['schemaVersion', 'reportId', 'attachmentIds', 'sources', 'revisionId']))
    return fail();
  const { schemaVersion, reportId, attachmentIds, sources, revisionId } = raw;
  const scope = { schemaVersion, reportId, attachmentIds, sources };
  if (
    schemaVersion !== 'open-etf-artifact-revision@1' ||
    typeof reportId !== 'string' ||
    !Array.isArray(attachmentIds) ||
    attachmentIds.length > 16 ||
    new Set(attachmentIds).size !== attachmentIds.length ||
    attachmentIds.includes(reportId) ||
    !Array.isArray(sources) ||
    !sources.length ||
    sources.length > 64 ||
    revisionId !== expected ||
    'revision:sha256:' + sha256(JSON.stringify(scope)) !== expected
  )
    return fail('RECOVERY_IDENTITY_MISMATCH');
  const originals = sources.map(validatedPublicSource);
  if (new Set(originals.map((s) => s.sourceId)).size !== originals.length) fail();
  return { reportId, attachmentIds, originals };
}
function member(raw: unknown) {
  if (!exact(raw, ['id', 'format', 'sha256', 'base64'])) return fail();
  if (
    typeof raw.id !== 'string' ||
    !digest(raw.sha256) ||
    typeof raw.base64 !== 'string' ||
    raw.base64.length > 3 * 1024 * 1024 ||
    !formats.some((format) => format === raw.format)
  )
    return fail();
  const content = Buffer.from(raw.base64, 'base64');
  if (content.toString('base64') !== raw.base64 || sha256(content) !== raw.sha256)
    fail('RECOVERY_CONTENT_MISMATCH');
  const format = raw.format as (typeof formats)[number];
  const descriptor = verifyPortableArtifact(raw.id, format, content);
  return { descriptor, content, base64: raw.base64 };
}
function markerSet(text: string) {
  return new Set([...text.matchAll(/\[\[((?:WEB|PDF):[^\]\r\n]+)\]\]/g)].map((m) => m[1]));
}
function validCitations(raw: unknown, text: string): PublicCitation[] {
  if (!Array.isArray(raw) || raw.length > 8) return fail();
  const refs = markerSet(text);
  const seen = new Set<string>();
  const citations = raw.map((citation: unknown): PublicCitation => {
    if (
      !exact(citation, ['reference', 'url', 'page', 'sha256', 'text']) ||
      typeof citation.reference !== 'string' ||
      !/^WEB:[a-f0-9]{64}:[1-9][0-9]{0,3}$/.test(citation.reference) ||
      !publicUrl(citation.url) ||
      typeof citation.page !== 'number' ||
      !Number.isSafeInteger(citation.page) ||
      citation.page < 1 ||
      Number(citation.reference.split(':')[2]) !== citation.page ||
      typeof citation.text !== 'string' ||
      !citation.text ||
      Buffer.byteLength(citation.text) > 131072 ||
      !digest(citation.sha256) ||
      sha256(citation.text) !== citation.sha256 ||
      !refs.has(citation.reference) ||
      seen.has(citation.reference)
    )
      return fail('RECOVERY_CITATIONS_UNVERIFIED');
    seen.add(citation.reference);
    return {
      reference: citation.reference,
      url: citation.url,
      page: citation.page,
      sha256: citation.sha256,
      text: citation.text
    };
  });
  if (seen.size !== refs.size) fail('RECOVERY_CITATIONS_UNVERIFIED');
  return citations;
}
function inspect(raw: unknown, expectedRevision: string) {
  if (
    !exact(raw, [
      'schemaVersion',
      'kind',
      'runId',
      'revisionId',
      'publicationRevision',
      'body',
      'revision',
      'artifacts',
      'citations'
    ]) ||
    raw.schemaVersion !== SCHEMA ||
    !runIdentity(raw.runId) ||
    raw.revisionId !== expectedRevision ||
    !acceptRevision(raw.revisionId) ||
    !version(raw.publicationRevision) ||
    !exact(raw.body, ['text', 'sha256']) ||
    typeof raw.body.text !== 'string' ||
    !raw.body.text.trim() ||
    Buffer.byteLength(raw.body.text) > 1024 * 1024 ||
    !raw.body.text.isWellFormed() ||
    !digest(raw.body.sha256) ||
    sha256(raw.body.text) !== raw.body.sha256 ||
    !Array.isArray(raw.artifacts) ||
    raw.artifacts.length > 17
  )
    return fail('RECOVERY_IDENTITY_MISMATCH');

  const artifactItems = raw.artifacts.map(member);
  const artifacts = new Map(artifactItems.map((a) => [a.descriptor.artifactId, a]));
  if (artifacts.size !== artifactItems.length) fail('RECOVERY_IDENTITY_MISMATCH');
  if (raw.kind === 'artifact-report') {
    const revision = verifiedRevision(raw.revision, expectedRevision);
    const report = artifacts.get(revision.reportId);
    const expected = [revision.reportId, ...revision.attachmentIds];
    if (
      !report ||
      report.descriptor.format !== 'markdown' ||
      !report.content.equals(Buffer.from(raw.body.text)) ||
      artifacts.size !== expected.length ||
      expected.some((id) => !artifacts.has(id)) ||
      !Array.isArray(raw.citations) ||
      raw.citations.length
    )
      return fail('RECOVERY_CONTENT_MISMATCH');
    const originalIds = new Set<string>();
    for (const source of revision.originals) {
      const id = source.web ? webOriginalArtifactId(source.web) : source.pdf!.originalArtifactId;
      const item = artifacts.get(id);
      const proof = source.web ?? source.pdf!;
      if (
        !item ||
        item.descriptor.format !== (source.web ? 'web-original' : 'pdf') ||
        item.descriptor.sha256 !== proof.originalSha256 ||
        item.content.length !== proof.originalBytes
      )
        return fail('RECOVERY_CONTENT_MISMATCH');
      originalIds.add(id);
    }
    // CSV/SVG can be report-authored; binary originals must resolve a citation.
    for (const a of artifacts.values()) {
      if (
        a.descriptor.artifactId !== revision.reportId &&
        !['csv', 'svg'].includes(a.descriptor.format) &&
        !originalIds.has(a.descriptor.artifactId)
      )
        fail('RECOVERY_ATTACHMENT_UNSUPPORTED');
    }
    return { body: raw.body, citations: revision.originals, artifacts };
  }
  if (
    raw.kind !== 'daily-publication' ||
    expectedRevision !== 'publication:' + raw.body.sha256 ||
    raw.revision !== null ||
    artifacts.size
  )
    return fail('RECOVERY_IDENTITY_MISMATCH');
  return { body: raw.body, citations: validCitations(raw.citations, raw.body.text), artifacts };
}

async function boundedRead(path: string) {
  await safeDirectory(dirname(path));
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX) return fail();
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX) return fail();
    const data = Buffer.alloc(st.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await fh.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== st.size) return fail();
    return data.subarray(0, offset);
  } finally {
    await fh.close();
  }
}
export async function recoverReport({ bundle, manifest, revision, artifact }: VerifyRequest) {
  if (!digest(manifest) || !acceptRevision(revision))
    return fail('RECOVERY_AUTHORIZATION_REQUIRED');
  const data = await boundedRead(resolve(bundle));
  const hash = sha256(data);
  if (hash !== manifest) return fail('RECOVERY_CONTENT_MISMATCH');
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  if (!data.equals(bytes(raw))) return fail();
  const view = inspect(raw, revision);
  const item = artifact ? view.artifacts.get(artifact) : undefined;
  if (artifact && !item) return fail('RECOVERY_ATTACHMENT_UNAVAILABLE');
  return {
    verified: true,
    manifestSha256: hash,
    revisionId: revision,
    runId: (raw as Wire).runId,
    publicationRevision: (raw as Wire).publicationRevision,
    revision: view.artifacts.size ? (raw as Wire).revision : null,
    body: view.body,
    citations: view.citations,
    artifacts: [...view.artifacts.values()].map(({ descriptor: a }) => ({
      id: a.artifactId,
      format: a.format,
      sha256: a.sha256,
      bytes: a.bytes
    })),
    ...(item ? { artifact: { id: item.descriptor.artifactId, base64: item.base64 } } : {})
  };
}

export async function exportRecoveryBundle(req: ExportRequest) {
  const { projectDir, runId, conversationId, messageId } = req;
  if (!acceptRevision(req.revision) || !digest(req.reviewSha256) || !runIdentity(runId))
    return fail('RECOVERY_AUTHORIZATION_REQUIRED');
  const { inspectResearchTask, readResearchOutput } =
    await import('../research-project/project.mts');
  const { definition, run } = await inspectResearchTask({ projectDir, runId });
  if (
    !run ||
    run.runId !== runId ||
    run.rootId !== runId ||
    run.parentRunId !== null ||
    run.status !== 'completed' ||
    Object.hasOwn(definition.config, 'documentProtection') ||
    Object.hasOwn(run.definition.config, 'documentProtection') ||
    definition.memoryMode === 'selected'
  )
    return fail('RECOVERY_COMPLETED_PUBLIC_RESULT_REQUIRED');

  const out: unknown = await readResearchOutput({ projectDir, runId });
  if (
    !object(out) ||
    out.runId !== runId ||
    out.publicationStatus !== 'published' ||
    !object(out.publication) ||
    !object(out.publication.receipt) ||
    out.publication.receipt.runId !== runId ||
    out.publication.receipt.rootId !== runId ||
    !version(out.publication.receipt.revision)
  )
    return fail('RECOVERY_COMPLETED_PUBLIC_RESULT_REQUIRED');
  let payload;
  const head = {
    schemaVersion: SCHEMA,
    runId,
    revisionId: req.revision,
    publicationRevision: out.publication.receipt.revision
  };
  if (conversationId !== undefined || messageId !== undefined) {
    if (
      !conversationId ||
      !messageId ||
      out.kind !== 'published-answer' ||
      out.reportStatus !== 'not-created'
    )
      return fail('RECOVERY_IDENTITY_MISMATCH');
    const { readConversationBody, readConversationMessage, readConversationSources } =
      await import('../conversation/service.mts');
    const { dailyBriefLabel } = await import('../conversation/daily-context.mts');
    const selected = { projectDir, conversationId, messageId };
    const message = await readConversationMessage(selected);
    if (
      !message.input.dailyResearch ||
      !dailyBriefLabel(message.input.text) ||
      message.output.runId !== runId
    )
      return fail('RECOVERY_IDENTITY_MISMATCH');
    const body = await readConversationBody(selected);
    if (
      !body.body ||
      body.status !== 'completed' ||
      body.body.revision !== head.publicationRevision ||
      body.body.sha256 !== req.reviewSha256 ||
      req.revision !== 'publication:' + body.body.sha256
    )
      return fail('RECOVERY_IDENTITY_MISMATCH');
    const citations: PublicCitation[] = [];
    const refs = markerSet(body.body.text);
    if (refs.size) {
      const sources = await readConversationSources(selected);
      for (const row of sources.view?.readSources ?? []) {
        if (!row.cited || !row.citationRef || row.kind !== 'web-original-excerpt') continue;
        citations.push({
          reference: row.citationRef,
          url: row.url,
          page: row.page,
          sha256: row.sha256,
          text: row.text
        });
      }
    }
    payload = {
      ...head,
      kind: 'daily-publication',
      body: { text: body.body.text, sha256: body.body.sha256 },
      revision: null,
      artifacts: [],
      citations
    };
  } else {
    if (
      out.kind !== 'report' ||
      !object(out.report) ||
      !object(out.receipt) ||
      out.receipt.revisionId !== req.revision ||
      out.report.sha256 !== req.reviewSha256 ||
      typeof out.report.text !== 'string'
    )
      return fail('RECOVERY_IDENTITY_MISMATCH');
    const revision = verifiedRevision(out.revision, req.revision);
    const store = await openArtifactStore({ directory: run.directory, readOnly: true });
    const artifacts: Member[] = [];
    for (const id of [revision.reportId, ...revision.attachmentIds]) {
      const a = await store.read(id);
      artifacts.push({
        id: a.artifactId,
        format: a.format,
        sha256: a.sha256,
        base64: a.bytes.toString('base64')
      });
    }
    payload = {
      ...head,
      kind: 'artifact-report',
      body: { text: out.report.text, sha256: out.report.sha256 },
      revision: out.revision,
      artifacts,
      citations: []
    };
  }
  inspect(payload, req.revision);
  const data = bytes(payload);
  if (data.length > MAX) fail('RECOVERY_BUNDLE_LIMIT');
  const target = resolve(req.out),
    directory = await safeDirectory(dirname(target));
  await publishImmutable(directory, basename(target), data);
  return { schemaVersion: SCHEMA, manifestSha256: sha256(data), revisionId: req.revision };
}
