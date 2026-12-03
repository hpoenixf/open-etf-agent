import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from './storage-files.mjs';
import { inspectResearchProject, submitResearchTask, inspectResearchTask, readResearchOutput, readProjectJson } from './research-project.mjs';
import { importProjectSources } from './project-sources.mjs';
import { resumeResearchDelivery, inspectResearchRecovery } from './research-recovery.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const announcementCanonical = value => JSON.stringify(value, (_, item) => object(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : announcementCanonical(value)).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const text = (value, max = 200) => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= max && !/[\u0000-\u001f]/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const exact = (value, names) => object(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const instant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function url(value) {
  try { const parsed = new URL(value); return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && value.length <= 2000; } catch { return false; }
}

/** Subject, reporting period and byte revision are separate identities. A share
 * class listing and a PDF's cover date are provenance, never a revision key. */
export function validateAnnouncementEvent(input) {
  const base = ['schemaVersion', 'eventId', 'kind', 'subject', 'period', 'listing', 'observedAt'];
  if (!object(input) || !exact(input, [...base, input.kind === 'notice' ? 'notice' : 'document']) || input.schemaVersion !== 'announcement-observation@1' ||
      !id(input.eventId) || !['notice', 'document'].includes(input.kind) || !instant(input.observedAt)) fail('ANNOUNCEMENT_EVENT_INVALID');
  const { subject, period, listing } = input;
  if (!exact(subject, ['id', 'name', 'shareClasses']) || !id(subject.id) || !text(subject.name, 300) || !Array.isArray(subject.shareClasses) ||
      subject.shareClasses.length < 1 || subject.shareClasses.length > 16 || subject.shareClasses.some(item => !exact(item, ['code', 'class']) || !id(item.code) || !id(item.class)) ||
      new Set(subject.shareClasses.map(item => item.code)).size !== subject.shareClasses.length || new Set(subject.shareClasses.map(item => item.class)).size !== subject.shareClasses.length) fail('ANNOUNCEMENT_SUBJECT_INVALID');
  if (!exact(period, ['kind', 'start', 'end']) || !['quarterly', 'semiannual', 'annual'].includes(period.kind) || !date(period.start) || !date(period.end) || period.start > period.end) fail('ANNOUNCEMENT_PERIOD_INVALID');
  if (!exact(listing, ['shareClassCode', 'itemId', 'url']) || !id(listing.itemId) || !url(listing.url) || !subject.shareClasses.some(item => item.code === listing.shareClassCode)) fail('ANNOUNCEMENT_LISTING_UNBOUND');
  if (input.kind === 'notice') {
    const n = input.notice;
    if (!exact(n, ['issuer', 'publishedDate', 'section', 'url']) || !text(n.issuer) || !date(n.publishedDate) || !text(n.section, 40) || !url(n.url)) fail('ANNOUNCEMENT_NOTICE_INVALID');
  } else {
    const d = input.document;
    if (!exact(d, ['role', 'contentSha256', 'previousContentSha256', 'url', 'coverDate', 'sentDate', 'verification', 'facts']) || !['original', 'corrected'].includes(d.role) ||
        !hex(d.contentSha256) || !(d.previousContentSha256 === null || hex(d.previousContentSha256)) || !url(d.url) || !date(d.coverDate) || !date(d.sentDate) ||
        d.verification !== 'source-extracted-minimal-facts@1' || !Array.isArray(d.facts) || d.facts.length < 1 || d.facts.length > 16 ||
        (d.role === 'original' ? d.previousContentSha256 !== null : !hex(d.previousContentSha256) || d.previousContentSha256 === d.contentSha256)) fail('ANNOUNCEMENT_DOCUMENT_INVALID');
    for (const f of d.facts) if (!exact(f, ['physicalPage', 'section', 'row', 'field', 'unit', 'value']) || !Number.isSafeInteger(f.physicalPage) || f.physicalPage < 1 || f.physicalPage > 5000 ||
      !text(f.section, 40) || !text(f.row, 100) || !text(f.field, 100) || !['percent', 'CNY', 'count', 'ratio'].includes(f.unit) || typeof f.value !== 'string' || !/^-?\d{1,20}(?:\.\d{1,12})?$/.test(f.value)) fail('ANNOUNCEMENT_FACT_INVALID');
    if (new Set(d.facts.map(f => announcementCanonical([f.physicalPage, f.section, f.row, f.field, f.unit]))).size !== d.facts.length) fail('ANNOUNCEMENT_FACT_DUPLICATE');
  }
  const normalized = structuredClone(input);
  normalized.subject.shareClasses.sort((a, b) => a.code.localeCompare(b.code));
  if (normalized.document) normalized.document.facts.sort((a, b) => announcementCanonical(a).localeCompare(announcementCanonical(b)));
  return normalized;
}

