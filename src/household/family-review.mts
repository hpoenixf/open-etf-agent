import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import { digest } from '../portfolio-ledger/model.mts';
import { readGrant } from '../portfolio-ledger/workspace-query.mts';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { householdAuthority } from './workspace.mts';
import { id } from './facts.mts';
import { entityView, ledger } from './entity-view.mts';
import { grant, hash, materials, meeting, sharedRequest, subject, type Grant } from './sharing.mts';
import {
  milestone,
  reviewMilestone,
  currentPreferences,
  milestoneQuestion
} from './milestones.mts';
import { rule, plan, checkRules } from './rules.mts';

type Host = Parameters<typeof householdAuthority>[0];
const value = z.discriminatedUnion('kind', [ledger, meeting, grant, milestone, rule]);
type Value = z.infer<typeof value>;
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('index') }),
  z.strictObject({
    action: z.literal('read'),
    version: hash,
    preferences: z.boolean().default(false)
  }),
  z.strictObject({
    action: z.literal('dialogue'),
    version: hash,
    preferences: z.boolean().default(false)
  }),
  z.strictObject({ action: z.literal('preview'), parent: hash.nullable(), value }),
  z.strictObject({ action: z.literal('rollback'), parent: hash, original: hash }),
  z.strictObject({ action: z.literal('review'), version: hash }),
  z.strictObject({ action: z.literal('confirm'), version: hash, confirm: z.literal(true) }),
  z.strictObject({ action: z.literal('revoke'), version: hash, confirm: z.literal(true) }),
  z.strictObject({
    action: z.literal('deliver'),
    version: hash,
    receipt: id,
    confirm: z.literal(true)
  }),
  z.strictObject({
    action: z.literal('complete'),
    version: hash,
    item: id,
    evidence: id,
    confirm: z.literal(true)
  }),
  z.strictObject({ action: z.literal('evaluate'), plan }),
  z.strictObject({ action: z.literal('replay'), report: hash }),
  z.strictObject({ action: z.literal('interpret'), text: z.string().max(512) }),
  sharedRequest
]);
const envelope = z.strictObject({ projectId: z.uuid(), request: command });
type Draft = {
  kind: 'draft';
  version: string;
  parent: string | null;
  value: Value;
  expires: number;
  nonce: string;
  restoredFrom: string | null;
};
type RecordEntry =
  | Draft
  | { kind: 'review' | 'confirm' | 'revoke'; version: string; at: number }
  | { kind: 'deliver'; version: string; receipt: string; at: number }
  | {
      kind: 'complete';
      version: string;
      item: string;
      actor: string;
      evidence: string | null;
      at: number;
    }
  | {
      kind: 'audit';
      grant: string;
      actor: string;
      at: number;
      operation: string;
      channel: string;
      allowed: boolean;
    }
  | { kind: 'report'; report: string; date: string; plan: z.infer<typeof plan>; rules: string[] };
const key = (v: Value) => JSON.stringify([v.kind, v.id]);
class ReviewDenied extends Error {}
function denied(): never {
  throw new ReviewDenied('Family review unavailable');
}

