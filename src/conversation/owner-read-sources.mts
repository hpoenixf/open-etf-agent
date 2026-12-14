type Fields = Record<string, unknown>;
type OwnerCall = { id: string; name: string; arguments: unknown };
type OwnerMessage = {
  role: string;
  calls?: readonly OwnerCall[] | null;
  callId?: string;
  result?: {
    callId?: string;
    status?: string;
    dispatched?: boolean;
    effective?: unknown;
    original?: unknown;
    value?: Fields | null;
  };
};
type OwnerRun = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  snapshot?: {
    phase?: string;
    proposal?: { kind?: string } | null;
    messages?: readonly OwnerMessage[];
  };
};
type Definition = {
  runId: string;
  projectId: string;
  sourceManifestSha256?: string | null;
  config?: { ownerConnectivity?: { web?: boolean; linkedPdf?: boolean } };
  ownerLinkedPdfRevision?: string;
  ownerWebExcerptRevision?: string;
  ownerEvidenceReadRevision?: string;
};
type Publication = {
  receipt?: { runId?: string; rootId?: string } | null;
  content?: { text?: string } | null;
};
type OwnerRead = {
  projectDir: string;
  definition: Definition;
  run?: OwnerRun | null;
  publication?: Publication | null;
};
type Availability = 'available' | 'none' | 'partial' | 'unavailable';
type SourceRow = {
  id: string;
  kind: string;
  url: string;
  retrievedAt: string;
  page: number;
  pages: number;
  text: string;
  sha256: string;
  originalSha256?: string;
  citationRef?: string;
  cited?: boolean;
  cell?: unknown;
  readOutcome?: unknown;
};
type Candidate = { call: OwnerCall; value: Fields };
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  openOwnerWeb,
  OWNER_LINKED_PDF_REVISION,
  OWNER_LINKED_PDF_LOCAL_MISS,
  OWNER_LINKED_PDF_CELLS,
  OWNER_LINKED_PDF_INDEXED_CELLS,
  OWNER_WEB_PAGE,
  OWNER_WEB_CONTINUE,
  OWNER_WEB_LINKED_PDF,
  OWNER_WEB_EXCERPTS,
  OWNER_WEB_EXCERPTS_LOCAL_MISS,
  OWNER_WEB_EXCERPTS_URL_MISS,
  OWNER_WEB_EXCERPTS_REDIRECT_MISS
} from '../gui-host/owner-web.mts';
import { LINKED_PDF_LIMITS } from '../pdf/parse-limits.mts';
import { publicPdfNavigationQuery } from '../web/public-pdf-navigation.mts';
import { normalizeWebUrl } from '../web/policy.mts';
import { WEB_TEXT_MAX_PAGES, WEB_TEXT_PAGE_BYTES } from '../artifacts/web-text-pages.mts';
import { ORIGINAL_READ_OUTCOME, pairedOriginalReads } from '../web/original-read-outcome.mts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const isHash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isCallId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 200 &&
  !/[\u0000-\u001f]/.test(value);
const originalTool = (name: unknown) =>
  name === OWNER_WEB_PAGE || name === OWNER_WEB_CONTINUE || name === OWNER_WEB_LINKED_PDF;
const maxMessages = 512,
  maxCalls = 512,
  maxChecks = 8,
  maxRows = 4,
  maxBytes = 262144;

const webRef = (value: Fields) => `WEB:${value.manifestSha256}:${value.page}`;
function readRow(
  { projectId, runId }: { projectId: string; runId: string },
  value: Fields,
  markers: ReadonlySet<string>
): SourceRow | null {
  const { url, retrievedAt, page, pages, text, textSha256, manifestSha256, originalSha256 } = value;
  if (
    typeof url !== 'string' ||
    normalizeWebUrl(url) !== url ||
    url.includes('?') ||
    typeof retrievedAt !== 'string' ||
    new Date(retrievedAt).toISOString() !== retrievedAt ||
    !integer(page) ||
    !integer(pages) ||
    page < 1 ||
    pages < page ||
    pages > WEB_TEXT_MAX_PAGES ||
    typeof text !== 'string' ||
    !text ||
    !text.isWellFormed() ||
    Buffer.byteLength(text) > WEB_TEXT_PAGE_BYTES ||
    !isHash(textSha256) ||
    !isHash(manifestSha256) ||
    !isHash(originalSha256) ||
    digest(text) !== textSha256
  )
    return null;
  return {
    id:
      'source-' +
      digest(JSON.stringify([projectId, runId, manifestSha256, originalSha256, page, textSha256])),
    kind: 'web-original-excerpt',
    url,
    retrievedAt,
    page,
    pages,
    text,
    sha256: textSha256,
    ...(markers.has(webRef(value)) ? { citationRef: webRef(value), cited: true } : {})
  };
}