export function announcementIdentity(event) {
  const e = validateAnnouncementEvent(event), reportId = hash({ subjectId: e.subject.id, period: e.period });
  return { subjectId: e.subject.id, reportId, revisionId: e.kind === 'document' ? hash({ reportId, contentSha256: e.document.contentSha256 }) : null };
}

async function withStore(projectDir, fn) {
  projectDir = await safeDirectory(projectDir);
  const project = await inspectResearchProject({ projectDir });
  // This local discovery journal never connects to or changes a production DB.
  if (project.persistence) fail('ANNOUNCEMENT_LOCAL_WORKSPACE_REQUIRED');
  const directory = await ensureSafeDirectory(join(projectDir, 'announcement-revisions'));
  const path = join(directory, 'observations.sqlite');
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('ANNOUNCEMENT_UNSAFE_STORE');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { const file = await open(path, 'wx', 0o600); await file.close(); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const stat = await lstat(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('ANNOUNCEMENT_UNSAFE_STORE');
  }
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS meta (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS subjects (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS observations (event_id TEXT PRIMARY KEY, digest TEXT NOT NULL, report_id TEXT NOT NULL, revision_id TEXT, value TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY, report_id TEXT NOT NULL, content_sha TEXT NOT NULL, previous_sha TEXT, role TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(report_id,content_sha)) STRICT;
      CREATE TABLE IF NOT EXISTS reviews (revision_id TEXT PRIMARY KEY REFERENCES revisions(id), run_id TEXT UNIQUE NOT NULL, binding TEXT) STRICT;`);
    db.prepare('INSERT OR IGNORE INTO meta VALUES (?,?)').run('projectId', project.projectId);
    if (db.prepare('SELECT value FROM meta WHERE id=?').get('projectId').value !== project.projectId) fail('ANNOUNCEMENT_PROJECT_CHANGED');
    return await fn(db, project, directory);
  } finally { db.close(); }
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = fn(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; }
}
function revisionValue(event, identity) {
  const { url: _, ...document } = event.document;
  return { schemaVersion: 'announcement-revision@1', ...identity, period: event.period, ...document };
}
function synchronizeReviews(db, reportId) {
  const rows = db.prepare('SELECT * FROM revisions WHERE report_id=?').all(reportId);
  const byDigest = new Map(rows.map(row => [row.content_sha, row]));
  function reachesOriginal(row) {
    const visited = new Set();
    while (row && !visited.has(row.content_sha)) {
      if (row.role === 'original') return true;
      visited.add(row.content_sha); row = byDigest.get(row.previous_sha);
    }
    return false;
  }
  for (const row of rows) if (row.role === 'corrected' && reachesOriginal(row)) {
    db.prepare('INSERT OR IGNORE INTO reviews(revision_id,run_id) VALUES (?,?)').run(row.id, 'ann-' + row.id.slice(0, 60));
  }
}

/** Polling discovers facts only. It never starts a worker or sends a delivery. */
export async function pollAnnouncementInput({ projectDir, events }) {
  if (!Array.isArray(events) || events.length > 1000) fail('ANNOUNCEMENT_INPUT_LIMIT');
  const normalized = events.map(validateAnnouncementEvent);
  return withStore(projectDir, db => transaction(db, () => {
    let inserted = 0, duplicates = 0;
    for (const event of normalized) {
      const identity = announcementIdentity(event), digest = hash(event);
      const prior = db.prepare('SELECT digest FROM observations WHERE event_id=?').get(event.eventId);
      if (prior) { if (prior.digest !== digest) fail('ANNOUNCEMENT_EVENT_CONFLICT'); duplicates++; continue; }
      const subject = db.prepare('SELECT value FROM subjects WHERE id=?').get(identity.subjectId), value = announcementCanonical(event.subject);
      if (subject && subject.value !== value) fail('ANNOUNCEMENT_SUBJECT_CONFLICT');
      if (!subject) for (const priorSubject of db.prepare('SELECT value FROM subjects').all()) {
        const known = JSON.parse(priorSubject.value);
        if (known.shareClasses.some(item => event.subject.shareClasses.some(candidate => candidate.code === item.code))) fail('ANNOUNCEMENT_SHARE_CLASS_SUBJECT_CONFLICT');
      }
      db.prepare('INSERT OR IGNORE INTO subjects VALUES (?,?)').run(identity.subjectId, value);
      if (event.kind === 'document') {
        const revision = revisionValue(event, identity), saved = db.prepare('SELECT value FROM revisions WHERE id=?').get(identity.revisionId);
        if (saved && saved.value !== announcementCanonical(revision)) fail('ANNOUNCEMENT_REVISION_CONFLICT');
        db.prepare('INSERT OR IGNORE INTO revisions VALUES (?,?,?,?,?,?)').run(identity.revisionId, identity.reportId, event.document.contentSha256, event.document.previousContentSha256, event.document.role, announcementCanonical(revision));
      }
      db.prepare('INSERT INTO observations VALUES (?,?,?,?,?)').run(event.eventId, digest, identity.reportId, identity.revisionId, announcementCanonical(event));
      synchronizeReviews(db, identity.reportId); inserted++;
    }
    return { schemaVersion: 'announcement-poll@1', inserted, duplicates, reviews: db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, dispatched: false };
  }));
}

export async function listAnnouncementReviews({ projectDir }) {
  return withStore(projectDir, db => {
    const observations = db.prepare('SELECT * FROM observations ORDER BY event_id').all();
    const reports = [...new Set(observations.map(event => event.report_id))].map(reportId => {
      const revisions = db.prepare('SELECT * FROM revisions WHERE report_id=? ORDER BY id').all(reportId);
      const notices = observations.filter(event => event.report_id === reportId && !event.revision_id).map(event => JSON.parse(event.value));
      const reviews = db.prepare('SELECT reviews.* FROM reviews JOIN revisions ON revisions.id=reviews.revision_id WHERE report_id=? ORDER BY revision_id').all(reportId);
      return { reportId, subjectId: JSON.parse(observations.find(event => event.report_id === reportId).value).subject.id,
        status: !reviews.length && (notices.length || revisions.some(row => row.role === 'corrected')) ? 'pending-verification' : reviews.length ? 'review-available' : 'baseline-observed',
        noticeCount: new Set(notices.map(e => hash({ issuer: e.notice.issuer, publishedDate: e.notice.publishedDate, section: e.notice.section }))).size,
        revisionCount: revisions.length, observations: observations.filter(e => e.report_id === reportId).length,
        reviews: reviews.map(row => ({ revisionId: row.revision_id, runId: row.run_id, status: row.binding ? 'bound-to-research' : 'ready', binding: row.binding ? JSON.parse(row.binding) : null })) };
    });
    return { schemaVersion: 'announcement-review-list@1', reports };
  });
}

async function reviewRecord(projectDir, revisionId) {
  if (!hex(revisionId)) fail('ANNOUNCEMENT_REVISION_ID');
  return withStore(projectDir, (db, project) => {
    const row = db.prepare('SELECT * FROM reviews WHERE revision_id=?').get(revisionId);
    if (!row) fail('ANNOUNCEMENT_REVIEW_NOT_VERIFIED');
    const revised = JSON.parse(db.prepare('SELECT value FROM revisions WHERE id=?').get(revisionId).value);
    const original = JSON.parse(db.prepare('SELECT value FROM revisions WHERE report_id=? AND content_sha=?').get(revised.reportId, revised.previousContentSha256).value);
    const subject = JSON.parse(db.prepare('SELECT value FROM subjects WHERE id=?').get(revised.subjectId).value);
    const sources = [original, revised].map(rev => {
      // Freeze the first committed provenance, not a minimum over an expanding
      // alias set. A late mirror URL must not rewrite already selected bytes
      // after a crash between source import and research-binding commit.
      const first = db.prepare('SELECT value FROM observations WHERE revision_id=? ORDER BY rowid LIMIT 1').get(rev.revisionId);
      return { ...rev, url: JSON.parse(first.value).document.url };
    });
    return { project, subject, sources, runId: row.run_id, binding: row.binding ? JSON.parse(row.binding) : null };
  });
}

/** Bind one verified revision to the existing Project/Session task. A crash
 * before/after admission resumes the same immutable runId; there is no queue. */
export async function submitAnnouncementReview({ projectDir, revisionId, authorization, onFactsPrepared, onBound }) {
  let record = await reviewRecord(projectDir, revisionId);
  const { project, runId, subject } = record;
  if (project.config.capabilities.includes('schedule')) fail('ANNOUNCEMENT_USE_UNSCHEDULED_PROJECT');
  if (!record.binding) {
    const directory = await ensureSafeDirectory(join(projectDir, 'announcement-revisions', 'selected-facts', revisionId));
    const files = [];
    for (const revision of record.sources) {
      const name = revision.contentSha256 + '.md';
      const bytes = Buffer.from('# Source-extracted minimum facts\n\n' + announcementCanonical({ subject, ...revision }) + '\n\nThis is a small extracted fact record, not the complete PDF. Arrival times are synthetic in offline fixtures.\n');
      try { await publishImmutable(directory, name, bytes); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      // The immutable publisher refuses replacement; the source importer binds
      // the bytes. Compare preexisting bytes so concurrent retries cannot drift.
      const handle = await open(join(directory, name), 'r');
      try { if (!(await handle.readFile()).equals(bytes)) fail('ANNOUNCEMENT_FACT_BYTES_CHANGED'); } finally { await handle.close(); }
      files.push(join(directory, name));
    }
    const source = await importProjectSources({ projectDir, files });
    if (onFactsPrepared) await onFactsPrepared({ revisionId, runId, sourceManifestSha256: source.manifestSha256 });
    const binding = { schemaVersion: 'announcement-research-binding@1', runId, revisionId, sourceManifestSha256: source.manifestSha256,
      configSha256: project.configSha256, question: '复核这次公告修订。资料为已提取的最小事实，仅比较已提供字段，保留出处与物理页，说明缺失范围；不要把公告日期当修订身份。基金主体：' + subject.id + '；修订：' + revisionId + '。不执行交易或外发。' };
    await withStore(projectDir, db => transaction(db, () => {
      const saved = db.prepare('SELECT binding FROM reviews WHERE revision_id=?').get(revisionId);
      if (saved.binding && saved.binding !== announcementCanonical(binding)) fail('ANNOUNCEMENT_BINDING_CONFLICT');
      db.prepare('UPDATE reviews SET binding=? WHERE revision_id=? AND binding IS NULL').run(announcementCanonical(binding), revisionId);
    }));
    record = { ...record, binding };
    if (onBound) await onBound({ revisionId, runId });
  }
  const b = record.binding;
  // Existing task retries keep the original config, approval and admission.
  let existing;
  try { existing = await inspectResearchTask({ projectDir, runId }); } catch (error) { if (!['ENOENT', 'UNKNOWN_RUN'].includes(error.code)) throw error; }
  if (existing) {
    if (existing.definition.question !== b.question || existing.definition.sourceManifestSha256 !== b.sourceManifestSha256 || hash(existing.definition.config) !== b.configSha256 ||
        existing.definition.reportDelivery !== 'artifact-required@1' || existing.definition.projectId !== project.projectId || existing.definition.schedule) fail('ANNOUNCEMENT_TASK_BINDING_CHANGED');
    return { ...b, status: existing.run?.status ?? 'not-materialized', reused: true, dispatched: false };
  }
  await submitResearchTask({ projectDir, runId, question: b.question, sourceManifestSha256: b.sourceManifestSha256, authorization, expectedConfigSha256: b.configSha256, reportDelivery: 'artifact-required@1' });
  return { ...b, status: 'active', reused: false, dispatched: false };
}

export async function readAnnouncementReview({ projectDir, revisionId }) {
  const { binding, runId } = await reviewRecord(projectDir, revisionId);
  if (!binding) return { revisionId, runId, status: 'ready', output: null };
  let recovery;
  try { recovery = await inspectResearchRecovery({ projectDir, runId }); } catch (error) {
    if (['ENOENT', 'UNKNOWN_RUN'].includes(error.code)) return { revisionId, runId, status: 'admission-pending', output: null }; throw error;
  }
  let output = null;
  try { output = await readResearchOutput({ projectDir, runId }); } catch (error) { if (error.code !== 'PROJECT_REPORT_NOT_READY') throw error; }
  return { revisionId, runId, status: recovery.recovery.status, recovery: recovery.recovery, output };
}

export async function resumeAnnouncementReview({ projectDir, revisionId, ...controls }) {
  const { binding, runId } = await reviewRecord(projectDir, revisionId);
  if (!binding) fail('ANNOUNCEMENT_REVIEW_NOT_SUBMITTED');
  const result = await resumeResearchDelivery({ projectDir, runId, ...controls });
  return { revisionId, runId, resumed: result.resumed, ...(result.workerStatus ? { workerStatus: result.workerStatus } : {}), ...await readAnnouncementReview({ projectDir, revisionId }) };
}

export async function readAnnouncementInput(path) {
  const input = await readProjectJson(path, 1048576);
  if (!exact(input, ['schemaVersion', 'arrivalTimes', 'events']) || input.schemaVersion !== 'announcement-replay@1' || !['synthetic', 'observed'].includes(input.arrivalTimes)) fail('ANNOUNCEMENT_INPUT_INVALID');
  return input;
}
