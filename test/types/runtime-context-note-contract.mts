// Compile-only contract regression: not executed or shipped.
import { projectContext } from '../../src/runtime/context.mts';
import type { ContextProjectionOptions } from '../../src/runtime/context.mts';
import { validateNote } from '../../src/runtime/working-note.mts';

declare const options: ContextProjectionOptions;
declare const input: unknown;
void projectContext(options);
// @ts-expect-error A typed projection cannot omit the source authority.
void projectContext({ ...options, lookupSource: undefined });
// @ts-expect-error A budget adapter must return a byte count, not a label.
void projectContext({ ...options, additionalBudget: { maxBytes: 10, measure: () => '10' } });
const note = validateNote(input);
// @ts-expect-error Validated original dependencies are read-only to typed callers.
note.sourceRefs.pop();
// @ts-expect-error A legacy wire hash is not statically a string without narrowing it.
const digest: string = note.basisHash;
void digest;
