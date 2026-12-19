import type { ownerAnswerFeedback, WorkspaceFeedback } from '../../src/feedback/workspace.mts';
declare const run: typeof ownerAnswerFeedback;
const target = { projectDir: 'fixture', projectId: 'id', conversationId: 'a', messageId: 'b' };
const base: WorkspaceFeedback = await run(target);
void run(target, { ...base, rating: 5 } satisfies WorkspaceFeedback);
void run(target, { ...base, rating: null } satisfies WorkspaceFeedback);
// @ts-expect-error Public PostgreSQL feedback uses only 1, 3 and 5.
const badRating: WorkspaceFeedback = { ...base, rating: 4 };
// @ts-expect-error No free-form feedback reason is stored.
const reason: WorkspaceFeedback = { ...base, reason: 'ignored' };
// @ts-expect-error A feedback operation must explicitly target a Project and turn.
void run({ projectDir: 'fixture', messageId: 'b' });
