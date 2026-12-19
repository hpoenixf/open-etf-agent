import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withPostgresRuntimeScope } from '../postgres/async-transaction.mts';
import { readPrivatePortfolioJson } from '../portfolio-ledger/statement.mts';
import { readGrant } from '../portfolio-ledger/workspace-query.mts';
import { digest } from '../portfolio-ledger/model.mts';
import { id, facts, monthView, version, balances, type Facts } from './facts.mts';
import { overview, review } from './review.mts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const uuid = z.uuid();
const binding = z.strictObject({
  owner: z.string().regex(/^u-[a-f0-9]{64}$/),
  projectId: uuid,
  householdId: uuid,
  expiresAt: z.int(),
  operations: z.array(z.enum(['read', 'confirm'])),
  revoked: z.array(hash),
  reviewAccounts: z.array(id).max(64).optional()
});
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('open') }),
  z.strictObject({ action: z.literal('prepare'), input: facts, parent: hash.nullable() }),
  z.strictObject({ action: z.literal('review'), draft: uuid }),
  z.strictObject({
    action: z.literal('confirm'),
    draft: uuid,
    preview: hash,
    confirm: z.literal(true)
  }),
  z.strictObject({ action: z.literal('monthly'), version: hash, month }),
  z.strictObject({ action: z.literal('resolve'), version: hash, month, handled: z.boolean() }),
  z.strictObject({
    action: z.literal('overview'),
    version: hash,
    holdings: z.array(z.string().regex(/^portfolio:[a-f0-9]{64}$/)).max(8)
  }),
  z.strictObject({
    action: z.literal('compare'),
    original: hash,
    current: hash,
    months: z.array(month).max(12)
  }),
  z.strictObject({ action: z.literal('baseline'), version: hash, confirm: z.literal(true) })
]);
type Draft = {
  kind: 'draft';
  draft: string;
  parent: string | null;
  input: Facts;
  expires: number;
  preview: string;
};
type Event =
  | Draft
  | { kind: 'review' | 'confirm'; draft: string; version: string }
  | { kind: 'resolve'; version: string; month: string; handled: boolean }
  | { kind: 'baseline'; version: string };
type Host = { projectDir: string; projectId: string; connectionString: string };
export async function householdAuthority(host: Host, write: boolean, now: () => number) {
  const { projectDir, projectId } = host;
  const grant = binding.parse(
    await readPrivatePortfolioJson(
      join(projectDir, '..', 'household-' + uuid.parse(projectId) + '.json')
    )
  );
  if (
    grant.owner !== basename(projectDir) ||
    grant.projectId !== projectId ||
    grant.expiresAt <= now() ||
    !grant.operations.includes('read') ||
    (write && !grant.operations.includes('confirm'))
  )
    throw Error('Denied');
  return grant;
}

