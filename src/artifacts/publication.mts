import { validatePublicReportAssessment } from '../report-assessment.mjs';
import { createHash } from 'node:crypto';

// Text-only adaptation of the original Publication contract. Not an Artifact receipt.
export const PUBLICATION_BINDING = Object.freeze({ id: 'publication', version: 'publication@1' });
// Complete UTF-8 display text, separate from transport and JSON envelope bytes.
export const PUBLICATION_TEXT_MAX_BYTES = 256 * 1024;
type Wire = Record<string, unknown>;
export type PublicationReceipt = Readonly<{
  schemaVersion: 'publication-receipt@1';
  runId: string;
  rootId: string;
  blockId: 'answer';
  revision: 1 | 2 | 3;
  deliveryOrdinal: 1;
  payloadHash: string;
  bindingHash: string;
}>;
export type Publication = Readonly<{
  schemaVersion: 'publication@1';
  runId: string;
  rootId: string;
  blockId: 'answer';
  content: Readonly<{
    type: 'text';
    text: string;
    assessment?: ReturnType<typeof validatePublicReportAssessment>;
  }>;
  payloadHash: string;
}>;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const object = (value: unknown): value is Wire =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function fields(
  value: unknown,
  names: readonly string[],
  code = 'INVALID_PUBLICATION'
): asserts value is Wire {
  if (!object(value) || Object.keys(value).sort().join(',') !== [...names].sort().join(','))
    fail(code);
}
function freeze<T extends Wire>(value: T): Readonly<T> {
  for (const child of Object.values(value)) if (object(child)) freeze(child);
  return Object.freeze(value);
}
export function preparePublication(input: unknown): Publication {
  fields(input, [
    'runId',
    'rootId',
    'text',
    ...(!object(input) || input.assessment === undefined ? [] : ['assessment'])
  ]);
  if (
    !id(input.runId) ||
    !id(input.rootId) ||
    typeof input.text !== 'string' ||
    !input.text.trim() ||
    Buffer.byteLength(input.text) > PUBLICATION_TEXT_MAX_BYTES ||
    input.text.includes('\0') ||
    Buffer.from(input.text).toString('utf8') !== input.text
  )
    fail('INVALID_PUBLICATION');
  const content = {
    type: 'text' as const,
    text: input.text,
    ...(input.assessment === undefined
      ? {}
      : { assessment: validatePublicReportAssessment(input.assessment, input.text) })
  };
  return freeze<Publication>({
    schemaVersion: 'publication@1',
    runId: input.runId,
    rootId: input.rootId,
    blockId: 'answer',
    content,
    payloadHash: sha(JSON.stringify(content))
  });
}
export function validatePublication(value: unknown): Publication {
  fields(value, ['schemaVersion', 'runId', 'rootId', 'blockId', 'content', 'payloadHash']);
  fields(value.content, [
    'type',
    'text',
    ...(!object(value.content) || value.content.assessment === undefined ? [] : ['assessment'])
  ]);
  const expected = preparePublication({
    runId: value.runId,
    rootId: value.rootId,
    text: value.content.text,
    ...(value.content.assessment === undefined ? {} : { assessment: value.content.assessment })
  });
  if (
    value.schemaVersion !== expected.schemaVersion ||
    value.blockId !== expected.blockId ||
    value.content.type !== 'text' ||
    value.payloadHash !== expected.payloadHash
  )
    fail('INVALID_PUBLICATION_IDENTITY');
  return expected;
}
export function validatePublicationReceipt(value: unknown): PublicationReceipt {
  const code = 'PUBLICATION_IDENTITY_UNAVAILABLE';
  fields(
    value,
    [
      'schemaVersion',
      'runId',
      'rootId',
      'blockId',
      'revision',
      'deliveryOrdinal',
      'payloadHash',
      'bindingHash'
    ],
    code
  );
  if (
    value.schemaVersion !== 'publication-receipt@1' ||
    !id(value.runId) ||
    !id(value.rootId) ||
    value.blockId !== 'answer' ||
    typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    value.revision > 3 ||
    value.deliveryOrdinal !== 1 ||
    !hash(value.payloadHash) ||
    !hash(value.bindingHash)
  )
    fail(code);
  return freeze(structuredClone(value)) as PublicationReceipt;
}
export function committedPublicationEvent(value: unknown) {
  if (!object(value)) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
  const receipt = validatePublicationReceipt(value.receipt);
  if (!object(value.content)) fail('INVALID_PUBLICATION');
  const prepared = preparePublication({
    runId: receipt.runId,
    rootId: receipt.rootId,
    text: value.content?.text,
    ...(value.content?.assessment === undefined ? {} : { assessment: value.content.assessment })
  });
  if (prepared.payloadHash !== receipt.payloadHash || value.content.type !== 'text')
    fail('PUBLICATION_IDENTITY_UNAVAILABLE');
  return {
    type: 'publication-committed' as const,
    receipt: structuredClone(receipt),
    content: structuredClone(prepared.content)
  };
}
