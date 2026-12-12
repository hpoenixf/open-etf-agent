import { webProvenanceSha256 } from '../web-source.mjs';
import { sha256 } from '../source.mjs';

type ResultPrefix = 'result' | 'derived' | 'note' | 'calculation';
export type ResultRef<Prefix extends ResultPrefix = ResultPrefix> = `${Prefix}:sha256:${string}`;
type SourceFields = Readonly<{
  sourceId: string;
  documentId: string;
  name: string;
  version: string;
  page: number;
  sha256: string;
  mediaType: 'text/plain; charset=utf-8';
}>;
type SourceIdentity = SourceFields & Readonly<{ webSha256?: string; pdfEvidenceSha256?: string }>;
type SourceIdentityInput = SourceFields &
  Readonly<{ web?: unknown; pdf?: Readonly<{ cell?: unknown; tables?: unknown }> | null }>;
type SourceDescriptorBase = SourceIdentity &
  Readonly<{ kind: 'source'; resultRef: ResultRef<'result'> }>;
export type SourceDescriptor = SourceDescriptorBase &
  Readonly<{ recordPath: string; recordSha256: string }>;
type DerivedDescriptor = Readonly<{ kind: 'derived'; resultRef: ResultRef<'derived'> }>;
type UnknownRecord = Readonly<Record<string, unknown>>;
type ChildHandoff = UnknownRecord &
  Readonly<{
    schemaVersion: 'child-execution-handoff@1';
    derived: true;
    runId: string;
    parentRunId: string;
    rootId: string;
    callId?: unknown;
    methodDescriptor: Readonly<{ id: string; version: string }>;
    summary: string;
  }>;
export type DerivedResult = Readonly<{
  runId: string;
  rootId: string;
  call: Readonly<{
    id: string;
    name: 'delegate_child' | 'inspect_child';
    arguments: UnknownRecord;
  }>;
  value: UnknownRecord &
    Readonly<{ sources: readonly unknown[]; child: ChildHandoff; childControl?: unknown }>;
}>;
export type ResultReferenceBasis =
  | Pick<SourceDescriptor, 'kind' | 'sourceId' | 'resultRef'>
  | Readonly<{ kind: 'derived'; resultRef: ResultRef<'derived'> }>
  | Readonly<{ kind: 'note'; resultRef: ResultRef<'note'> }>
  | Readonly<{ kind: 'calculation'; resultRef: ResultRef<'calculation'> }>;
type ResultSelection = Readonly<{ offset: number; limit: number }>;
type ComparisonRow = Readonly<{
  id: string;
  value: number | null;
  unit: string | null;
  currency: string | null;
  dataAsOf: string | null;
}>;

// The Record views only help access candidate properties. All persisted identity
// is accepted or refused by the validators below, not by this structural view.
const asRecord = (value: unknown) => value as UnknownRecord | null | undefined;
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const resultRef = <Prefix extends ResultPrefix>(
  prefix: Prefix,
  digest: string
): ResultRef<Prefix> => `${prefix}:sha256:${digest}`;

export const identityKeys = [
  'sourceId',
  'documentId',
  'name',
  'version',
  'page',
  'sha256',
  'mediaType'
] as const;
const identity = (source: SourceIdentityInput): SourceIdentity => ({
  ...(Object.fromEntries(identityKeys.map((key) => [key, source[key]])) as SourceFields),
  ...(source.web ? { webSha256: webProvenanceSha256(source.web) } : {}),
  ...(source.pdf?.cell || source.pdf?.tables
    ? { pdfEvidenceSha256: sha256(JSON.stringify(source.pdf)) }
    : {})
});
export const refPattern = /^(?:result|calculation|note|derived):sha256:[a-f0-9]{64}$/;
export const exact = <Key extends string>(
  value: unknown,
  keys: readonly Key[]
): value is Readonly<Record<Key, unknown>> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys.slice().sort().join(',');
export const validSelection = (value: unknown): value is ResultSelection =>
  exact(value, ['offset', 'limit']) &&
  safeInteger(value.offset) &&
  value.offset >= 0 &&
  value.offset < 32 &&
  safeInteger(value.limit) &&
  value.limit >= 1 &&
  value.limit <= 32;
