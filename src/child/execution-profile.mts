import { normalizeChildMethod } from './runner.mts';
import { normalizeDocumentCatalog, sha256 } from '../artifacts/source.mts';

export type ScopeInput = {
  question?: unknown;
  documents?: unknown;
  documentCatalog?: unknown;
  execution?: unknown;
  projection?: unknown;
};
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    object(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]])
        )
      : x
  );
const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  object(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
export function normalizeChildExecution(input: unknown) {
  if (
    !exact(
      input,
      object(input) && input.schemaVersion === 'child-execution@2'
        ? ['schemaVersion', 'maxChildren', 'maxConcurrent', 'methods']
        : ['schemaVersion', 'maxChildren', 'methods']
    ) ||
    (input.schemaVersion !== 'child-execution@1' && input.schemaVersion !== 'child-execution@2') ||
    typeof input.maxChildren !== 'number' ||
    !Number.isSafeInteger(input.maxChildren) ||
    input.maxChildren < 1 ||
    input.maxChildren > 8 ||
    !Array.isArray(input.methods) ||
    !input.methods.length ||
    input.methods.length > 8
  )
    fail('INVALID_CHILD_EXECUTION');
  const maxConcurrent = input.maxConcurrent;
  if (
    input.schemaVersion === 'child-execution@2' &&
    (typeof maxConcurrent !== 'number' ||
      !Number.isSafeInteger(maxConcurrent) ||
      maxConcurrent < 1 ||
      maxConcurrent > input.maxChildren)
  )
    fail('INVALID_CHILD_CONCURRENCY');
  const methods = input.methods.map(normalizeChildMethod);
  if (new Set(methods.map((m) => m.id)).size !== methods.length) fail('DUPLICATE_CHILD_METHOD');
  return Object.freeze({
    schemaVersion: input.schemaVersion,
    maxChildren: input.maxChildren,
    ...(input.schemaVersion === 'child-execution@2'
      ? { maxConcurrent: maxConcurrent as number }
      : {}),
    methods: Object.freeze(methods)
  });
}
export function scope({ question, documents, documentCatalog, execution, projection }: ScopeInput) {
  if (projection !== undefined && projection !== 'host-context@1') fail('INVALID_CHILD_PROJECTION');
  const catalog =
      documentCatalog === undefined ? undefined : normalizeDocumentCatalog(documentCatalog),
    allowed = catalog?.documents.map((d: { id: string }) => d.id) ?? ['atlas-a', 'atlas-b'];
  if (
    typeof question !== 'string' ||
    !question.trim() ||
    (projection === undefined && Buffer.byteLength(question) > 16000) ||
    !Array.isArray(documents) ||
    !documents.length ||
    documents.length > 64 ||
    new Set(documents).size !== documents.length ||
    !documents.every((d: unknown): d is string => typeof d === 'string' && allowed.includes(d))
  )
    fail('INVALID_CHILD_EXECUTION_SCOPE');
  return {
    question,
    ...(projection === undefined ? {} : { projection }),
    documents: [...documents],
    ...(catalog ? { documentCatalog: catalog } : {}),
    execution: normalizeChildExecution(execution)
  };
}
export type SelectedScope = ReturnType<typeof scope>;
export function childExecutionBinding(input: ScopeInput) {
  return Object.freeze({
    id:
      object(input.execution) && input.execution.schemaVersion === 'child-execution@2'
        ? 'async-child-execution'
        : 'serial-child-execution',
    version: '1',
    contentSha256: sha256(canonical(scope(input)))
  });
}
export function select(value: unknown, selected: SelectedScope) {
  if (!exact(value, ['methodId', 'question', 'documents']))
    fail('INVALID_CHILD_EXECUTION_ARGUMENTS');
  const method = selected.execution.methods.find((m) => m.id === value.methodId);
  if (
    !method ||
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    (selected.projection === undefined &&
      Buffer.byteLength(value.question) > method.input.maxQuestionBytes) ||
    !Array.isArray(value.documents) ||
    !value.documents.length ||
    (selected.projection === undefined && value.documents.length > method.input.maxDocuments) ||
    new Set(value.documents).size !== value.documents.length ||
    !value.documents.every(
      (id: unknown): id is string => typeof id === 'string' && selected.documents.includes(id)
    )
  )
    fail('INVALID_CHILD_EXECUTION_ARGUMENTS');
  return {
    method,
    ...(selected.projection === undefined ? {} : { projection: selected.projection }),
    question: selected.question,
    localQuestion: value.question,
    documents: [...value.documents],
    ...(selected.documentCatalog ? { documentCatalog: selected.documentCatalog } : {})
  };
}
// A missing/wrong-shaped field is local input feedback, not permission to guess
// a method or document. Unknown identities, expanded fields and bounds stay hard.
export function inputShapeIssue(value: unknown, selected: SelectedScope) {
  const keys = ['methodId', 'question', 'documents'];
  if (!object(value) || Object.keys(value).some((k) => !keys.includes(k))) return null;
  const method = selected.execution.methods.find((m) => m.id === value.methodId);
  if (typeof value.methodId === 'string' && !method) return null;
  if (
    selected.projection === undefined &&
    typeof value.question === 'string' &&
    Buffer.byteLength(value.question) >
      (method?.input.maxQuestionBytes ??
        Math.min(...selected.execution.methods.map((m) => m.input.maxQuestionBytes)))
  )
    return null;
  if (typeof value.documents === 'string' && !selected.documents.includes(value.documents))
    return null;
  if (
    Array.isArray(value.documents) &&
    (value.documents.some((id) => typeof id === 'string' && !selected.documents.includes(id)) ||
      (selected.projection === undefined &&
        value.documents.length >
          (method?.input.maxDocuments ??
            Math.min(...selected.execution.methods.map((m) => m.input.maxDocuments)))) ||
      new Set(value.documents).size !== value.documents.length)
  )
    return null;
  for (const field of keys)
    if (!Object.hasOwn(value, field)) return { code: 'CHILD_ARGUMENT_REQUIRED', field };
  if (typeof value.methodId !== 'string')
    return { code: 'CHILD_ARGUMENT_SHAPE', field: 'methodId' };
  if (typeof value.question !== 'string' || !value.question.trim())
    return { code: 'CHILD_ARGUMENT_SHAPE', field: 'question' };
  if (
    !Array.isArray(value.documents) ||
    !value.documents.length ||
    value.documents.some((id) => typeof id !== 'string')
  )
    return { code: 'CHILD_ARGUMENT_SHAPE', field: 'documents' };
  return null;
}