// Only already mounted account workspaces are eligible. The authenticated subject
// is supplied by the account listener, never by a URL, form field or model.
export function createFamilyReview(hosts: Host[], now = Date.now) {
  const mounts = new Map(hosts.map((h) => [h.projectId, { ...h }]));
  const subjects = new Set(hosts.map((h) => subject.parse(basename(h.projectDir))));
  if (mounts.size !== hosts.length || subjects.size !== hosts.length) denied();
  return async (actor: string, raw: unknown) => {
    const { projectId, request: r } = envelope.parse(raw);
    const host = mounts.get(projectId);
    if (!host || !subjects.has(actor)) denied();
    const owner = basename(host.projectDir) === actor;
    if (r.action !== 'shared' && !owner) denied();
    if (r.action === 'shared' && owner) denied();
    const write = !['read', 'index', 'replay', 'interpret', 'dialogue'].includes(r.action);
    const authorize = () => householdAuthority(host, write, now);
    const auth = await authorize();
    if (!auth.reviewAccounts) denied();
    const accounts = new Set(auth.reviewAccounts);
    const scope = digest(['family-review@1', auth.owner, projectId, auth.householdId]);
    const fresh = async () => {
      if (digest(await authorize()) !== digest(auth)) denied();
    };
    const result = await withPostgresRuntimeScope(
      host.connectionString,
      { scope, readOnly: !write },
      async (tx, tables) => {
        if (!tables.includes('household_events')) denied();
        await fresh();
        const { rows } = await tx.query<{ payload: RecordEntry }>(
          'SELECT payload FROM open_etf_runtime.household_events ORDER BY sequence'
        );
        const events = rows.map((r) => r.payload);
        async function append(payload: RecordEntry) {
          await tx.query(
            'INSERT INTO open_etf_runtime.household_events(sequence,payload) VALUES ($1,$2::jsonb)',
            [events.length + 1, JSON.stringify(payload)]
          );
          events.push(payload);
        }
        const drafts = new Map<string, Draft>();
        const confirmed = new Map<string, Draft>();
        const latest = new Map<string, Draft>();
        const revoked = new Set(auth.revoked);
        const reviewed = new Set<string>();
        const done = new Set<string>();
        for (const e of events) {
          if (e.kind === 'draft') drafts.set(e.version, e);
          if (e.kind === 'review') reviewed.add(e.version);
          if (e.kind === 'revoke') revoked.add(e.version);
          if (e.kind === 'complete') done.add(e.version + '/' + e.item);
          if (e.kind === 'confirm') {
            const d = drafts.get(e.version);
            if (!d || !reviewed.has(e.version)) denied();
            latest.set(key(d.value), d);
            confirmed.set(e.version, d);
          }
        }
        const visible = (d: Draft) =>
          !revoked.has(d.version) && (d.value.kind !== 'rule' || accounts.has(d.value.account));
        function get(version: string, current = false) {
          const d = confirmed.get(version);
          if (!d || !visible(d) || (current && latest.get(key(d.value)) !== d)) denied();
          return d;
        }
        const delivered = (v: string) =>
          events.some((e) => e.kind === 'deliver' && e.version === v);
        function target(g: Grant) {
          const d = get(g.target, true);
          if (d.value.kind !== 'ledger' && d.value.kind !== 'meeting') denied();
          return d.value;
        }
        function validate(v: Value, parent: string | null) {
          const prev = latest.get(key(v));
          if ((prev?.version ?? null) !== parent || (prev && !visible(prev))) denied();
          if (
            v.kind === 'rule' &&
            (!accounts.has(v.account) ||
              (prev?.value.kind === 'rule' && prev.value.account !== v.account))
          )
            denied();
          if (v.kind === 'grant') {
            if (
              !subjects.has(v.recipient) ||
              v.recipient === actor ||
              v.expiresAt <= now() ||
              v.expiresAt > auth.expiresAt
            )
              denied();
            materials(v, target(v));
          }
          if (v.kind === 'ledger') {
            if (prev?.value.kind === 'ledger' && prev.value.asOf > v.asOf) denied();
            entityView(v);
          }
          if (v.kind === 'meeting') {
            if (v.items.some((i) => i.task && !subjects.has(i.task.assignee))) denied();
            // Replacing the minutes cannot silently drop an outstanding task.
            if (
              prev?.value.kind === 'meeting' &&
              prev.value.items.some(
                (i) =>
                  i.task &&
                  !done.has(prev.version + '/' + i.id) &&
                  !v.items.find((next) => next.id === i.id)?.task
              )
            )
              denied();
          }
        }
        function pending(exclude?: string) {
          return [...latest.values()].flatMap((d) =>
            d.value.kind === 'meeting' && visible(d) && d.value.id !== exclude
              ? d.value.items
                  .filter((i) => i.task && !done.has(d.version + '/' + i.id))
                  .map((i) => ({ version: d.version, item: i.id, topic: i.topic, task: i.task }))
              : []
          );
        }
        function view(d: Draft) {
          const v = d.value;
          const previous = d.parent && confirmed.get(d.parent);
          const prior = previous && visible(previous) ? previous.value : null;
          switch (v.kind) {
            case 'ledger':
              return entityView(v);
            case 'grant':
              return { scope: v, summary: materials(v, target(v)) };
            case 'meeting':
              return {
                carry: pending(v.id),
                delivered: delivered(d.version),
                receipts: events.filter(
                  (e) => (e.kind === 'deliver' || e.kind === 'complete') && e.version === d.version
                )
              };
            case 'milestone':
              return reviewMilestone(v, prior?.kind === 'milestone' ? prior : undefined);
            case 'rule':
              return {
                candidate: v.origin === 'migration',
                unit: 'bp',
                convertedPercent: v.limit / 100
              };
          }
        }
        if (r.action === 'shared') {
          // A guessed reference must never write into an unrelated family's journal.
          const issued = confirmed.get(r.grant)?.value;
          if (issued?.kind !== 'grant' || issued.recipient !== actor) denied();
          let response: unknown = null;
          let expiresAt = 0;
          try {
            const g = get(r.grant, true).value;
            if (
              g.kind !== 'grant' ||
              g.recipient !== actor ||
              g.purpose !== r.purpose ||
              !g.operations.includes(r.operation) ||
              g.startsAt > now() ||
              g.expiresAt <= now()
            )
              denied();
            expiresAt = g.expiresAt;
            const v = target(g);
            if (v.kind === 'meeting' && !delivered(g.target)) denied();
            const summary = materials(g, v);
            if (r.operation === 'complete') {
              if (
                r.channel !== 'screen' ||
                !r.confirm ||
                !r.item ||
                !g.objects.includes(r.item) ||
                v.kind !== 'meeting' ||
                v.items.find((i) => i.id === r.item)?.task?.assignee !== actor
              )
                denied();
              if (!done.has(g.target + '/' + r.item))
                await append({
                  kind: 'complete',
                  version: g.target,
                  item: r.item,
                  actor,
                  evidence: null,
                  at: now()
                });
              response = { completed: r.item };
            } else {
              if (r.item || r.confirm) denied();
              response = { operation: r.operation, summary };
            }
          } catch (error) {
            if (!(error instanceof ReviewDenied)) throw error;
          }
          await append({
            kind: 'audit',
            grant: r.grant,
            actor,
            at: now(),
            operation: r.operation,
            channel: r.channel,
            allowed: response !== null
          });
          await fresh();
          if (response !== null && now() >= expiresAt) denied();
          return response;
        }
        if (r.action === 'index')
          return {
            versions: [...confirmed.values()].filter(visible).map((d) => ({
              kind: d.value.kind,
              id: d.value.id,
              version: d.version,
              current: latest.get(key(d.value)) === d
            })),
            pending: pending(),
            audit: events.filter((e) => e.kind === 'audit').slice(-100),
            reports: events.flatMap((e) =>
              e.kind === 'report' && accounts.has(e.plan.account) ? [e.report] : []
            )
          };
        if (r.action === 'interpret') return { status: 'not-automatically-verified' };
        if (r.action === 'preview' || r.action === 'rollback') {
          const v = r.action === 'preview' ? r.value : get(r.original).value;
          if (r.action === 'rollback' && v.kind !== 'rule') denied();
          validate(v, r.parent);
          const nonce = randomUUID(),
            expires = now() + 900000;
          const version = digest([scope, nonce, expires, v, r.parent]);
          const d: Draft = {
            kind: 'draft',
            version,
            nonce,
            expires,
            value: v,
            parent: r.parent,
            restoredFrom: r.action === 'rollback' ? r.original : null
          };
          await append(d);
          return { state: 'draft', draft: d, view: view(d) };
        }
        if (r.action === 'review' || r.action === 'confirm') {
          const d = drafts.get(r.version);
          if (!d || !visible(d)) denied();
          if (confirmed.has(d.version)) {
            if (latest.get(key(d.value)) !== d) denied();
            return { state: 'confirmed', version: d.version, duplicate: true };
          }
          if (
            now() >= d.expires ||
            digest([scope, d.nonce, d.expires, d.value, d.parent]) !== d.version
          )
            denied();
          validate(d.value, d.parent);
          if (r.action === 'review') {
            if (!reviewed.has(d.version))
              await append({ kind: 'review', version: d.version, at: now() });
            return { state: 'reviewed', draft: d, view: view(d) };
          }
          if (!reviewed.has(d.version)) denied();
          await append({ kind: 'confirm', version: d.version, at: now() });
          return { state: 'confirmed', version: d.version };
        }
        if (r.action === 'evaluate' || r.action === 'replay') {
          const old =
            r.action === 'replay'
              ? events.find((e) => e.kind === 'report' && e.report === r.report)
              : null;
          if (r.action === 'replay' && (!old || old.kind !== 'report')) denied();
          const receipt = old?.kind === 'report' ? old : null;
          const input = r.action === 'evaluate' ? r.plan : receipt!.plan;
          if (!accounts.has(input.account)) denied();
          if (
            !receipt &&
            [...latest.values()].some(
              (d) => d.value.kind === 'rule' && d.value.account === input.account && !visible(d)
            )
          )
            denied();
          const rules = receipt
            ? receipt.rules.map((version) => get(version))
            : [...latest.values()].filter(
                (d) => d.value.kind === 'rule' && d.value.account === input.account && visible(d)
              );
          const versions = rules.map((d) => {
            if (d.value.kind !== 'rule' || d.value.account !== input.account) denied();
            return { version: d.version, value: d.value };
          });
          const date = receipt?.date ?? new Date(now()).toISOString().slice(0, 10);
          const { versions: holdings } = await readGrant(host.projectDir, host.projectId, now());
          const snapshot = holdings.find((v) => v.versionId === input.snapshot);
          if (!snapshot) denied();
          const decision = checkRules(input, snapshot, versions, date);
          const report = digest([scope, input, versions, date, decision]);
          if (receipt && receipt.report !== report) denied();
          if (!receipt && !events.some((e) => e.kind === 'report' && e.report === report))
            await append({
              kind: 'report',
              report,
              date,
              plan: input,
              rules: versions.map((v) => v.version)
            });
          return { report, decision };
        }
        const d = get(r.version, r.action !== 'read');
        if (r.action === 'dialogue') {
          if (d.value.kind !== 'milestone') denied();
          const prior = d.parent && confirmed.get(d.parent);
          const previous =
            prior && visible(prior) && prior.value.kind === 'milestone' ? prior.value : undefined;
          const preferences = r.preferences
            ? await currentPreferences(host.projectDir, d.value)
            : [];
          return milestoneQuestion(reviewMilestone(d.value, previous), preferences);
        }
        if (r.action === 'read') {
          const preferences =
            r.preferences && d.value.kind === 'milestone' && latest.get(key(d.value)) === d
              ? await currentPreferences(host.projectDir, d.value)
              : [];
          return {
            state: 'confirmed',
            version: d.version,
            value: d.value,
            view: view(d),
            preferences
          };
        }
        if (r.action === 'revoke') {
          if (d.value.kind !== 'grant') denied();
          await append({ kind: 'revoke', version: d.version, at: now() });
          return { revoked: d.version };
        }
        if (d.value.kind !== 'meeting') denied();
        if (r.action === 'deliver') {
          const prior = events.find((e) => e.kind === 'deliver' && e.version === d.version);
          if (prior?.kind === 'deliver' && prior.receipt !== r.receipt) denied();
          if (!prior)
            await append({ kind: 'deliver', version: d.version, receipt: r.receipt, at: now() });
          return { state: 'delivered', sent: 0 };
        }
        if (!delivered(d.version) || !d.value.items.find((i) => i.id === r.item)?.task) denied();
        if (!done.has(d.version + '/' + r.item))
          await append({
            kind: 'complete',
            version: d.version,
            item: r.item,
            actor,
            evidence: r.evidence,
            at: now()
          });
        return { completed: r.item };
      }
    );
    if (result === null) denied();
    await fresh();
    return result;
  };
}
