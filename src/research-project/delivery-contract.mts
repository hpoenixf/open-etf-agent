export const RESEARCH_DELIVERY_LIMITS = Object.freeze({
  parts: 32,
  textBytes: 65536,
  partBytes: 786432,
  totalBytes: 8388608,
  citations: 8,
  charts: 4
});

type DeliveryArguments = {
  partId: string;
  text: string;
  sourceRefs: string[];
  chartCallIds: string[];
};

export function validDeliveryId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
    !value.includes('://')
  );
}

export function exactDeliveryFields<K extends string>(
  value: unknown,
  names: readonly K[]
): value is Record<K, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === [...names].sort().join(',')
  );
}

function validRefs(value: unknown, maximum: number): value is string[] {
  if (!Array.isArray(value) || value.length > maximum) return false;
  const refs: readonly unknown[] = value;
  return (
    new Set(refs).size === refs.length &&
    !refs.some(
      (ref) =>
        typeof ref !== 'string' ||
        !ref ||
        Buffer.byteLength(ref) > 300 ||
        /[\u0000-\u001f]/.test(ref)
    )
  );
}

// Shared by the live tool and Session's persisted delivery reconstruction.
export function validateDeliveryArguments(args: unknown): DeliveryArguments {
  if (
    !exactDeliveryFields(args, ['partId', 'text', 'sourceRefs', 'chartCallIds']) ||
    !validDeliveryId(args.partId) ||
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    !args.text.isWellFormed() ||
    args.text.includes('\0') ||
    Buffer.byteLength(args.text) > RESEARCH_DELIVERY_LIMITS.textBytes ||
    !validRefs(args.sourceRefs, RESEARCH_DELIVERY_LIMITS.citations) ||
    !validRefs(args.chartCallIds, RESEARCH_DELIVERY_LIMITS.charts)
  ) {
    const code = 'INVALID_DELIVERY_PART';
    throw Object.assign(new Error(code), { code });
  }
  // Preserve the legacy returned clone, including ordering and field values.
  const validated: DeliveryArguments = args as DeliveryArguments;
  return structuredClone(validated);
}
