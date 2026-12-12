// Compile-only: tests/narrowing stay outside the shipped package.
import {
  isResearchToolMenu,
  planResearchToolMenu,
  projectResearchToolMenu,
  type ResearchToolMenu
} from '../../src/tools/research-tool-menu.mts';
import {
  readResearchIntent,
  researchIntentTool,
  type ResearchIntentReceipt
} from '../../src/tools/research-intent.mts';

const menu = planResearchToolMenu({ question: 'Read the original fixture.' });
const eligible = [{ name: 'read_page', customSchema: { sequence: 2 } }] as const;
const projected = projectResearchToolMenu(eligible, menu, [], { rounds: 0, controlled: true });
const schemaIdentity: 2 = projected[0].customSchema.sequence;
void schemaIdentity;

const unregistered = {
  schemaVersion: 'on-demand@1',
  online: true,
  initial: ['unknown-family']
} as const;
// @ts-expect-error Only known tool families may be admitted to a persisted menu.
const fabricatedMenu: ResearchToolMenu = unregistered;
void fabricatedMenu;
// @ts-expect-error A valid phase has numeric rounds, not a display string.
projectResearchToolMenu(eligible, menu, [], { rounds: '0', controlled: true });
// @ts-expect-error Only the original eligible definition shape is returned.
projected.push({ name: 'public_web_read', customSchema: { sequence: 2 } });

const directReceipt = { kind: 'auto-intent@1', intent: 'direct' } as const;
// @ts-expect-error "Direct" is an inferred readback, not a persisted selection receipt.
const forgedReceipt: ResearchIntentReceipt = directReceipt;
void forgedReceipt;
const forgedMidrun = {
  kind: 'auto-midrun-intent@1',
  intent: 'research',
  observedAt: 1,
  modelUsed: 1
} as const;
// @ts-expect-error Mid-run receipt can only express the existing "deep" selection.
const invalidMidrun: ResearchIntentReceipt = forgedMidrun;
void invalidMidrun;

const tool = researchIntentTool(() => ({ messages: [] }));
// @ts-expect-error Replay verification binds to the original validated call ID.
void tool.verifyResult({}, { call: { id: 7, name: 'select_research_intent' } });

declare const recovered: unknown;
if (isResearchToolMenu(recovered)) {
  void projectResearchToolMenu(eligible, recovered, [], { rounds: 1, controlled: false });
}
void readResearchIntent([]);

const asyncOwner = researchIntentTool(async () => ({ messages: [] }), {
  readRun: async () => ({
    snapshot: { messages: [] },
    definition: { rootLimits: { model: 12 }, deadlineAt: 30000, limits: { timeoutMs: 10000 } },
    rootUsage: { model: 3 }
  })
});
void asyncOwner.execute({ intent: 'deep' }, { callId: 'intent' });
const legacyReader = researchIntentTool(() => ({ messages: [] }), { readRun: () => undefined });
void legacyReader;
// @ts-expect-error an asynchronous reader must resolve to a stored snapshot, not bare messages
researchIntentTool(async () => []);
// @ts-expect-error a Run reader must return stored definition and budgets, not only its snapshot
researchIntentTool(() => null, { readRun: async () => ({ snapshot: { messages: [] } }) });
