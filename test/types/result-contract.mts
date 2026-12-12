import {
  comparisonRows,
  derivedDescriptor,
  reportReferenceIssue,
  sourceDescriptor,
  validateDerived,
  validateSourceDescriptor,
  validSelection,
  type ResultRef,
  type ResultReferenceBasis,
  type SourceDescriptor
} from '../../src/artifacts/result-contract.mts';

declare const input: unknown;
const accepted: SourceDescriptor = validateSourceDescriptor(input);
const original: ResultRef<'result'> = sourceDescriptor(accepted).resultRef;
const derived: ResultRef<'derived'> = derivedDescriptor(validateDerived(input)).resultRef;
const basis: ResultReferenceBasis[] = [accepted, { kind: 'derived', resultRef: derived }];
void reportReferenceIssue({ sourceIds: [accepted.sourceId], text: 'Reference [1].' }, basis);
if (validSelection(input)) {
  const offset: number = input.offset;
  void offset;
}
const selected = comparisonRows('[]');
void [original, selected];

// @ts-expect-error a derived reference cannot be used as a source descriptor
const asOriginal: ResultRef<'result'> = derived;
void asOriginal;
// @ts-expect-error a source entry requires an actual source identity
basis.push({ kind: 'source', resultRef: original });
// @ts-expect-error a source pointer uses its validated media type
sourceDescriptor({ ...accepted, mediaType: 'application/pdf' });
// @ts-expect-error a calculation reference is not a note
basis.push({ kind: 'note', resultRef: 'calculation:sha256:fixture' });
