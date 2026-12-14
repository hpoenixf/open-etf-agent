// Compile-only checks through the public ABI, not an alternate store.
import { createResultStore, type ResultIndexEntry } from '../../src/artifacts/result-store.mts';
import { readChildSources } from '../../src/artifacts/child-results.mts';
import type { ResultRef, SourceDescriptor } from '../../src/artifacts/result-contract.mts';
import type { CalculationFact } from '../../src/core/calculation.mts';
import type { DerivedWorkingNote } from '../../src/runtime/working-note.mts';

declare const value: unknown;
declare const directory: string;
const store = await createResultStore({ directory, allowedDocuments: ['fixture'] });
const first: SourceDescriptor = await store.add(value);
const derived: ResultRef<'derived'> = (await store.addDerived(value)).resultRef;
const note: DerivedWorkingNote = await store.readNote((await store.addNote(value)).resultRef);
const calculation: CalculationFact = await store.readCalculation(
  (await store.addCalculation(value)).resultRef
);
const entries: ResultIndexEntry[] = await store.referenceBasis();
const child = await readChildSources({
  directory,
  allowedDocuments: ['fixture'],
  refs: [first.resultRef]
});
const text: string = child[0].text;
const comparison = await store.resolveComparison(value);
if (!comparison.available) {
  const reason: string = comparison.code;
  // @ts-expect-error a refused comparison cannot provide trusted operands
  void comparison.inputs.baseline;
  void reason;
} else {
  const operand: number = comparison.inputs.current;
  const binding: NonNullable<CalculationFact['binding']> = comparison.binding;
  void [binding, operand];
}
// @ts-expect-error an original index entry cannot be assigned to a derived result
const wrongRef: ResultRef<'derived'> = (await store.add(value)).resultRef;
// @ts-expect-error the selector for derived content counts Unicode code points
await store.readDerivedSelection(derived, { offset: '0', limit: 1 });
// @ts-expect-error a child cannot reopen references without document scope
await readChildSources({ directory, refs: [first.resultRef] });
void [note, calculation, entries, text, wrongRef];
