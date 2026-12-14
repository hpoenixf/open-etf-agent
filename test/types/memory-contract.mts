import { projectMemoryEffect } from '../../src/memory/effects.mts';
import { createMemoryBindings } from '../../src/memory/tools.mts';
import { projectMemory } from '../../src/memory/projection.mts';
import { searchPages } from '../../src/memory/retrieval.mts';
declare const untrusted: unknown;
const effect = projectMemoryEffect(untrusted);
if (effect) {
  const consumed: true = effect.intentConsumed;
  const published: boolean = effect.revisionPublished;
  void [consumed, published];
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
void [projected, bindings];
// @ts-expect-error arbitrary untrusted data is not a model write grant
createMemoryBindings({ library, intents: [untrusted] });
// @ts-expect-error retrieval must remain scoped
searchPages({ query: 'cash', documents: [] });
import { openMemoryLibrary } from '../../src/memory/library.mts';
import { openSelectedMemory } from '../../src/memory/selected.mts';
import { openMemoryConsumer } from '../../src/memory/consumer.mts';
import { openDurableMemory } from '../../src/memory/durable.mts';
declare const selected: Awaited<ReturnType<typeof openSelectedMemory>>;
declare const local: Awaited<ReturnType<typeof openMemoryLibrary>>;
declare const durable: Awaited<ReturnType<typeof openDurableMemory>>;
const snap = await durable.snapshotCurrentness();
void snap({ libraryId: local.libraryId, id: 'entry' });
const current = await local.readOptional('entry');
if (current.kind === 'memory-entry') {
  const text: string = current.text;
  void text;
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

import {
  openConversationMemoryGrant,
  bindOwnerCaptureTool,
  readConversationMemoryCard
} from '../../src/owner-memory/conversation-capture.mjs';
declare const host: Parameters<typeof openConversationMemoryGrant>[0];
const grant = openConversationMemoryGrant(host);
const card = await readConversationMemoryCard(grant, untrusted, untrusted);
if (card?.status === 'saved') {
  const id: string = card.id;
  const version: number = card.version;
  void [id, version];
} else if (card?.status === 'confirmation-required') {
  const callId: string = card.callId;
  void callId;
  // @ts-expect-error a suggestion is not an acknowledged write
  card.id;
}
bindOwnerCaptureTool(grant, untrusted, async (callId) => !!callId);
// @ts-expect-error guest text cannot be submitted as authenticated owner scope
openConversationMemoryGrant({ ...host, scope: { ...host.scope, role: 'guest' } });
