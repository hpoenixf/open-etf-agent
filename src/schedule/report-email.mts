// Delivery only: no scheduler, model, deployment credential, SMTP or vendor client.
import { dailyBriefLabel } from '../conversation/daily-context.mts';
import { dailyBriefMarkdown } from '../gui/markdown.mts';
import { renderFullDailyDigestHtml } from './daily-digest-render.mts';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage/files.mts';

type Dictionary = Record<string, unknown>;
const recordValue = (input: unknown): input is Dictionary =>
  typeof input === 'object' && input !== null && !Array.isArray(input);
const codeOf = (error: unknown) => (recordValue(error) ? error.code : undefined);
type MaybePromise<T> = T | Promise<T>;
export type VerifiedDestination = {
  address: string;
  version: string;
  enabled: boolean;
  verified: boolean;
};
export type MailPayload = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  idempotencyKey: string;
};
export type TransportOutcome =
  { status: 'not-dispatched' | 'unknown' } | { status: 'accepted'; receiptId: string };
export type Transport = (payload: MailPayload) => MaybePromise<TransportOutcome>;
export type WatchSelector = { projectDir: string; watchId: string; date: string };
type Input = {
  projectDir: string;
  conversationId: string;
  messageId: string;
  runId: string | null;
};
type PartReader = (input: Input) => MaybePromise<unknown>;
type HookInput = Input &
  WatchSelector & { scheduledAt: string; briefLabel?: string; signal?: AbortSignal };
type MailHookOptions = {
  resolveConfirmedDestination: (
    selector: WatchSelector
  ) => MaybePromise<VerifiedDestination | null | undefined>;
  transport: Transport;
  fullReportOrigin?: string;
  readPublishedParts?: PartReader;
};
type WatchSlot = { ownerOrigin: string; date: string; scheduledAt: string; briefLabel?: string };
type ReportBinding = {
  conversationId: string;
  messageId: string;
  runId: string;
  revisionId: string;
  sha256: string;
};
type Intent = {
  schema: typeof PURPOSE;
  occurrenceKey: string;
  bindingHash: string;
  idempotencyKey: string;
};
type State = {
  status: 'not-started' | TransportOutcome['status'];
  attempts: number;
  canRetry?: boolean;
  receiptId?: string;
  intent?: Intent;
};
type Occurrence = { directory: string; occurrenceId: string };
type Delivery = Occurrence & {
  reportRef: ReportBinding;
  originalReportRef?: ReportBinding;
  destination: VerifiedDestination;
  readCompletedReport: (ref: ReportBinding) => MaybePromise<unknown>;
  transport: Transport;
  retryNotDispatched?: boolean;
  recheckDestination?: () => MaybePromise<VerifiedDestination | null | undefined>;
  fullReport?: WatchSlot;
};

