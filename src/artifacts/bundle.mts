import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from '../source.mjs';
import { publishImmutable, safeDirectory } from '../storage-files.mjs';

import type { ReportReceipt } from './report.mts';
import type { StoredSource } from './result-store.mts';

type Request = { projectDir: string; runId: string };
type PublishedReport = {
  kind: 'report';
  publicationStatus: 'published';
  runId: string;
  receipt: ReportReceipt;
  report: { text: string; artifactId: string };
  revision: { revisionId: string; sources: readonly StoredSource[] };
  publication: { receipt: { revision: number } };
};
type Call = { id: string; name: string; arguments: { text?: unknown; sourceIds?: unknown } };
type HistoryMessage = {
  role: string;
  callId?: string;
  calls?: readonly Call[];
  result?: { effective?: Call; status: string; dispatched: boolean; value?: unknown };
};
type Run = {
  rootId: string;
  parentRunId: string | null;
  snapshot: { messages: readonly HistoryMessage[] };
};
type Definition = {
  config: { documentProtection?: unknown };
  projectId: string;
  sourceManifestSha256?: string;
};
type CatalogDocument = {
  id: string;
  web?: { projectId: string; finalUrl: string; retrievedAt: string };
  version: string;
  pages: readonly string[];
};
type Member = keyof typeof memberLimits;
type FileName = Exclude<Member, 'manifest.json'>;
type BundleOptions = { directory: string; expectedManifest?: string };
type ReportVersion = { artifactRevision: string; publicationRevision: number };
type RecoveryOptions = {
  directory: string;
  expectedManifest: string;
  expectedVersion: ReportVersion;
};
type ManifestCandidate = {
  schemaVersion?: unknown;
  reportVersion?: ReportVersion;
  files?: Partial<Record<FileName, { bytes: unknown; sha256: unknown }>>;
  checksum?: unknown;
};
export type ReportBundleReceipt = { schemaVersion: typeof schemaVersion; manifestSha256: string };

const schemaVersion = 'offline-report-bundle@1';
const memberLimits = {
  'report.md': 256 * 1024,
  'citations.json': 256 * 1024,
  'manifest.json': 4096
};
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const validHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function reportBody(view: PublishedReport, run: Run) {
  const { receipt, report, revision } = view;
  const messages = run.snapshot.messages;
  const operations = messages.filter((m) => m.role === 'tool' && m.callId === receipt.operationId);
  const [entry] = operations;
  const declared = messages.flatMap((m) => m.calls ?? []).find((c) => c.id === receipt.operationId);
  const call = entry?.result?.effective ?? declared;
  const body = call?.arguments?.text;
  if (
    operations.length !== 1 ||
    entry.result?.status !== 'succeeded' ||
    entry.result.dispatched !== true ||
    !isDeepStrictEqual(entry.result.value, receipt) ||
    call?.id !== receipt.operationId ||
    call.name !== 'save_report' ||
    typeof body !== 'string' ||
    !body ||
    !isDeepStrictEqual(
      call.arguments.sourceIds,
      revision.sources.map((s) => s.sourceId)
    ) ||
    !report.text.startsWith(body + '\n\n## Acquired sources\n') ||
    sha256(report.text) !== receipt.sha256 ||
    report.artifactId !== receipt.artifactId ||
    revision.revisionId !== receipt.revisionId
  ) {
    fail('REPORT_BODY_IDENTITY_UNAVAILABLE');
  }
  return Buffer.from(body);
}

async function publicCitationIndex({
  projectDir,
  definition,
  revision
}: {
  projectDir: string;
  definition: Definition;
  revision: PublishedReport['revision'];
}) {
  const sources = revision.sources;
  const publicCitations = [];
  if (sources.some((s) => s.web) && definition.sourceManifestSha256) {
    const [{ loadProjectSources }, { normalizeWebUrl }] = await Promise.all([
      import('../project-sources.mjs'),
      import('../web-policy.mjs')
    ]);
    // Bind the stored report's public references to the original admitted Web
    // catalog. Local documents, raw excerpts and transport records stay local.
    const { catalog }: { catalog?: { documents: readonly CatalogDocument[] } | null } =
      await loadProjectSources({
        projectDir,
        manifestSha256: definition.sourceManifestSha256
      });
    for (const [index, source] of sources.entries()) {
      if (!source.web || source.web.finalUrl.includes('?')) continue;
      const doc = catalog?.documents.find((d) => d.id === source.documentId);
      if (
        !doc?.web ||
        doc.web.projectId !== definition.projectId ||
        !isDeepStrictEqual(doc.web, source.web) ||
        doc.version !== source.version ||
        doc.pages[source.page - 1] !== source.text ||
        normalizeWebUrl(doc.web.finalUrl) !== doc.web.finalUrl
      )
        continue;
      publicCitations.push({
        number: index + 1,
        url: doc.web.finalUrl,
        retrievedAt: doc.web.retrievedAt,
        location: { page: null, section: null, extractionChunk: source.page }
      });
    }
  }
  return { publicCitations, omittedCitations: sources.length - publicCitations.length };
}