export async function household(host: Host, raw: unknown, now = Date.now) {
  const body = request.parse(raw);
  const write = ['prepare', 'review', 'confirm', 'resolve', 'baseline'].includes(body.action);
  const { projectDir, projectId, connectionString } = host;
  const authorize = () => householdAuthority(host, write, now);
  const authority = await authorize();
  if (
    ('version' in body && authority.revoked.includes(body.version)) ||
    (body.action === 'compare' &&
      (authority.revoked.includes(body.original) || authority.revoked.includes(body.current)))
  )
    throw Error('Revoked');
  const scope = digest(['household@1', authority.owner, projectId, authority.householdId]);
  const holdings =
    body.action === 'overview' && body.holdings.length
      ? (await readGrant(projectDir, projectId, now())).versions
      : [];
  return withPostgresRuntimeScope(
    connectionString,
    { scope, readOnly: !write },
    async (tx, tables) => {
      if (!tables.includes('household_events') || digest(await authorize()) !== digest(authority))
        throw Error('Unavailable');
      const { rows } = await tx.query<{ payload: Event }>(
        'SELECT payload FROM open_etf_runtime.household_events ORDER BY sequence'
      );
      const events = rows.map((r) => r.payload);
      const append = async (event: Event) => {
        await tx.query(
          'INSERT INTO open_etf_runtime.household_events(sequence,payload) VALUES ($1,$2::jsonb)',
          [events.length + 1, JSON.stringify(event)]
        );
      };
      const allowed = (v: string) => !authority.revoked.includes(v);
      const drafts = events.filter((e): e is Draft => e.kind === 'draft');
      const committed = events.flatMap((e) => (e.kind === 'confirm' ? [e] : []));
      const head = committed.at(-1)?.version ?? null;
      const read = (v: string) => {
        if (!allowed(v)) throw Error('Revoked');
        const commit = committed.find((c) => c.version === v);
        const d = drafts.find((x) => x.draft === commit?.draft);
        if (!d || version(d.input, d.parent) !== v) throw Error('Invalid revision');
        return facts.parse(d.input);
      };
      if (body.action === 'open') {
        const baseline = events.findLast((e) => e.kind === 'baseline');
        const current = head && allowed(head) ? head : null;
        return {
          head: current,
          current: current ? read(current) : null,
          baseline:
            baseline?.kind === 'baseline' && allowed(baseline.version) ? baseline.version : null,
          versions: committed
            .filter((c) => allowed(c.version))
            .map((c) => ({ version: c.version, asOf: read(c.version).asOf })),
          pending: drafts
            .filter(
              (d) =>
                d.parent === head &&
                (!head || allowed(head)) &&
                d.expires > now() &&
                !committed.some((c) => c.draft === d.draft)
            )
            .map((d) => ({ draft: d.draft, expires: d.expires, asOf: d.input.asOf }))
        };
      }
      if (body.action === 'prepare') {
        if (body.parent !== head || (head && !allowed(head))) throw Error('Stale baseline');
        const d: Draft = {
          kind: 'draft',
          draft: randomUUID(),
          parent: head,
          input: body.input,
          expires: now() + 86400000,
          preview: version(body.input, head)
        };
        await append(d);
        return { draft: d.draft, expires: d.expires, totals: balances(d.input) };
      }
      if (body.action === 'review' || body.action === 'confirm') {
        const d = drafts.find((x) => x.draft === body.draft);
        if (
          !d ||
          !allowed(d.preview) ||
          (d.parent && !allowed(d.parent)) ||
          version(d.input, d.parent) !== d.preview
        )
          throw Error('Unknown draft');
        if (body.action === 'confirm' && body.preview !== d.preview) throw Error('Wrong preview');
        const prior = committed.find((c) => c.draft === d.draft);
        if (prior) return { version: prior.version, duplicate: true };
        if (d.expires <= now() || d.parent !== head) throw Error('Stale draft');
        const reviewed = events.some(
          (e) => e.kind === 'review' && e.draft === d.draft && e.version === d.preview
        );
        if (body.action === 'review') {
          if (!reviewed) await append({ kind: 'review', draft: d.draft, version: d.preview });
          return { ...d, totals: balances(d.input) };
        }
        if (!reviewed) throw Error('Review required');
        await append({ kind: 'confirm', draft: d.draft, version: d.preview });
        return { version: d.preview, duplicate: false };
      }
      if (body.action === 'compare') {
        if (new Set(body.months).size !== body.months.length) throw Error('Duplicate month');
        const original = read(body.original),
          current = read(body.current);
        if (current.asOf < original.asOf) throw Error('Reversed dates');
        return {
          original: body.original,
          current: body.current,
          ...review(original, current, body.months, current.valuationChange?.cents ?? null)
        };
      }
      const input = read(body.version);
      if (body.action === 'baseline') {
        await append({ kind: 'baseline', version: body.version });
        return { baseline: body.version };
      }
      if (body.action === 'overview') {
        const selected = body.holdings.map((id) => {
          const v = holdings.find((x) => x.versionId === id);
          if (!v) throw Error('Unknown snapshot');
          return v;
        });
        return { version: body.version, ...overview(input, selected) };
      }
      const detail = monthView(input, body.month);
      const history = events.flatMap((e) =>
        e.kind === 'resolve' && e.version === body.version && e.month === body.month
          ? [e.handled]
          : []
      );
      if (body.action === 'resolve' && history.at(-1) !== body.handled) {
        await append({
          kind: 'resolve',
          version: body.version,
          month: body.month,
          handled: body.handled
        });
        history.push(body.handled);
      }
      return { version: body.version, detail, history };
    }
  );
}