function readPdfRow(
  value: Fields,
  markers: ReadonlySet<string>,
  { cell = false } = {}
): SourceRow | null {
  const { url, retrievedAt, page, pages, text, sha256, originalSha256, sourceRef } = value;
  if (
    typeof url !== 'string' ||
    normalizeWebUrl(url) !== url ||
    (url.includes('?') && !publicPdfNavigationQuery(new URL(url))) ||
    typeof retrievedAt !== 'string' ||
    new Date(retrievedAt).toISOString() !== retrievedAt ||
    !integer(page) ||
    !integer(pages) ||
    page < 1 ||
    page > pages ||
    pages > LINKED_PDF_LIMITS.pages ||
    typeof text !== 'string' ||
    !text.trim() ||
    !text.isWellFormed() ||
    Buffer.byteLength(text) > 65536 ||
    !isHash(sha256) ||
    !isHash(originalSha256) ||
    digest(text) !== sha256 ||
    typeof sourceRef !== 'string' ||
    !(cell ? /^web-pdf-cell:sha256:[a-f0-9]{64}$/ : /^web-pdf-page:sha256:[a-f0-9]{64}$/).test(
      sourceRef
    )
  )
    return null;
  const cellValue = value.cell;
  if (
    cell &&
    (!record(cellValue) ||
      cellValue.schemaVersion !== 'pdf-table-cell@1' ||
      !['table', 'row', 'column'].every((key) => {
        const cellCoordinate = cellValue[key];
        return integer(cellCoordinate) && cellCoordinate > 0;
      }) ||
      !['caption', 'rowLabel', 'header', 'unit'].every((key) => {
        const label = cellValue[key];
        return typeof label === 'string' && label.length <= 150;
      }))
  )
    return null;
  return {
    id: sourceRef,
    kind: cell ? 'web-pdf-original-cell@1' : 'web-pdf-original-page',
    url,
    retrievedAt,
    page,
    pages,
    text,
    sha256,
    originalSha256,
    cited: markers.has(sourceRef),
    ...(cell ? { cell: cellValue } : {})
  };
}
// Exact owner Root snapshot only. Native consumed tool results are not the
// model's working context, a search preview, or statements in the answer.
// verifyResult reopens immutable local receipts/bytes; no execute is called.
export async function readOwnerWebSources({ projectDir, definition, run, publication }: OwnerRead) {
  const output = (availability: Availability, readSources: SourceRow[] = []) => ({
    availability,
    readSources
  });
  if (
    !run ||
    definition.runId !== run.runId ||
    run.rootId !== run.runId ||
    run.parentRunId !== null ||
    publication?.receipt?.runId !== run.runId ||
    publication.receipt.rootId !== run.rootId
  )
    return output('unavailable');
  if (
    definition.sourceManifestSha256 !== null ||
    definition.config?.ownerConnectivity?.web !== true
  )
    return output('none');
  const { messages, phase, proposal } = run.snapshot ?? {};
  if (
    (phase !== 'terminal' && !(phase === 'proposal-sealed' && proposal?.kind === 'final')) ||
    !Array.isArray(messages) ||
    messages.length > maxMessages
  )
    return output('unavailable');

  const linkedPdf =
    [
      OWNER_LINKED_PDF_REVISION,
      OWNER_LINKED_PDF_LOCAL_MISS,
      OWNER_LINKED_PDF_CELLS,
      OWNER_LINKED_PDF_INDEXED_CELLS
    ].includes(definition.ownerLinkedPdfRevision ?? '') &&
    definition.config.ownerConnectivity.linkedPdf === true;
  const withCells =
    linkedPdf &&
    [OWNER_LINKED_PDF_CELLS, OWNER_LINKED_PDF_INDEXED_CELLS].includes(
      definition.ownerLinkedPdfRevision ?? ''
    );
  const canonicalBody = publication.content?.text ?? '';
  const markers = new Set(
    linkedPdf
      ? [...canonicalBody.matchAll(/\[\[PDF:(web-pdf-(?:page|cell):sha256:[a-f0-9]{64})\]\]/g)]
          .map((match) => match[1])
          .filter((ref) => withCells || ref.startsWith('web-pdf-page:'))
      : []
  );
  const webMarkers = new Set(
    [...canonicalBody.matchAll(/\[\[(WEB:[a-f0-9]{64}:[1-9][0-9]{0,3})\]\]/g)].map(
      (match) => match[1]
    )
  );
  const used = new Set<unknown>(),
    replyIds = new Set<unknown>(),
    duplicates = new Set<unknown>(),
    candidates: Candidate[] = [];
  let count = 0,
    omitted = false;
  const observe = (set: Set<unknown>, id: unknown) => {
    if (set.has(id)) duplicates.add(id);
    set.add(id);
  };
  for (let i = 0; i < messages.length; i++) {
    const group: OwnerMessage = messages[i];
    if (group?.role === 'tool') {
      observe(replyIds, group.callId);
      continue;
    }
    if (group?.role !== 'assistant' || !Array.isArray(group.calls)) continue;
    count += group.calls.length;
    if (count > maxCalls) return output('unavailable');
    for (const [offset, call] of (group.calls as readonly OwnerCall[]).entries()) {
      observe(used, call?.id);
      if (!originalTool(call?.name)) continue;
      const reply: OwnerMessage | undefined = messages[i + 1 + offset],
        result = reply?.result;
      if (
        !isCallId(call.id) ||
        reply?.role !== 'tool' ||
        reply.callId !== call.id ||
        result?.callId !== call.id
      ) {
        omitted = true;
        continue;
      }
      if (result.status !== 'succeeded' || result.dispatched !== true) continue;
      if (
        (result.effective && !isDeepStrictEqual(result.effective, call)) ||
        (result.original && !isDeepStrictEqual(result.original, call))
      ) {
        omitted = true;
        continue;
      }
      if (
        result.value?.kind === 'public-web-continuation-unavailable@1' ||
        result.value?.kind === 'public-web-page-unavailable@1'
      )
        continue;
      if (
        linkedPdf &&
        call.name === OWNER_WEB_LINKED_PDF &&
        (result.value?.status === 'unavailable' ||
          (withCells && result.value?.kind === 'web-pdf-original-tables@1'))
      )
        continue;
      if (
        !record(result.value) ||
        typeof result.value.kind !== 'string' ||
        ![
          'public-web-page@1',
          'public-web-page@2',
          ...(linkedPdf ? ['web-pdf-original-page'] : []),
          ...(withCells ? ['web-pdf-original-cell@1'] : [])
        ].includes(result.value?.kind)
      ) {
        omitted = true;
        continue;
      }
      candidates.push({ call, value: result.value });
    }
  }
  const deny = () => {
    throw new Error('OWNER_SOURCE_READ_ONLY');
  };
  const tools = openOwnerWeb({
    profile: { web: true, ...(linkedPdf ? { linkedPdf: true } : {}) },
    projectDir,
    projectId: definition.projectId,
    runId: run.runId,
    excerptRevision: definition.ownerWebExcerptRevision,
    linkedPdfRevision: definition.ownerLinkedPdfRevision,
    evidenceReadRevision: definition.ownerEvidenceReadRevision,
    searchSettings: undefined,
    readRun: async () => run,
    transport: { acquire: deny, searchFetch: deny, fetchPdf: deny }
  });
  const verifiedMarkers = new Set<string>(),
    verifiedWebMarkers = new Set<string>();
  const withExcerpts = [
    OWNER_WEB_EXCERPTS,
    OWNER_WEB_EXCERPTS_LOCAL_MISS,
    OWNER_WEB_EXCERPTS_URL_MISS,
    OWNER_WEB_EXCERPTS_REDIRECT_MISS
  ].includes(definition.ownerWebExcerptRevision ?? '');
  // Retained-row limits prioritize explicitly cited pages over uncited reading.
  const cited = (value: Fields) =>
    (typeof value.sourceRef === 'string' && markers.has(value.sourceRef)) ||
    webMarkers.has(webRef(value));
  if (markers.size || webMarkers.size)
    candidates.sort((a, b) => Number(cited(b.value)) - Number(cited(a.value)));
  const ids = new Set<string>(),
    readSources: SourceRow[] = [];
  let bytes = 0,
    checks = 0;
  for (const { call, value } of candidates) {
    const isPdf = call.name === OWNER_WEB_LINKED_PDF && linkedPdf;
    const cell = isPdf && withCells && value.kind === 'web-pdf-original-cell@1';
    if (
      duplicates.has(call.id) ||
      (!cell &&
        value.kind !==
          (isPdf
            ? 'web-pdf-original-page'
            : withExcerpts
              ? 'public-web-page@2'
              : 'public-web-page@1'))
    ) {
      omitted = true;
      continue;
    }
    let row;
    try {
      row = isPdf
        ? readPdfRow(value, markers, { cell })
        : readRow({ projectId: definition.projectId, runId: run.runId }, value, webMarkers);
    } catch {
      omitted = true;
      continue;
    }
    if (!row) {
      omitted = true;
      continue;
    }
    if (definition.ownerEvidenceReadRevision === ORIGINAL_READ_OUTCOME)
      row.readOutcome = value.readOutcome;
    const { id } = row;
    if (ids.has(id)) continue;
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (readSources.length >= maxRows || bytes + size > maxBytes || checks >= maxChecks) {
      omitted = true;
      continue;
    }
    checks++;
    try {
      const tool = tools.find((entry) => entry.name === call.name);
      if (!tool) {
        omitted = true;
        continue;
      }
      await tool.verifyResult(value, { call });
    } catch {
      omitted = true;
      continue;
    }
    if (isPdf && row.cited) verifiedMarkers.add(row.id);
    if (!isPdf && row.cited && row.citationRef !== undefined)
      verifiedWebMarkers.add(row.citationRef);
    ids.add(id);
    readSources.push(row);
    bytes += size;
  }
  if (verifiedMarkers.size !== markers.size || verifiedWebMarkers.size !== webMarkers.size)
    omitted = true;
  return output(
    omitted
      ? readSources.length
        ? 'partial'
        : 'unavailable'
      : readSources.length
        ? 'available'
        : 'none',
    readSources
  );
}

