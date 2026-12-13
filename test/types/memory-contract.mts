import { projectMemoryEffect } from '../../src/memory-effects.mjs';
import { createMemoryBindings } from '../../src/memory-tools.mjs';
import { projectMemory } from '../../src/memory-projection.mjs';
import { searchPages } from '../../src/retrieval.mjs';
declare const untrusted: unknown;
const effect = projectMemoryEffect(untrusted);
if (effect) {
  const consumed: true = effect.intentConsumed;
  const published: boolean = effect.revisionPublished;
  // @ts-expect-error public partial effects never carry an entry body
  effect.text;
}
const messages = [{ role: 'tool', result: untrusted }] as const;
const projected: Promise<typeof messages> = projectMemory({
  messages,
  lookupState: ({ libraryId, id }) => ({ libraryId, id, active: false })
});
declare const library: Parameters<typeof createMemoryBindings>[0]['library'];
const bindings = createMemoryBindings({ library });
// @ts-expect-error arbitrary untrusted data is not a model write grant
createMemoryBindings({ library, intents: [untrusted] });
// @ts-expect-error retrieval must remain scoped
searchPages({ query: 'cash', documents: [] });