function isPublished(view: {
  kind?: unknown;
  publicationStatus?: unknown;
}): view is PublishedReport {
  return view.kind === 'report' && view.publicationStatus === 'published';
}
export async function exportReportBundle({
  projectDir,
  runId,
  directory
}: Request & { directory: string }): Promise<ReportBundleReceipt> {
  const { readResearchOutput, inspectResearchTask } = await import('../research-project.mjs');
  const output: unknown = await readResearchOutput({ projectDir, runId });
  // The project reader validates the full output. Only a published report is an exportable view.
  const view = output as PublishedReport | { kind?: unknown; publicationStatus?: unknown };
  if (!isPublished(view)) fail('PUBLISHED_REPORT_REQUIRED');
  const task: unknown = await inspectResearchTask({ projectDir, runId });
  const { definition, run } = task as { definition: Definition; run: Run | null };
  if (
    definition.config.documentProtection ||
    run?.rootId !== view.runId ||
    run.parentRunId !== null
  )
    fail('PUBLISHED_REPORT_REQUIRED');
  const report = reportBody(view, run);
  const citations = json(
    await publicCitationIndex({ projectDir, definition, revision: view.revision })
  );
  const payload = {
    schemaVersion,
    reportVersion: {
      artifactRevision: view.revision.revisionId,
      publicationRevision: view.publication.receipt.revision
    },
    files: {
      'report.md': { bytes: report.length, sha256: sha256(report) },
      'citations.json': { bytes: citations.length, sha256: sha256(citations) }
    }
  };
  const manifest = json({ ...payload, checksum: sha256(json(payload)) });
  directory = resolve(directory);
  await safeDirectory(dirname(directory));
  await mkdir(directory, { mode: 0o700 });
  await publishImmutable(directory, 'report.md', report);
  await publishImmutable(directory, 'citations.json', citations);
  await publishImmutable(directory, 'manifest.json', manifest);
  return { schemaVersion, manifestSha256: sha256(manifest) };
}

async function readMember(directory: string, name: Member) {
  const limit = memberLimits[name];
  const path = join(directory, name);
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > limit) fail('INVALID_BUNDLE_MEMBER');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) fail('INVALID_BUNDLE_MEMBER');
    const buffer = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) fail('INVALID_BUNDLE_MEMBER');
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function readVerifiedBundle({ directory, expectedManifest }: BundleOptions) {
  directory = await safeDirectory(directory);
  const entries = (await readdir(directory)).sort();
  if (!isDeepStrictEqual(entries, Object.keys(memberLimits).sort())) fail('INVALID_BUNDLE_FILES');
  const bytes = await readMember(directory, 'manifest.json');
  const manifestSha256 = sha256(bytes);
  if (expectedManifest !== undefined && expectedManifest !== manifestSha256)
    fail('MANIFEST_CHECKSUM_MISMATCH');
  const manifest: ManifestCandidate = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  );
  const { schemaVersion: version, reportVersion, files, checksum } = manifest;
  const payload = { schemaVersion: version, reportVersion, files };
  if (
    version !== schemaVersion ||
    !validVersion(reportVersion) ||
    checksum !== sha256(json(payload)) ||
    !bytes.equals(json({ ...payload, checksum })) ||
    !files ||
    !isDeepStrictEqual(Object.keys(files).sort(), ['citations.json', 'report.md'])
  ) {
    fail('INVALID_BUNDLE_MANIFEST');
  }
  const contents: Record<FileName, Buffer> = {
    'report.md': Buffer.alloc(0),
    'citations.json': Buffer.alloc(0)
  };
  for (const name of ['report.md', 'citations.json'] as const) {
    const data = await readMember(directory, name);
    const file = files[name];
    if (
      !file ||
      !validHash(file.sha256) ||
      file.sha256 !== sha256(data) ||
      file.bytes !== data.length
    )
      fail('BUNDLE_CHECKSUM_MISMATCH');
    contents[name] = data;
  }
  return { manifestSha256, reportVersion, contents };
}

