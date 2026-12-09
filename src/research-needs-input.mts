export const researchNeedStatuses = ['open', 'resolved', 'unresolved', 'not_needed'] as const;
export const researchNeedLimits = { items: 12, id: 32, need: 500, bytes: 8192 } as const;

type Status = (typeof researchNeedStatuses)[number];
type ResearchNeed = { id: string; need: string; status: Status };

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !/[\u0000\r\n]/u.test(value) &&
  Array.from(value).length <= max;

function fields<K extends string>(value: unknown, keys: readonly K[]): value is Record<K, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function isStatus(value: unknown): value is Status {
  return researchNeedStatuses.some((status) => status === value);
}

// The same parser binds tool arguments to receipts during authoring and cold readback.
export function parseResearchNeeds(args: unknown): ResearchNeed[] | null {
  const limits = researchNeedLimits;
  if (
    !fields(args, ['items']) ||
    !Array.isArray(args.items) ||
    !args.items.length ||
    args.items.length > limits.items
  )
    return null;

  const ids = new Set<string>();
  const items: ResearchNeed[] = [];
  const proposed: readonly unknown[] = args.items;
  for (const item of proposed) {
    if (
      !fields(item, ['id', 'need', 'status']) ||
      !isText(item.id, limits.id) ||
      ids.has(item.id) ||
      !isText(item.need, limits.need) ||
      !isStatus(item.status)
    )
      return null;
    ids.add(item.id);
    items.push({ id: item.id, need: item.need, status: item.status });
  }
  return Buffer.byteLength(JSON.stringify({ items })) <= limits.bytes ? items : null;
}