// Original references require verified, paired reads. Plain answer links
// remain navigation, even where the same URL also has a verified marker.
export async function readOriginalEvidence({
  projectDir,
  definition,
  run,
  publication
}: OwnerRead & { run: OwnerRun; publication: { content: { text: string } } }) {
  const verified = await readOwnerWebSources({ projectDir, definition, run, publication });
  const sources = verified.readSources
    .filter((row) => row.cited === true)
    .map((row) => {
      if (!record(row.readOutcome)) throw new Error('OWNER_SOURCE_OUTCOME_UNAVAILABLE');
      return {
        reference: row.citationRef ?? 'PDF:' + row.id,
        url: row.url,
        classification: 'original-read',
        status: row.readOutcome.status,
        coverage: row.readOutcome.coverage
      };
    });
  const count = { verified: 0, partial: 0, 'temporary-failure': 0, 'rule-blocked': 0 };
  for (const { value } of pairedOriginalReads(run.snapshot?.messages ?? [])) {
    const status = value.readOutcome.status;
    if (Object.hasOwn(count, status)) count[status as keyof typeof count]++;
  }
  const links = new Set<string>();
  for (const match of publication.content.text.matchAll(/https:\/\/[^\s<>\[\](){}"`\\]+/gu)) {
    try {
      const link = match[0].replace(/[.,;:!?，。；：！？]+$/u, '');
      const url = normalizeWebUrl(link);
      if (links.size < 24) links.add(url);
    } catch {
      /* Ineligible URL text has no citation metadata. */
    }
  }
  return {
    schemaVersion: ORIGINAL_READ_OUTCOME,
    availability: verified.availability,
    counts: count,
    citations: [...sources, ...[...links].map((url) => ({ url, classification: 'link-only' }))]
  };
}
