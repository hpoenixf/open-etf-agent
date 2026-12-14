import { sha256 } from '../artifacts/source.mts';
// Keep historical RegExp coercion without telling typed callers that the
// wire established an actual string. New Runtime notes use string hashes.
type SourceDependency = Readonly<
  Record<string, unknown> & { sourceId: string; resultRef: unknown }
>;
type MemoryDependency = Readonly<{
  libraryId: string;
  id: string;
  revision: number;
  sha256?: unknown;
}>;
export type DerivedWorkingNote = Readonly<{
  kind: 'derived-working-note';
  origin: 'derived-summary';
  semanticStatus: 'unreviewed';
  text: string;
  basisHash: unknown;
  sourceRefs: readonly SourceDependency[];
  memoryRefs: readonly MemoryDependency[];
  callIds: readonly string[];
}>;
type WireFields = Readonly<Record<string, unknown>>;
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const matches = (regex: RegExp, value: unknown): boolean => regex.test(value as string);

export function validateNote(input: unknown): DerivedWorkingNote {
  const value = structuredClone(input) as WireFields | null | undefined;
  if (
    !value ||
    value.kind !== 'derived-working-note' ||
    value.origin !== 'derived-summary' ||
    value.semanticStatus !== 'unreviewed' ||
    typeof value.text !== 'string' ||
    !value.text.trim() ||
    Buffer.byteLength(value.text) > 4096 ||
    !matches(/^[a-f0-9]{64}$/, value.basisHash) ||
    !Array.isArray(value.sourceRefs) ||
    value.sourceRefs.length > 64 ||
    !Array.isArray(value.memoryRefs) ||
    value.memoryRefs.length > 64 ||
    !Array.isArray(value.callIds) ||
    !value.callIds.length ||
    value.callIds.length > 64 ||
    value.callIds.some((id: unknown) => typeof id !== 'string' || !id || id.length > 200) ||
    new Set(value.callIds).size !== value.callIds.length
  )
    throw new Error('Invalid derived working note');
  for (const ref of value.sourceRefs as (WireFields | null | undefined)[])
    if (
      typeof ref?.sourceId !== 'string' ||
      !matches(/^result:sha256:[a-f0-9]{64}$/, ref.resultRef)
    )
      throw new Error('Invalid note original source ref');
  for (const ref of value.memoryRefs as (WireFields | null | undefined)[])
    if (
      typeof ref?.libraryId !== 'string' ||
      typeof ref.id !== 'string' ||
      !safeInteger(ref.revision) ||
      ref.revision < 1 ||
      (ref.sha256 !== undefined && !matches(/^[a-f0-9]{64}$/, ref.sha256))
    )
      throw new Error('Invalid note Memory dependency');
  if (!value.sourceRefs.length && !value.memoryRefs.length)
    throw new Error('Note needs Host-associated original or Memory refs');
  const allowed = [
    'kind',
    'text',
    'sourceRefs',
    'memoryRefs',
    'callIds',
    'basisHash',
    'origin',
    'semanticStatus'
  ];
  if (Object.keys(value).sort().join(',') !== allowed.sort().join(','))
    throw new Error('Invalid working note fields');
  return value as DerivedWorkingNote;
}
export const noteRef = (value: unknown): string =>
  'note:sha256:' + sha256(JSON.stringify({ kind: 'note', value }));
