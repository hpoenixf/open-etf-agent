import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { digest, inspectPortfolioInput, isDay } from './model.mts';
import { money, type ScreenshotPage } from './screenshot-reader.mts';
import type { createPortfolioLedger } from './store.mts';

const keep = z
  .object({
    id: z.string(),
    decision: z.literal('keep'),
    code: z.string().regex(/^\d{6}$/),
    bucket: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    amount: z
      .string()
      .refine((v) => money(v) !== null)
      .nullable(),
    units: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/)
      .nullable()
  })
  .strict();
const review = z
  .object({
    asOf: z.string().refine(isDay),
    accountId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/),
    scope: z.enum(['whole-portfolio', 'account', 'unknown']),
    total: z
      .string()
      .refine((v) => money(v) !== null)
      .nullable(),
    rows: z
      .array(
        z.discriminatedUnion('decision', [
          keep,
          z
            .object({ id: z.string(), decision: z.literal('overlap'), duplicateOf: z.string() })
            .strict()
        ])
      )
      .min(1)
      .max(512)
  })
  .strict();

export function previewScreenshots(pages: readonly ScreenshotPage[]) {
  const rows = pages.flatMap((page) => page.rows);
  return {
    pages,
    possibleOverlaps: rows.flatMap((a, i) =>
      rows
        .slice(i + 1)
        .filter(
          (b) =>
            a.image !== b.image &&
            (a.original.code === b.original.code ||
              (a.original.name === b.original.name &&
                a.original.shareClass === b.original.shareClass))
        )
        .map((b) => [a.id, b.id])
    )
  };
}

export function reconcileScreenshots(pages: readonly ScreenshotPage[], changes: unknown) {
  const parsed = review.safeParse(changes);
  if (!parsed.success) throw Error('SCREENSHOT_REVIEW_REQUIRED');
  const correction = parsed.data;
  const rows = pages.flatMap((page) => page.rows);
  const selected = new Map(correction.rows.map((row) => [row.id, row]));
  if (
    !pages.length ||
    rows.length !== correction.rows.length ||
    selected.size !== rows.length ||
    rows.some((row) => !selected.has(row.id))
  )
    throw Error('SCREENSHOT_ROW_DECISION_REQUIRED');
  const positions = rows.flatMap((row) => {
    const edit = selected.get(row.id)!;
    if (edit.decision === 'overlap') {
      const target = rows.find((other) => other.id === edit.duplicateOf);
      if (
        !target ||
        target.image === row.image ||
        selected.get(target.id)?.decision !== 'keep' ||
        target.original.shareClass !== row.original.shareClass ||
        (target.original.code !== row.original.code && target.original.name !== row.original.name)
      )
        throw Error('SCREENSHOT_INVALID_OVERLAP');
      return [];
    }
    return [
      {
        fundCode: edit.code,
        bucket: edit.bucket,
        units: edit.units,
        valueCents: edit.amount === null ? null : money(edit.amount),
        nav: null,
        navDate: null
      }
    ];
  });
  if (!positions.length) throw Error('SCREENSHOT_ROW_DECISION_REQUIRED');
  const total = correction.total === null ? null : money(correction.total);
  const accountComplete =
    correction.scope !== 'unknown' &&
    total !== null &&
    pages.every(
      (p) =>
        !p.unmatched && p.asOf === correction.asOf && p.total !== null && money(p.total) === total
    ) &&
    positions.every((p) => p.valueCents !== null);
  const inspected = inspectPortfolioInput({
    schemaVersion: 'portfolio-import@1',
    currency: 'CNY',
    asOf: correction.asOf,
    complete: accountComplete && correction.scope === 'whole-portfolio',
    accounts: [
      {
        accountId: correction.accountId,
        complete: accountComplete,
        declaredTotalCents: total,
        positions
      }
    ]
  });
  return { ...inspected, correction, ...previewScreenshots(pages) };
}

type Ref = {
  sessionId: string;
  revision: number;
  draftId: string;
  inputSha256: string;
  version: string;
};
type Confirm = Ref & { reviewSha256: string };