const PURPOSE = 'scheduled-research-email@1';
const MAX_ATTEMPTS = 2;
const SUBJECT = 'Scheduled research report';
export const WATCH_FULL_EMAIL_TEMPLATE = 'watch-full-report@1';
function watchOrigin(origin: unknown) {
  if (typeof origin !== 'string') fail('WATCH_FULL_EMAIL_ORIGIN');
  let url;
  try {
    url = new URL(origin);
  } catch {
    fail('WATCH_FULL_EMAIL_ORIGIN');
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    fail('WATCH_FULL_EMAIL_ORIGIN');
  return origin;
}
export function prepareFullWatchEmail({
  recipient,
  origin
}: {
  recipient: VerifiedDestination;
  origin: unknown;
}) {
  const target = destinationBinding(recipient);
  return {
    ownerOrigin: watchOrigin(origin),
    destination: Object.freeze({
      ...recipient,
      version:
        'watch-full-' + hash(JSON.stringify([target.version, WATCH_FULL_EMAIL_TEMPLATE, origin]))
    })
  };
}
function fullReportDetails(
  { ownerOrigin, date, scheduledAt, briefLabel }: WatchSlot,
  ref: ReportBinding
) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(scheduledAt)) ||
    !/^daily-w[a-f0-9]{24}-\d{4}$/.test(ref.conversationId) ||
    ref.messageId !== 'day-' + date
  )
    fail('WATCH_FULL_EMAIL_SLOT');
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(Date.parse(scheduledAt));
  const f = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  if (f.year + '-' + f.month + '-' + f.day !== date) fail('WATCH_FULL_EMAIL_SLOT');
  const time = f.hour + ':' + f.minute;
  const label = briefLabel === '早报' || briefLabel === '晚报' ? briefLabel : '定时研究';
  const subject = label + ' · ' + date + ' ' + time + '（北京时间）';
  const link = watchOrigin(ownerOrigin) + '/#' + ref.conversationId + '~' + ref.messageId;
  return { label, subject, link };
}
function fullEnvelope(
  { subject, label, link }: ReturnType<typeof fullReportDetails>,
  body: string
) {
  const html = renderFullDailyDigestHtml({
    subject,
    intro: '完整报告',
    rows: [{ label, detail: '按计划时段留存的原始正文。', link, body }],
    footer: '原报告链接需要工作台登录。'
  });
  return { subject, text: body, html };
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const token = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.length <= max && /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value);
const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function reportBinding(value: unknown): ReportBinding {
  if (
    !recordValue(value) ||
    !token(value.conversationId) ||
    !token(value.messageId) ||
    !token(value.runId) ||
    !token(value.revisionId) ||
    !digest(value.sha256)
  )
    fail('EMAIL_REPORT_IDENTITY_REQUIRED');
  const { conversationId, messageId, runId, revisionId, sha256 } = value;
  return { conversationId, messageId, runId, revisionId, sha256 };
}
function destinationBinding(value: unknown) {
  if (
    !recordValue(value) ||
    value?.enabled !== true ||
    value.verified !== true ||
    !token(value.version) ||
    typeof value.address !== 'string' ||
    value.address.length > 254 ||
    !/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value.address)
  )
    fail('EMAIL_DESTINATION_NOT_ENABLED');
  return { address: value.address, version: value.version };
}
function occurrenceKey(id: unknown) {
  if (!token(id)) fail('EMAIL_OCCURRENCE_REQUIRED');
  return hash(JSON.stringify([PURPOSE, id]));
}
async function read(directory: string, name: string): Promise<Dictionary | null> {
  let file;
  try {
    file = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    const info = await file.stat();
    if (!info.isFile() || info.size > 16384) fail('EMAIL_LEDGER_UNSAFE');
    const record: unknown = JSON.parse(await file.readFile('utf8'));
    if (!recordValue(record)) fail('EMAIL_LEDGER_CHANGED');
    const { integrity, ...body } = record;
    if (integrity !== hash(JSON.stringify(body))) fail('EMAIL_LEDGER_CHANGED');
    return body;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  } finally {
    await file?.close();
  }
}
async function record(directory: string, name: string, value: object) {
  try {
    await publishImmutable(
      directory,
      name,
      Buffer.from(JSON.stringify({ ...value, integrity: hash(JSON.stringify(value)) }))
    );
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  }
}
function matches(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function locate(
  directory: string,
  occurrenceId: string,
  create: true
): Promise<{ key: string; path: string }>;
function locate(
  directory: string,
  occurrenceId: string,
  create: false
): Promise<{ key: string; path: string | null }>;
async function locate(directory: string, occurrenceId: string, create: boolean) {
  const key = occurrenceKey(occurrenceId),
    path = join(directory, key);
  if (create) return { key, path: await ensureSafeDirectory(path) };
  try {
    return { key, path: await safeDirectory(path) };
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { key, path: null };
    throw error;
  }
}
function isIntent(value: Dictionary, key: string): value is Intent {
  return (
    value.schema === PURPOSE &&
    value.occurrenceKey === key &&
    digest(value.bindingHash) &&
    digest(value.idempotencyKey)
  );
}
async function journal(path: string | null, key: string): Promise<State> {
  if (!path) return { status: 'not-started', attempts: 0 };
  const intent = await read(path, 'intent.json');
  if (!intent) return { status: 'not-started', attempts: 0 };
  if (!isIntent(intent, key)) fail('EMAIL_LEDGER_CHANGED');
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const claim = await read(path, `attempt-${n}.json`);
    if (!claim)
      return {
        status: n === 1 ? 'not-started' : 'not-dispatched',
        attempts: n - 1,
        canRetry: n > 1,
        intent
      };
    if (
      claim.number !== n ||
      !token(claim.generation) ||
      claim.idempotencyKey !== intent.idempotencyKey
    )
      fail('EMAIL_LEDGER_CHANGED');
    const last = await read(path, `settlement-${n}.json`);
    // An unresolved claim may still be in flight or have survived a crash.
    // Neither observation permits another POST.
    if (!last) return { status: 'unknown', attempts: n, intent };
    if (
      last.generation !== claim.generation ||
      (last.status !== 'accepted' && last.status !== 'not-dispatched' && last.status !== 'unknown')
    )
      fail('EMAIL_LEDGER_CHANGED');
    if (last.status === 'accepted') {
      if (!token(last.receiptId)) fail('EMAIL_LEDGER_CHANGED');
      return { status: last.status, attempts: n, receiptId: last.receiptId, intent };
    }
    if (last.status === 'unknown') return { status: last.status, attempts: n, intent };
  }
  return { status: 'not-dispatched', attempts: MAX_ATTEMPTS, canRetry: false, intent };
}
function publicView({ status, attempts, canRetry, receiptId }: State) {
  return {
    status,
    attempts,
    ...(canRetry === undefined ? {} : { canRetry }),
    ...(receiptId === undefined ? {} : { receiptId })
  };
}
export async function inspectScheduledEmailDelivery({ directory, occurrenceId }: Occurrence) {
  const { key, path } = await locate(directory, occurrenceId, false);
  return publicView(await journal(path, key));
}

