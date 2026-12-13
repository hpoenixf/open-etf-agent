type TraceScope = {
  allowedTools?: readonly string[];
  allowedSourceIds?: readonly string[];
  allowedDocuments?: readonly string[];
};
interface ProposalFacts {
  missingFields: string[];
  extraFieldCount: number;
  numericFinite?: boolean;
  zeroBaseline?: boolean;
  baselineType?: string;
  currentType?: string;
  baselineUnitType?: string;
  currentUnitType?: string;
  unitsEqual?: boolean;
  baselineUnitPatternValid?: boolean;
  arithmeticFinite?: boolean;
  knownDocument?: boolean;
  pageInRange?: boolean;
  textType?: string;
  textBytes?: number;
  sourceIdsIsArray?: boolean;
  sourceCount?: number;
  unknownSourceCount?: number;
}
type ProposalTrace =
  | { kind: 'final'; textBytes: number }
  | { kind: 'unsupported' }
  | {
      kind: 'calls';
      calls: { index: number; name: string; identityAccepted: boolean; facts: ProposalFacts }[];
    };
const record = (input: unknown): input is Record<string, unknown> =>
  !!input && typeof input === 'object' && !Array.isArray(input);
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const required: Record<string, string[]> = {
  read_page: ['documentId', 'page'],
  read_result: ['resultRef'],
  read_note: ['resultRef'],
  calculate_change: ['baseline', 'current', 'baselineUnit', 'currentUnit'],
  save_report: ['text', 'sourceIds']
};
export function projectProposalTrace(
  proposal: unknown,
  { allowedTools = [], allowedSourceIds = [], allowedDocuments = [] }: TraceScope = {}
): ProposalTrace {
  if (!record(proposal)) return { kind: 'unsupported' };
  if (proposal?.kind === 'final')
    return {
      kind: 'final',
      textBytes: typeof proposal.text === 'string' ? Buffer.byteLength(proposal.text) : 0
    };
  if (proposal?.kind !== 'calls' || !Array.isArray(proposal.calls)) return { kind: 'unsupported' };
  return {
    kind: 'calls',
    calls: proposal.calls.map((value: unknown, index) => {
      const call = record(value) ? value : {};
      const name = typeof call.name === 'string' ? call.name : '';
      const known = allowedTools.includes(name);
      const fields = Object.hasOwn(required, name) ? required[name] : [];
      const args = record(call.arguments) ? call.arguments : {};
      const keys = Object.keys(args);
      const facts: ProposalFacts = {
        missingFields: fields.filter((key) => !Object.hasOwn(args, key)),
        extraFieldCount: keys.filter((key) => !fields.includes(key)).length
      };
      if (name === 'calculate_change')
        Object.assign(facts, {
          numericFinite: isFiniteNumber(args.baseline) && isFiniteNumber(args.current),
          zeroBaseline: args.baseline === 0,
          baselineType: typeof args.baseline,
          currentType: typeof args.current,
          baselineUnitType: typeof args.baselineUnit,
          currentUnitType: typeof args.currentUnit,
          unitsEqual: args.baselineUnit === args.currentUnit,
          baselineUnitPatternValid:
            typeof args.baselineUnit === 'string' &&
            /^[A-Za-z][A-Za-z0-9 /%_-]{0,39}$/.test(args.baselineUnit),
          arithmeticFinite:
            isFiniteNumber(args.baseline) &&
            isFiniteNumber(args.current) &&
            [
              args.current - args.baseline,
              args.current / args.baseline,
              (args.current - args.baseline) / args.baseline
            ].every(Number.isFinite)
        } satisfies Partial<ProposalFacts>);
      if (name === 'read_page')
        Object.assign(facts, {
          knownDocument:
            typeof args.documentId === 'string' && allowedDocuments.includes(args.documentId),
          pageInRange:
            typeof args.page === 'number' &&
            Number.isSafeInteger(args.page) &&
            args.page >= 1 &&
            args.page <= 2
        } satisfies Partial<ProposalFacts>);
      if (name === 'save_report')
        Object.assign(facts, {
          textType: typeof args.text,
          textBytes: typeof args.text === 'string' ? Buffer.byteLength(args.text) : 0,
          sourceIdsIsArray: Array.isArray(args.sourceIds),
          sourceCount: Array.isArray(args.sourceIds) ? args.sourceIds.length : 0,
          unknownSourceCount: Array.isArray(args.sourceIds)
            ? args.sourceIds.filter((id) => !allowedSourceIds.includes(id)).length
            : 0
        } satisfies Partial<ProposalFacts>);
      return {
        index,
        name: known ? name : 'unsupported-tool',
        identityAccepted:
          typeof call.id === 'string' &&
          call.id.length > 0 &&
          call.id.length <= 200 &&
          !/[\u0000-\u001f]/.test(call.id),
        facts
      };
    })
  };
}
