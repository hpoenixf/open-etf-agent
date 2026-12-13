import type { answerFeedback, FeedbackRecord } from '../../src/feedback/answer-feedback.mts';
declare const run: typeof answerFeedback;
const session = 'fixture';
const identity = await run({ action: 'identity', session, runId: 'root' });
const submission = {
  action: 'submit',
  session,
  key: 'fixture',
  runId: 'root',
  rating: 4,
  revision: identity.receipt.revision,
  expectedHash: identity.receipt.payloadHash
} as const;
const feedback: FeedbackRecord = await run(submission);
void run({ action: 'read', session, key: feedback.clientKey });
void run({ action: 'withdraw', session, key: feedback.clientKey });
// @ts-expect-error A publication identity is not a feedback record.
void identity.rating;
// @ts-expect-error Submission needs the expected original hash.
void run({ action: 'submit', session, key: 'x', rating: 4, revision: 1, runId: 'root' });
// @ts-expect-error Only three publication revisions exist.
void run({ ...submission, revision: 4 });
// @ts-expect-error Feedback ratings are one to five.
void run({ ...submission, rating: 0 });
// @ts-expect-error A withdrawal must name the original client key.
void run({ action: 'withdraw', session });
