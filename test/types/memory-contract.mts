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
import { openMemoryLibrary } from '../../src/memory.mjs';
import { openSelectedMemory } from '../../src/selected-memory.mjs';
import { openMemoryConsumer } from '../../src/memory-consumer.mjs';
import { openDurableMemory } from '../../src/durable-memory.mjs';
declare const selected: Awaited<ReturnType<typeof openSelectedMemory>>;
declare const local: Awaited<ReturnType<typeof openMemoryLibrary>>;
declare const durable: Awaited<ReturnType<typeof openDurableMemory>>;
const snap = await durable.snapshotCurrentness();
const read = snap({ libraryId: local.libraryId, id: 'entry' });
const current = await local.readOptional('entry');
if (current.kind === 'memory-entry') {
  const text: string = current.text;
} else {
  // @ts-expect-error forgotten observations carry no historical body
  current.text;
}
// @ts-expect-error the explicit selected facade does not expose mutation
selected.library.forget('entry', 1, {});
// @ts-expect-error a write must carry independent authority
local.save({ text: 'synthetic' });
openMemoryConsumer({ temporary: true });
// @ts-expect-error only temporary mode may omit the directory
openMemoryConsumer({ temporary: false });
