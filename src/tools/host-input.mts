import { REPORT_TEXT_MAX_BYTES } from '../artifacts/report.mts';

const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export function fail(message: string): never {
  throw new Error(message);
}
export type ReportInput = { text: string; sourceIds: string[]; attachmentIds?: unknown[] };

// The caller keeps the private failure brand. No other module may mint repair proofs.
export function validateReportShape(
  args: unknown,
  reportInputFail: (code: string) => never
): asserts args is ReportInput {
  const names = Object.hasOwn(args || {}, 'attachmentIds')
    ? ['text', 'sourceIds', 'attachmentIds']
    : ['text', 'sourceIds'];
  if (
    !object(args) ||
    Object.keys(args).length !== names.length ||
    names.some((k) => !Object.hasOwn(args, k))
  )
    reportInputFail('REPORT_ARGUMENT_FIELDS');
  if (
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    Buffer.byteLength(args.text) > REPORT_TEXT_MAX_BYTES
  )
    reportInputFail('REPORT_TEXT_INVALID');
  if (
    !Array.isArray(args.sourceIds) ||
    !args.sourceIds.length ||
    args.sourceIds.length > 64 ||
    new Set(args.sourceIds).size !== args.sourceIds.length ||
    args.sourceIds.some((id) => typeof id !== 'string')
  )
    reportInputFail('REPORT_SOURCE_IDS_INVALID');
  if (
    args.attachmentIds !== undefined &&
    (!Array.isArray(args.attachmentIds) ||
      args.attachmentIds.length > 16 ||
      new Set(args.attachmentIds).size !== args.attachmentIds.length)
  )
    reportInputFail('REPORT_ATTACHMENT_IDS_INVALID');
}

export const unitPattern = '^[A-Za-z][A-Za-z0-9 /%_-]{0,39}(?![\\s\\S])';
// These two builtin unions have disjoint property names. Root types repeat, never replace, their exact oneOf constraints.
export const explicitRootTypes = <S extends { oneOf: { properties: object }[] }>(schema: S) => ({
  ...schema,
  properties: Object.assign({}, ...schema.oneOf.map((branch) => branch.properties)) as Record<
    string,
    unknown
  >
});
export function fields<K extends string>(
  value: unknown,
  names: readonly K[]
): asserts value is Record<K, unknown> {
  if (
    !object(value) ||
    Object.keys(value).length !== names.length ||
    names.some((k) => !Object.hasOwn(value, k))
  )
    fail('Invalid argument fields');
}
export function originalReadWithSelection(
  args: unknown
): args is { resultRef: string; selection: { offset: number; limit: number } } {
  const selection = (args as { selection?: unknown } | null)?.selection;
  return (
    object(args) &&
    Object.keys(args).length === 2 &&
    Object.hasOwn(args, 'resultRef') &&
    Object.hasOwn(args, 'selection') &&
    typeof args.resultRef === 'string' &&
    /^result:sha256:[a-f0-9]{64}$/.test(args.resultRef) &&
    object(selection) &&
    Object.keys(selection).length === 2 &&
    Object.hasOwn(selection, 'offset') &&
    Object.hasOwn(selection, 'limit') &&
    safeInteger(selection.offset) &&
    selection.offset >= 0 &&
    safeInteger(selection.limit) &&
    selection.limit >= 1 &&
    selection.limit <= 4096
  );
}
export function validateCalculationInput(args: unknown, calculationFail: (code: string) => never) {
  if (Object.hasOwn(args || {}, 'resultRef')) {
    fields(args, ['resultRef', 'selection', 'baselineRow', 'currentRow']);
    // Result owns reference/selection availability. Extra top-level fields
    // still reject, including caller-supplied replacement numeric literals.
    return;
  }
  const names = ['baseline', 'current', 'baselineUnit', 'currentUnit'];
  if (!object(args) || Object.keys(args).some((k) => !names.includes(k)))
    calculationFail('CALC_ARGUMENT_FIELDS');
  if (names.some((k) => !Object.hasOwn(args, k))) calculationFail('CALC_REQUIRED_FIELD_MISSING');
  if (typeof args.baseline !== 'number' || typeof args.current !== 'number')
    calculationFail('CALC_NUMBER_TYPE');
  if (!Number.isFinite(args.baseline) || !Number.isFinite(args.current))
    calculationFail('CALC_NUMBER_NONFINITE');
  if (args.baseline === 0) calculationFail('CALC_BASELINE_ZERO');
  if (
    typeof args.baselineUnit !== 'string' ||
    typeof args.currentUnit !== 'string' ||
    !new RegExp(unitPattern).test(args.baselineUnit) ||
    !new RegExp(unitPattern).test(args.currentUnit)
  )
    calculationFail('CALC_UNIT_FORMAT');
  if (args.baselineUnit !== args.currentUnit) calculationFail('CALC_UNIT_MISMATCH');
  if (
    ![
      args.current - args.baseline,
      args.current / args.baseline,
      (args.current - args.baseline) / args.baseline
    ].every(Number.isFinite)
  )
    calculationFail('CALC_NUMERIC_OVERFLOW');
}
// These builtin consumers cannot be replaced by extensions. Check their explicit
// selection before Runtime activates plugins, creates a Run or reserves a model.
// This validates the grant; it never adds a tool to it. Compaction also uses the
// original-reference baseline, even when no separate contextBytes was selected.
export function assertWorkingInputToolSelection({
  allowedTools,
  contextBytes,
  compaction = false
}: {
  allowedTools?: readonly string[];
  contextBytes?: number;
  compaction?: boolean;
}) {
  const selected = (name: string) =>
    allowedTools === undefined || (Array.isArray(allowedTools) && allowedTools.includes(name));
  if (
    ((contextBytes !== undefined || compaction) && !selected('read_result')) ||
    (compaction && !selected('read_note'))
  ) {
    throw Object.assign(new Error('Working input requires selected original/note reread tools'), {
      code: 'WORKING_INPUT_TOOL_UNAVAILABLE'
    });
  }
}