function emailIntent(
  key: string,
  target: ReturnType<typeof destinationBinding>,
  ref: ReportBinding,
  template: ReturnType<typeof fullReportDetails> | null,
  fullReport?: WatchSlot
): Intent {
  const bindingHash = hash(
    JSON.stringify([
      PURPOSE,
      key,
      target.address,
      target.version,
      ref,
      template?.subject ?? SUBJECT,
      ...(fullReport
        ? [WATCH_FULL_EMAIL_TEMPLATE, fullReport.ownerOrigin, fullReport.scheduledAt]
        : [])
    ])
  );
  const idempotencyKey = hash(JSON.stringify([PURPOSE, key, bindingHash]));
  return { schema: PURPOSE, occurrenceKey: key, bindingHash, idempotencyKey };
}

// The trusted caller resolves destination from the *confirmed schedule revision*
// and supplies fresh owner verification. Never call with browser-controlled To.
export async function deliverScheduledReportEmail({
  directory,
  occurrenceId,
  reportRef,
  originalReportRef,
  destination,
  readCompletedReport,
  transport,
  retryNotDispatched = false,
  recheckDestination,
  fullReport
}: Delivery) {
  const key = occurrenceKey(occurrenceId),
    target = destinationBinding(destination),
    ref = reportBinding(reportRef);
  const previous = await locate(directory, occurrenceId, false);
  const view = await journal(previous.path, key);
  // Existing per-watch receipts keep the exact legacy binding. On the native
  // full path the date, slot and template are trusted frozen inputs, not a new occurrence.
  const template = fullReport ? fullReportDetails(fullReport, ref) : null;
  const intent = emailIntent(key, target, ref, template, fullReport);
  const { idempotencyKey } = intent;
  if (view.intent && !matches(view.intent, intent)) {
    // Historical briefs were sent with the original body binding. Recognize a
    // matching closed receipt without rewriting it or sending different bytes.
    const original = originalReportRef && reportBinding(originalReportRef);
    if (
      original &&
      original.conversationId === ref.conversationId &&
      original.messageId === ref.messageId &&
      original.runId === ref.runId &&
      matches(view.intent, emailIntent(key, target, original, template, fullReport)) &&
      (view.status === 'accepted' ||
        view.status === 'unknown' ||
        (view.status === 'not-dispatched' && !(view.canRetry && retryNotDispatched)))
    )
      return publicView(view);
    fail('EMAIL_OCCURRENCE_BINDING_CHANGED');
  }
  if (
    view.status !== 'not-started' &&
    !(view.status === 'not-dispatched' && view.canRetry && retryNotDispatched === true)
  )
    return publicView(view);
  if (
    typeof transport !== 'function' ||
    typeof readCompletedReport !== 'function' ||
    (recheckDestination !== undefined && typeof recheckDestination !== 'function')
  )
    fail('EMAIL_TRANSPORT_NOT_CONFIGURED');
  const verified = await readCompletedReport(ref);
  if (
    !recordValue(verified) ||
    verified.status !== 'completed' ||
    !matches(reportBinding(verified), ref) ||
    typeof verified.text !== 'string' ||
    !verified.text.trim() ||
    Buffer.byteLength(verified.text) > 128000 ||
    Buffer.from(verified.text).toString('utf8') !== verified.text ||
    hash(verified.text) !== ref.sha256
  )
    fail('EMAIL_REPORT_NOT_VERIFIED');
  const payload = template
    ? fullEnvelope(template, verified.text)
    : { subject: SUBJECT, text: verified.text };
  const { path } = await locate(directory, occurrenceId, true);
  if (
    !(await record(path, 'intent.json', intent)) &&
    !matches(await read(path, 'intent.json'), intent)
  )
    fail('EMAIL_OCCURRENCE_BINDING_CHANGED');
  const fresh = await journal(path, key);
  if (fresh.attempts !== view.attempts || fresh.status !== view.status) return publicView(fresh);
  const attempt = fresh.attempts + 1,
    generation = randomUUID();
  if (
    !(await record(path, `attempt-${attempt}.json`, {
      number: attempt,
      idempotencyKey,
      generation
    }))
  )
    return publicView(await journal(path, key));
  let settlement: TransportOutcome & { generation: string } = { generation, status: 'unknown' };
  let enabled = true;
  if (recheckDestination) {
    try {
      enabled = matches(destinationBinding(await recheckDestination()), target);
    } catch {
      enabled = false;
    }
  }
  if (!enabled) settlement = { generation, status: 'not-dispatched' };
  else
    try {
      const outcome = await transport({ to: target.address, ...payload, idempotencyKey });
      if (outcome?.status === 'accepted' && token(outcome.receiptId))
        settlement = { generation, status: 'accepted', receiptId: outcome.receiptId };
      // Only the trusted transport can assert there was definitively no dispatch.
      else if (outcome?.status === 'not-dispatched')
        settlement = { generation, status: 'not-dispatched' };
    } catch {
      /* A thrown network or adapter error does not prove non-dispatch. */
    }
  if (!(await record(path, `settlement-${attempt}.json`, settlement)))
    fail('EMAIL_SETTLEMENT_CONFLICT');
  return publicView(await journal(path, key));
}