export function comparisonRows(text: string): readonly ComparisonRow[] {
  const value: unknown = JSON.parse(text);
  if (
    !exact(value, ['schemaVersion', 'synthetic', 'rows']) ||
    value.schemaVersion !== 'comparison-table@1' ||
    value.synthetic !== true ||
    !Array.isArray(value.rows) ||
    value.rows.length < 1 ||
    value.rows.length > 32
  )
    throw new Error('Unsupported comparison table');
  const ids = new Set<string>();
  const rows: readonly unknown[] = value.rows;
  for (const row of rows) {
    if (
      !exact(row, ['id', 'value', 'unit', 'currency', 'dataAsOf']) ||
      typeof row.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(row.id) ||
      ids.has(row.id) ||
      !(row.value === null || Number.isFinite(row.value)) ||
      !(
        row.unit === null ||
        (typeof row.unit === 'string' && /^[A-Za-z][A-Za-z0-9 /%_-]{0,39}$/.test(row.unit))
      ) ||
      !(
        row.currency === null ||
        (typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency))
      ) ||
      !(
        row.dataAsOf === null ||
        (typeof row.dataAsOf === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(row.dataAsOf) &&
          Number.isFinite(Date.parse(row.dataAsOf)) &&
          new Date(row.dataAsOf).toISOString().slice(0, 10) === row.dataAsOf)
      )
    )
      throw new Error('Invalid comparison row');
    ids.add(row.id);
  }
  return rows as readonly ComparisonRow[];
}
// Describe only the fields probed by the existing short-circuit validation.
// Values remain unknown until the corresponding test below succeeds.
type CandidateDerived = Readonly<{
  runId?: unknown;
  rootId?: unknown;
  call?: Readonly<{ id?: unknown; name?: unknown; arguments?: UnknownRecord | null }> | null;
  value?: Readonly<{
    sources?: unknown;
    child?: Readonly<{
      schemaVersion?: unknown;
      derived?: unknown;
      runId?: unknown;
      methodDescriptor?: Readonly<{ id?: unknown; version?: unknown }> | null;
      summary?: unknown;
      parentRunId?: unknown;
      rootId?: unknown;
      callId?: unknown;
    }> | null;
    childControl?: Readonly<{
      action?: unknown;
      childRunId?: unknown;
      spawnCallId?: unknown;
    }> | null;
  }> | null;
}>;

export function validateDerived(input: unknown): DerivedResult {
  const value = input as CandidateDerived;
  if (
    !exact(value, ['runId', 'rootId', 'call', 'value']) ||
    typeof value.runId !== 'string' ||
    typeof value.rootId !== 'string' ||
    !value.runId ||
    !value.rootId ||
    !exact(value.call, ['id', 'name', 'arguments']) ||
    (value.call.name !== 'delegate_child' && value.call.name !== 'inspect_child') ||
    typeof value.call.id !== 'string' ||
    !value.call.arguments ||
    typeof value.call.arguments !== 'object' ||
    Array.isArray(value.call.arguments) ||
    !value.value ||
    !Array.isArray(value.value.sources) ||
    value.value.child?.schemaVersion !== 'child-execution-handoff@1' ||
    value.value.child.derived !== true ||
    typeof value.value.child.runId !== 'string' ||
    !value.value.child.runId ||
    typeof value.value.child.methodDescriptor?.id !== 'string' ||
    typeof value.value.child.methodDescriptor?.version !== 'string' ||
    typeof value.value.child.summary !== 'string' ||
    value.value.child.parentRunId !== value.runId ||
    value.value.child.rootId !== value.rootId ||
    (value.call.name === 'delegate_child'
      ? value.value.child.callId !== value.call.id
      : value.call.arguments.childRunId !== value.value.child.runId ||
        value.value.childControl?.action !== 'inspect' ||
        value.value.childControl.childRunId !== value.value.child.runId ||
        value.value.childControl.spawnCallId !== value.value.child.callId)
  )
    throw new Error('Invalid derived result identity');
  return structuredClone(value as DerivedResult);
}
export function derivedDescriptor(value: unknown): DerivedDescriptor {
  validateDerived(value);
  return {
    kind: 'derived',
    resultRef: resultRef(
      'derived',
      sha256(
        JSON.stringify(value, (_, raw: unknown) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
          const fields = asRecord(raw)!;
          return Object.fromEntries(
            Object.keys(fields)
              .sort()
              .map((key) => [key, fields[key]])
          );
        })
      )
    )
  };
}

