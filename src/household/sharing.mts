import { z } from 'zod';
import { id } from './facts.mts';
import { entityView, type Ledger } from './entity-view.mts';

export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const subject = z.string().regex(/^u-[a-f0-9]{64}$/);
const role = z.enum(['family', 'adviser', 'professional']);
const note = z.string().trim().min(1).max(300);
const audience = z.array(role).min(1).max(3);
const attachment = z.strictObject({ id, summary: note, roles: audience });
const item = z.strictObject({
  id,
  roles: audience,
  topic: note,
  objection: note.nullable(),
  resolution: note.nullable(),
  task: z.strictObject({ assignee: subject, due: z.iso.date() }).nullable(),
  attachments: z.array(attachment).max(8)
});
const unique = (v: string[]) => new Set(v).size === v.length;
export const meeting = z
  .strictObject({
    kind: z.literal('meeting'),
    id,
    date: z.iso.date(),
    items: z.array(item).min(1).max(32)
  })
  .refine(
    (m) =>
      unique(m.items.map((i) => i.id)) &&
      m.items.every(
        (i) => unique(i.attachments.map((a) => a.id)) && (!i.task || i.task.due >= m.date)
      )
  );
export type Meeting = z.infer<typeof meeting>;
const field = z.enum([
  'owner',
  'cents',
  'restricted',
  'topic',
  'objection',
  'resolution',
  'task',
  'attachments'
]);
export const grant = z
  .strictObject({
    kind: z.literal('grant'),
    id,
    recipient: subject,
    member: id.nullable(),
    role,
    purpose: z.enum(['asset-review', 'meeting-review']),
    target: hash,
    objects: z.array(id).min(1).max(32),
    fields: z.array(field).min(1).max(8),
    operations: z
      .array(z.enum(['read', 'export', 'complete']))
      .min(1)
      .max(3)
      .default(['read']),
    startsAt: z.int().positive(),
    expiresAt: z.int().positive()
  })
  .refine(
    (g) =>
      g.startsAt < g.expiresAt &&
      g.operations.includes('read') &&
      unique(g.operations) &&
      unique(g.objects) &&
      unique(g.fields)
  );
export type Grant = z.infer<typeof grant>;
export const sharedRequest = z.strictObject({
  action: z.literal('shared'),
  grant: hash,
  purpose: grant.shape.purpose,
  operation: z.enum(['read', 'export', 'complete']),
  channel: z.enum(['screen', 'history', 'cache', 'model', 'scheduled']).default('screen'),
  item: id.optional(),
  confirm: z.literal(true).optional()
});

// A grant selects an exact confirmed version. Assemble the allowed rows first.
// No original paths, totals, counts of hidden rows or unfiltered attachments.
export function materials(g: Grant, value: Ledger | Meeting) {
  const pick = (row: Record<string, unknown>) =>
    Object.fromEntries(
      g.fields.map((k) => {
        if (!Object.hasOwn(row, k)) throw Error('Invalid field');
        return [k, row[k]];
      })
    );
  if (value.kind === 'ledger') {
    if (g.purpose !== 'asset-review' || g.operations.includes('complete'))
      throw Error('Invalid purpose');
    const { legal } = entityView(value);
    return g.objects.map((id) => {
      const r = legal.find((a) => a.id === id && a.document);
      if (!r) throw Error('Invalid account');
      return { id, ...pick({ owner: r.owner, cents: r.cents, restricted: r.restricted }) };
    });
  }
  if (
    g.purpose !== 'meeting-review' ||
    (g.operations.includes('complete') && !g.fields.includes('task'))
  )
    throw Error('Invalid purpose');
  return g.objects.map((id) => {
    const r = value.items.find((i) => i.id === id && i.roles.includes(g.role));
    if (!r) throw Error('Invalid topic');
    return {
      id,
      ...pick({
        topic: r.topic,
        objection: r.objection,
        resolution: r.resolution,
        task: r.task,
        attachments: r.attachments
          .filter((a) => a.roles.includes(g.role))
          .map(({ id, summary }) => ({ id, summary }))
      })
    };
  });
}