// Optional projection for Open's unchanged, read-only Conversation owner.
// The checked lookup derives Run identity from the original message journal,
// never from a caller-provided arbitrary path, report text, or artifact ID.
export async function readCompletedConversationEmailReport({
  projectDir,
  conversationId,
  messageId,
  runId,
  readPublishedParts
}: Input & { readPublishedParts?: PartReader }) {
  const { readConversationMessage, readConversationSources } =
    await import('../conversation/service.mts');
  const message = await readConversationMessage({
    projectDir,
    conversationId,
    messageId
  });
  const output: unknown = message.output;
  if (!recordValue(output) || output.runId !== runId || output.status !== 'completed')
    fail('EMAIL_REPORT_NOT_VERIFIED');
  const isArtifact = output.kind === 'report';
  if (
    !isArtifact &&
    (output.kind !== 'published-answer' ||
      output.publicationStatus !== 'published' ||
      output.reportStatus !== 'not-created')
  )
    fail('EMAIL_REPORT_NOT_VERIFIED');
  const body = isArtifact ? output.report : output.answer;
  if (!recordValue(body)) fail('EMAIL_REPORT_IDENTITY_REQUIRED');
  const revisionId = isArtifact
    ? recordValue(output.revision)
      ? output.revision.revisionId
      : undefined
    : 'publication:' + body.sha256;
  const canonical = {
    status: 'completed' as const,
    ...reportBinding({ conversationId, messageId, runId, revisionId, sha256: body?.sha256 }),
    text: body?.text
  };
  // Bind a changed presentation to both the original revision and the exact
  // bytes being dispatched. Never consult a live source or a browser-supplied URL.
  const present = async (
    report: typeof canonical
  ): Promise<typeof canonical & { originalReportRef?: ReportBinding }> => {
    if (!message.input.dailyResearch || !dailyBriefLabel(message.input.text)) return report;
    if (
      typeof report.text !== 'string' ||
      !report.text.trim() ||
      hash(report.text) !== report.sha256 ||
      Buffer.byteLength(report.text) > 128000
    )
      fail('EMAIL_REPORT_NOT_VERIFIED');
    const links = new Map<string, string>();
    if (/\[\[(?:WEB|PDF):/.test(report.text)) {
      const { view } = await readConversationSources({ projectDir, conversationId, messageId });
      for (const row of view?.readSources ?? []) {
        if (!row.cited) continue;
        if (row.citationRef) links.set(row.citationRef, row.url);
        else if (Number.isSafeInteger(row.page) && row.page > 0 && row.id.startsWith('web-pdf-')) {
          const url = new URL(row.url);
          url.hash = 'page=' + row.page;
          links.set('PDF:' + row.id, url.href);
        }
      }
    }
    const text = dailyBriefMarkdown(report.text, message.briefWindow, links);
    if (text === report.text) return report;
    return {
      ...report,
      originalReportRef: reportBinding(report),
      revisionId: 'daily-brief:' + hash(JSON.stringify([report.revisionId, report.sha256])),
      text,
      sha256: hash(text)
    };
  };
  // An actual report artifact already owns the full body. For a terminal
  // publication, a trusted host can read the saved, verified user-visible parts
  // of this exact run. Never use raw model/tool journal content or client input.
  if (isArtifact || !readPublishedParts) return present(canonical);
  const parts = await readPublishedParts({ projectDir, conversationId, messageId, runId });
  if (
    !Array.isArray(parts) ||
    parts.length > 32 ||
    parts.some((x) => typeof x !== 'string' || !x.trim())
  )
    fail('EMAIL_REPORT_NOT_VERIFIED');
  if (!parts.length) return present(canonical);
  const originalText = canonical.text;
  if (typeof originalText !== 'string' || hash(originalText) !== canonical.sha256)
    fail('EMAIL_REPORT_NOT_VERIFIED');
  const unique = [...new Set<string>(parts)];
  let cursor = 0;
  const alreadyComplete = unique.every((part) => {
    const at = originalText.indexOf(part, cursor);
    if (at < 0) return false;
    cursor = at + part.length;
    return true;
  });
  if (alreadyComplete) return present(canonical);
  const text = [...unique, ...(originalText.trim() ? [originalText] : [])].join('\n\n');
  if (Buffer.byteLength(text) > 128000 || Buffer.from(text).toString('utf8') !== text)
    fail('EMAIL_REPORT_NOT_VERIFIED');
  const sha256 = hash(text);
  return present({ ...canonical, revisionId: 'publication-parts:' + sha256, sha256, text });
}

// Host composition for the existing daily worker. The resolver must read the
// server's confirmed per-watch opt-in and account verification, not a request
// body. Absence of configuration has no side effects.
export function createScheduledReportEmailHook({
  resolveConfirmedDestination,
  transport,
  fullReportOrigin,
  readPublishedParts
}: MailHookOptions) {
  if (
    typeof resolveConfirmedDestination !== 'function' ||
    typeof transport !== 'function' ||
    (readPublishedParts !== undefined && typeof readPublishedParts !== 'function')
  )
    fail('EMAIL_TRANSPORT_NOT_CONFIGURED');
  return async ({
    projectDir,
    watchId,
    date,
    conversationId,
    messageId,
    runId,
    scheduledAt,
    briefLabel,
    signal
  }: HookInput) => {
    if (!token(watchId, 128) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      fail('EMAIL_OCCURRENCE_REQUIRED');
    const selector = { projectDir, watchId, date };
    const destination = await resolveConfirmedDestination(selector);
    if (destination?.enabled !== true || destination.verified !== true || signal?.aborted)
      return { status: 'not-configured', attempts: 0 };
    const delivery = {
      directory: join(projectDir, 'scheduled-email'),
      occurrenceId: watchId + ':' + date
    };
    const read = () =>
      readCompletedConversationEmailReport({
        projectDir,
        conversationId,
        messageId,
        runId,
        readPublishedParts
      });
    const ref = await read();
    return deliverScheduledReportEmail({
      ...delivery,
      reportRef: ref,
      originalReportRef: ref.originalReportRef,
      destination,
      readCompletedReport: read,
      recheckDestination: () => (signal?.aborted ? null : resolveConfirmedDestination(selector)),
      transport,
      ...(fullReportOrigin
        ? { fullReport: { ownerOrigin: fullReportOrigin, date, scheduledAt, briefLabel } }
        : {})
    });
  };
}

// A server-side policy is resolved separately for each exact scheduled slot.
// Never infer copy consent from the primary recipient or from a browser field.
export type DailyBriefCopyPolicy = Pick<
  MailHookOptions,
  'transport' | 'fullReportOrigin' | 'readPublishedParts'
> & {
  watchIds: readonly string[];
  resolveConfirmedCopy: (selector: WatchSelector) => MaybePromise<{
    primary: VerifiedDestination;
    destination: VerifiedDestination;
    confirmedAtMs: number;
  } | null>;
};
export const DAILY_BRIEF_COPY_OUTBOX = 'scheduled-brief-copy-email';
type PrimaryDisposition = 'accepted' | 'not-dispatched';

export async function deliverDailyBriefCopy(
  job: HookInput & { emailStatus: PrimaryDisposition },
  policy: DailyBriefCopyPolicy,
  stillEligible: () => Promise<boolean>
) {
  const { projectDir, watchId, date, scheduledAt, briefLabel, signal } = job;
  if (
    signal?.aborted ||
    !policy.watchIds.includes(watchId) ||
    (briefLabel !== '早报' && briefLabel !== '晚报')
  )
    return;
  const occurrenceId = watchId + ':' + date;
  const delivery = { directory: join(projectDir, DAILY_BRIEF_COPY_OUTBOX), occurrenceId };
  if ((await inspectScheduledEmailDelivery(delivery)).status !== 'not-started') return;
  const original = await locate(join(projectDir, 'scheduled-email'), occurrenceId, false);
  const previous = await journal(original.path, original.key);
  // The PostgreSQL occurrence and immutable primary attempt must agree. A
  // blank, uncertain, or damaged primary ledger is not a failed delivery.
  if (
    (previous.status !== 'accepted' && previous.status !== 'not-dispatched') ||
    previous.status !== job.emailStatus ||
    !previous.intent
  )
    return;
  const resolve = async () => {
    const approval = await policy.resolveConfirmedCopy({ projectDir, watchId, date });
    if (
      !approval ||
      !Number.isSafeInteger(approval.confirmedAtMs) ||
      approval.confirmedAtMs <= 0 ||
      !(approval.confirmedAtMs <= Date.parse(scheduledAt))
    )
      return;
    const primary = destinationBinding(approval.primary);
    const copy = destinationBinding(approval.destination);
    if (primary.address.toLowerCase() === copy.address.toLowerCase()) return;
    return {
      primary,
      destination: { ...copy, enabled: true, verified: true },
      confirmedAtMs: approval.confirmedAtMs
    };
  };
  const approval = await resolve();
  if (!approval) return;
  const read = () =>
    readCompletedConversationEmailReport({
      ...job,
      readPublishedParts: policy.readPublishedParts
    });
  const ref = await read();
  const fullReport = policy.fullReportOrigin
    ? { ownerOrigin: policy.fullReportOrigin, date, scheduledAt, briefLabel }
    : undefined;
  const template = fullReport ? fullReportDetails(fullReport, ref) : null;
  // Match the exact primary binding regardless of its known disposition:
  // same original report, destination, consent version, and envelope.
  // A missing or changed receipt never authorizes mail.
  const expected = emailIntent(
    original.key,
    approval.primary,
    reportBinding(ref),
    template,
    fullReport
  );
  if (!matches(previous.intent, expected)) return;
  return deliverScheduledReportEmail({
    ...delivery,
    reportRef: ref,
    destination: approval.destination,
    fullReport,
    readCompletedReport: read,
    transport: policy.transport,
    recheckDestination: async () => {
      const saved = await read();
      if (
        !matches(reportBinding(saved), reportBinding(ref)) ||
        typeof saved.text !== 'string' ||
        hash(saved.text) !== ref.sha256
      )
        return null;
      const current = await resolve();
      if (!current || !matches(current, approval)) return null;
      const actual = await locate(join(projectDir, 'scheduled-email'), occurrenceId, false);
      const primary = await journal(actual.path, actual.key);
      return matches(primary, previous) && (await stillEligible()) && !signal?.aborted
        ? current.destination
        : null;
    }
  });
}