export function sourceDescriptor(value: SourceIdentityInput): SourceDescriptorBase {
  const fields = identity(value);
  return {
    kind: 'source',
    ...fields,
    resultRef: resultRef('result', sha256(JSON.stringify(fields)))
  };
}
export function validateSourceDescriptor(input: unknown): SourceDescriptor {
  const item = asRecord(input);
  const keys = [
    ...identityKeys,
    'kind',
    'resultRef',
    'recordPath',
    'recordSha256',
    ...(item?.webSha256 !== undefined ? ['webSha256'] : []),
    ...(item?.pdfEvidenceSha256 !== undefined ? ['pdfEvidenceSha256'] : [])
  ];
  if (
    item?.webSha256 !== undefined &&
    (typeof item.webSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.webSha256))
  )
    throw new Error('Corrupt Web source identity');
  if (
    item?.pdfEvidenceSha256 !== undefined &&
    (typeof item.pdfEvidenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.pdfEvidenceSha256))
  )
    throw new Error('Corrupt PDF source identity');
  if (
    !exact(item, keys) ||
    item.kind !== 'source' ||
    typeof item.resultRef !== 'string' ||
    typeof item.recordSha256 !== 'string' ||
    typeof item.sha256 !== 'string' ||
    !/^result:sha256:[a-f0-9]{64}$/.test(item.resultRef) ||
    item.recordPath !== recordPath(item.resultRef) ||
    !/^[a-f0-9]{64}$/.test(item.recordSha256) ||
    !/^[a-f0-9]{64}$/.test(item.sha256) ||
    !safeInteger(item.page) ||
    item.page < 1 ||
    ['sourceId', 'documentId', 'name', 'version', 'mediaType'].some((k) => {
      const field = item[k];
      return (
        typeof field !== 'string' || !field || field.length > 200 || /[\u0000-\u001f]/.test(field)
      );
    }) ||
    item.mediaType !== 'text/plain; charset=utf-8'
  )
    throw new Error('Corrupt source index identity');
  const checked = item as SourceDescriptor;
  if (
    'result:sha256:' +
      sha256(
        JSON.stringify({
          ...identity(checked),
          ...(item.webSha256 !== undefined ? { webSha256: item.webSha256 } : {}),
          ...(item.pdfEvidenceSha256 !== undefined
            ? { pdfEvidenceSha256: item.pdfEvidenceSha256 }
            : {})
        })
      ) !==
    item.resultRef
  )
    throw new Error('Corrupt source index identity');
  return structuredClone(checked);
}
export function recordPath(ref: string): string {
  return 'results/' + ref.split(':').at(-1) + '.json';
}
// Pure interpretation of a Result-owner basis, never a lookup in a later index.
export function reportReferenceIssue(
  args: Readonly<{ text: string; sourceIds: readonly string[] }>,
  basis: readonly ResultReferenceBasis[]
): 'REPORT_TYPED_REFERENCE_NOT_SOURCE' | 'REPORT_CITATION_OUT_OF_RANGE' | null {
  const sources = new Set(basis.filter((x) => x.kind === 'source').map((x) => x.sourceId));
  const refs = new Set<string>(basis.map((x) => x.resultRef));
  for (const id of args.sourceIds)
    if (!sources.has(id)) return refs.has(id) ? 'REPORT_TYPED_REFERENCE_NOT_SOURCE' : null;
  const count = basis.filter((x) => x.kind === 'calculation').length;
  for (const m of args.text.matchAll(/\[(C?)([0-9]+)\]/g)) {
    const n = Number(m[2]);
    if (n < 1 || n > (m[1] ? count : args.sourceIds.length)) return 'REPORT_CITATION_OUT_OF_RANGE';
  }
  return null;
}
