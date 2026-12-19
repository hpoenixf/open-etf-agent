import { z } from 'zod';
import { compareReports } from '../research-project/report-change.mts';
import { discipline } from '../schedule/watch-discipline.mts';
import { fundKey, identity } from './interests.mts';

const id = z.string().trim().min(1);
const board = z.strictObject({
  asOf: z.iso.date(),
  version: id,
  entries: z.array(
    z.strictObject({
      fund: identity,
      current: id.nullable(),
      previous: id.nullable(),
      rule: id.nullable()
    })
  ),
  arrivals: z.array(
    z.strictObject({ fund: identity, source: id, received: z.iso.datetime(), report: id })
  )
});
export type EvidenceHost = { authorize: (id: string) => boolean; read: (id: string) => unknown };
export function reviewBoard(input: unknown, host: EvidenceHost) {
  const { asOf, version, entries, arrivals } = board.parse(input);
  const groups = ['breach', 'review', 'changed', 'unchanged', 'insufficient'] as const;
  type Reason = (typeof groups)[number];
  const rows = new Map<
    string,
    { key: string; reasons: Reason[]; evidence: { id: string; text: string }[] }
  >();
  for (const e of entries) {
    const key = fundKey(e.fund);
    const refs = [e.current, e.previous, e.rule].filter((v): v is string => !!v);
    if (refs.some((ref) => !host.authorize(ref))) continue;
    const row = rows.get(key) ?? {
      key,
      reasons: [] as Reason[],
      evidence: [] as { id: string; text: string }[]
    };
    const mark = (reason: Reason) => {
      if (!row.reasons.includes(reason)) row.reasons.push(reason);
    };
    if (!e.current) mark('insufficient');
    else {
      const result = compareReports({
        previous: e.previous,
        current: e.current,
        authorize: host.authorize,
        read: host.read
      });
      if (result.status === 'unavailable') continue;
      const reports = 'previous' in result ? [result.previous, result.current] : [result.current];
      if (
        reports.some(
          (r) =>
            r.instrument !== e.fund.market + ':' + e.fund.code ||
            r.share !== e.fund.share ||
            r.published > asOf
        )
      )
        throw Error('Report outside scope');
      for (const r of reports)
        row.evidence.push({
          id: r.version,
          text: r.cutoff + ' · ' + (r.evidence?.source ?? '缺少出处') + '\n' + r.text
        });
      if (result.current.cutoff !== asOf || result.status !== 'compared') mark('insufficient');
      else {
        if (result.conclusion === 'review') mark('review');
        if (result.changed || result.conclusion === 'changed') mark('changed');
        if (!row.reasons.length) mark('unchanged');
      }
    }
    if (e.rule) {
      const binding = z
        .strictObject({ fund: identity, asOf: z.iso.date(), input: z.unknown() })
        .parse(host.read(e.rule));
      if (fundKey(binding.fund) !== key || binding.asOf !== asOf) throw Error('Rule outside scope');
      const fact = discipline(binding.input);
      if (fact.status === 'breach') mark('breach');
      if (fact.status === 'review') mark('insufficient');
      row.evidence.push({
        id: e.rule,
        text:
          fact.rule.version +
          ' · ' +
          fact.rule.source +
          ' · ' +
          fact.rule.kind +
          ' · ' +
          fact.snapshot.version +
          ' · ' +
          fact.snapshot.source +
          ' · ' +
          (fact.actualPercent ?? '未知') +
          '% / ' +
          fact.rule.limit +
          '%'
      });
    }
    rows.set(key, row);
  }
  const items = [...rows.values()].map((r) => {
    const reasons = r.reasons.filter((x) => x !== 'unchanged' || r.reasons.length === 1);
    const group = (['breach', 'review', 'insufficient', 'changed', 'unchanged'] as const).find(
      (g) => reasons.includes(g)
    )!;
    return {
      ...r,
      evidence: [...new Map(r.evidence.map((entry) => [entry.id, entry])).values()],
      reasons,
      group: group === 'breach' ? 'review' : group
    };
  });
  const pending = arrivals
    .filter(
      (a) => a.received.slice(0, 10) > asOf && rows.has(fundKey(a.fund)) && host.authorize(a.report)
    )
    .map((a) => ({ ...a, pending: true }));
  return {
    asOf,
    version,
    items,
    pending,
    total: items.length,
    covered: items.filter((r) => !r.reasons.includes('insufficient')).length,
    counts: Object.fromEntries(
      ['review', 'changed', 'unchanged', 'insufficient'].map((g) => [
        g,
        items.filter((r) => r.group === g).length
      ])
    )
  };
}