// An object capability obtained by the authenticated caller owns the whole short
// session. The ledger independently re-authorizes each persistent operation.
export function screenshotSession<C extends object>(
  owner: C,
  ledger: ReturnType<typeof createPortfolioLedger<C>>,
  initial: readonly ScreenshotPage[],
  now: () => number = Date.now
) {
  const pages = structuredClone(initial),
    sessionId = randomUUID(),
    expiresAt = now() + 15 * 60_000;
  let current: Ref | undefined,
    reviewed: string | undefined,
    closed = false,
    busy = false,
    confirmed = false;
  function guard(actor: C, ref?: Ref) {
    if (actor !== owner) throw Error('SCREENSHOT_OWNER_REQUIRED');
    if (closed) throw Error('SCREENSHOT_CANCELLED');
    if (
      current &&
      (!ref ||
        ref.sessionId !== sessionId ||
        ref.revision !== current.revision ||
        ref.draftId !== current.draftId ||
        ref.inputSha256 !== current.inputSha256 ||
        ref.version !== current.version)
    )
      throw Error('SCREENSHOT_STALE');
    if (!current && ref) throw Error('SCREENSHOT_STALE');
  }
  async function serial<T>(
    actor: C,
    ref: Ref | undefined,
    action: () => Promise<T>,
    cancel = false
  ) {
    guard(actor, ref);
    if (busy) throw Error('SCREENSHOT_BUSY');
    if (!cancel && now() >= expiresAt) throw Error('SCREENSHOT_EXPIRED');
    busy = true;
    try {
      return await action();
    } finally {
      busy = false;
    }
  }
  return {
    preview(actor: C) {
      guard(actor, current);
      if (now() >= expiresAt) throw Error('SCREENSHOT_EXPIRED');
      return structuredClone(previewScreenshots(pages));
    },
    prepare(actor: C, changes: unknown, previous?: Ref) {
      return serial(actor, previous, async () => {
        if (confirmed) throw Error('SCREENSHOT_ALREADY_CONFIRMED');
        const result = reconcileScreenshots(pages, changes);
        if (current) {
          const cancelled = await ledger.cancel(actor, current);
          if (cancelled.status === 'denied') throw Error('SCREENSHOT_OWNER_REQUIRED');
          reviewed = undefined;
        }
        const draft = await ledger.prepare(actor, result.input);
        if (draft.status === 'denied') throw Error('SCREENSHOT_OWNER_REQUIRED');
        if (!('draftId' in draft)) throw Error('SCREENSHOT_ALREADY_IMPORTED');
        const revision = (current?.revision ?? 0) + 1;
        current = {
          sessionId,
          revision,
          draftId: draft.draftId,
          inputSha256: draft.inputSha256,
          version: digest({
            sessionId,
            revision,
            draftId: draft.draftId,
            pages,
            correction: result.correction,
            inputSha256: draft.inputSha256
          })
        };
        return {
          ref: { ...current },
          expiresAt: Math.min(expiresAt, draft.expiresAt),
          ...structuredClone(result)
        };
      });
    },
    review(actor: C, ref: Ref, acknowledge: string[]) {
      return serial(actor, ref, async () => {
        if (confirmed) throw Error('SCREENSHOT_ALREADY_CONFIRMED');
        const result = await ledger.review(actor, { ...current!, acknowledge: [...acknowledge] });
        if (!('reviewSha256' in result) || !result.reviewSha256)
          throw Error('SCREENSHOT_OWNER_REQUIRED');
        reviewed = result.reviewSha256;
        return { ...current!, reviewSha256: reviewed };
      });
    },
    confirm(actor: C, request: Confirm) {
      return serial(actor, request, async () => {
        if (!reviewed || request.reviewSha256 !== reviewed)
          throw Error('SCREENSHOT_REVIEW_REQUIRED');
        const result = await ledger.confirm(actor, { ...current!, reviewSha256: reviewed });
        if (result.status === 'denied') throw Error('SCREENSHOT_OWNER_REQUIRED');
        confirmed = true;
        return result;
      });
    },
    cancel(actor: C, ref?: Ref) {
      return serial(
        actor,
        ref,
        async () => {
          if (confirmed) throw Error('SCREENSHOT_ALREADY_CONFIRMED');
          if (current && (await ledger.cancel(actor, current)).status === 'denied')
            throw Error('SCREENSHOT_OWNER_REQUIRED');
          closed = true;
        },
        true
      );
    }
  };
}