export async function verifyReportBundle(
  options: BundleOptions
): Promise<ReportBundleReceipt & { verified: true }> {
  const { manifestSha256 } = await readVerifiedBundle(options);
  return { schemaVersion, manifestSha256, verified: true };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function keys(value: unknown, names: string[]): value is Record<string, unknown> {
  return record(value) && isDeepStrictEqual(Object.keys(value).sort(), names);
}
function validVersion(value: unknown): value is ReportVersion {
  return (
    record(value) &&
    typeof value.artifactRevision === 'string' &&
    /^revision:sha256:[a-f0-9]{64}$/.test(value.artifactRevision) &&
    (value.publicationRevision === 1 ||
      value.publicationRevision === 2 ||
      value.publicationRevision === 3)
  );
}
function decode(bytes: Buffer) {
  // A leading BOM in the authored body is content, not a removable marker.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}
function citationReadback(bytes: Buffer) {
  try {
    const value: unknown = JSON.parse(decode(bytes));
    if (
      !keys(value, ['omittedCitations', 'publicCitations']) ||
      !Array.isArray(value.publicCitations) ||
      typeof value.omittedCitations !== 'number' ||
      !Number.isSafeInteger(value.omittedCitations) ||
      value.omittedCitations < 0 ||
      value.publicCitations.length + value.omittedCitations > 64 ||
      !bytes.equals(json(value))
    )
      fail('INVALID_BUNDLE_CITATIONS');
    const bound = value.omittedCitations + value.publicCitations.length;
    let last = 0;
    const publicCitations = value.publicCitations.map((entry: unknown) => {
      if (
        !keys(entry, ['location', 'number', 'retrievedAt', 'url']) ||
        typeof entry.number !== 'number' ||
        !Number.isSafeInteger(entry.number) ||
        entry.number <= last ||
        entry.number > bound ||
        typeof entry.url !== 'string' ||
        /[?#]/.test(entry.url) ||
        typeof entry.retrievedAt !== 'string' ||
        new Date(entry.retrievedAt).toISOString() !== entry.retrievedAt ||
        !keys(entry.location, ['extractionChunk', 'page', 'section']) ||
        entry.location.page !== null ||
        entry.location.section !== null ||
        typeof entry.location.extractionChunk !== 'number' ||
        !Number.isSafeInteger(entry.location.extractionChunk) ||
        entry.location.extractionChunk < 1
      )
        fail('INVALID_BUNDLE_CITATIONS');
      const url = new URL(entry.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.href !== entry.url)
        fail('INVALID_BUNDLE_CITATIONS');
      last = entry.number;
      return {
        number: entry.number,
        url: entry.url,
        retrievedAt: entry.retrievedAt,
        location: { page: null, section: null, extractionChunk: entry.location.extractionChunk }
      };
    });
    return { publicCitations, omittedCitations: value.omittedCitations };
  } catch {
    fail('INVALID_BUNDLE_CITATIONS');
  }
}

// The trusted manifest detects replacement of the entire bundle. Revisions
// select a saved report without disclosing/admitting an executable Run.
export async function readReportBundle({
  directory,
  expectedManifest,
  expectedVersion
}: RecoveryOptions) {
  if (
    !validHash(expectedManifest) ||
    !keys(expectedVersion, ['artifactRevision', 'publicationRevision']) ||
    !validVersion(expectedVersion)
  )
    fail('BUNDLE_RECOVERY_IDENTITY_REQUIRED');
  const { manifestSha256, reportVersion, contents } = await readVerifiedBundle({
    directory,
    expectedManifest
  });
  if (
    reportVersion.artifactRevision !== expectedVersion.artifactRevision ||
    reportVersion.publicationRevision !== expectedVersion.publicationRevision
  )
    fail('BUNDLE_REPORT_IDENTITY_MISMATCH');
  // Present the exact verified buffer, not a second open after validation.
  const bytes = contents['report.md'];
  let text: string;
  try {
    text = decode(bytes);
  } catch {
    fail('INVALID_BUNDLE_MEMBER');
  }
  return {
    schemaVersion,
    manifestSha256,
    verified: true as const,
    reportVersion: {
      artifactRevision: reportVersion.artifactRevision,
      publicationRevision: reportVersion.publicationRevision
    },
    report: {
      kind: 'authored-report-body' as const,
      text,
      sha256: sha256(bytes),
      bytes: bytes.length
    },
    citations: citationReadback(contents['citations.json']),
    attachments: { status: 'not-in-bundle-format' as const }
  };
}
