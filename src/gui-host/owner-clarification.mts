import { sha256 } from '../artifacts/source.mts';
import {
  conversationResponseIdentity,
  inspectConversationQuestion,
  listConversationQuestions,
  respondConversationQuestion
} from '../conversation/service.mts';

type Ref = { projectDir: string; projectId: string; conversationId: string; messageId: string };
type Run = {
  runId: string;
  status: string;
  rootStatus: string;
  definition: { deadlineAt: number };
  snapshot: { phase: string; responseQuestion?: string };
};

function conflict(code: string): never {
  throw Object.assign(new Error(code), { status: 409 });
}

// Owner research admits a single ordinary question. Once the checkpoint has
// advanced, read the original interaction, never a question from a newer turn.
export async function ownerClarification(ref: Ref, run: Run) {
  const questionId =
    run.snapshot.responseQuestion ??
    (await listConversationQuestions({ ...ref, limit: 1 })).items[0]?.questionId;
  if (!questionId) return;
  const fact = await inspectConversationQuestion({ ...ref, questionId });
  if (!fact || typeof fact.call.arguments.question !== 'string') return;
  const { questionHash, receipt } = fact;
  const deadlineAt = Math.min(fact.deadlineAt, run.definition.deadlineAt);
  const current =
    run.status === 'active' &&
    run.rootStatus === 'active' &&
    run.snapshot.phase === 'awaiting-response' &&
    run.snapshot.responseQuestion === questionId;
  const state = fact.adoption
    ? 'adopted'
    : !current
      ? 'closed'
      : deadlineAt <= Date.now()
        ? 'expired'
        : receipt
          ? 'received'
          : 'waiting';
  // Stable across tabs, cold reloads and network retries. The key is only
  // an idempotency precondition; the authenticated server chooses the Run.
  const responseId =
    'owner-' + sha256(JSON.stringify([run.runId, questionId, questionHash])).slice(0, 40);
  return {
    receipt,
    view: {
      questionId,
      questionHash,
      question: fact.call.arguments.question,
      responseId,
      deadlineAt,
      state,
      ...(receipt ? { answer: receipt.text, receivedAt: receipt.receivedAt } : {})
    }
  };
}
export type Clarification = NonNullable<Awaited<ReturnType<typeof ownerClarification>>>['view'] & {
  canAnswer: boolean;
};

export async function prepareOwnerResponse(ref: Ref, run: Run, input: Record<string, unknown>) {
  const { text } = input;
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.includes('\0') ||
    Buffer.byteLength(text) > 8000 ||
    Buffer.from(text).toString('utf8') !== text
  )
    throw Object.assign(new Error('INVALID_CLARIFICATION_TEXT'), { status: 400 });
  const original = await ownerClarification(ref, run);
  if (
    !original ||
    original.view.questionId !== input.questionId ||
    original.view.questionHash !== input.questionHash ||
    original.view.responseId !== input.responseId
  )
    conflict('GUI_CLARIFICATION_CHANGED');
  const {
    receipt,
    view: { responseId, questionId, state }
  } = original;
  // A lost HTTP response is recoverable even once the task has completed.
  // Never write a second response or start another worker for that retry.
  if (receipt) {
    if (
      receipt.responseId !==
        conversationResponseIdentity(ref.projectId, ref.conversationId, responseId) ||
      receipt.text !== text
    )
      conflict('CONVERSATION_ID_CONFLICT');
    return { receipt };
  }
  if (state !== 'waiting') conflict('GUI_CLARIFICATION_CLOSED');
  return {
    async accept() {
      try {
        return (await respondConversationQuestion({ ...ref, questionId, responseId, text }))
          .receipt;
      } catch (error) {
        // The Session writer is authoritative if cancellation, expiry or
        // a competing CLI reply won after the read above.
        const code = (error as { code?: string } | null)?.code;
        if (
          code &&
          [
            'RUN_CANCELLED',
            'RUN_TERMINAL',
            'DEADLINE_EXPIRED',
            'QUESTION_ALREADY_ANSWERED',
            'RESPONSE_ID_CONFLICT',
            'CONVERSATION_ID_CONFLICT'
          ].includes(code)
        )
          conflict(code);
        throw error;
      }
    }
  };
}
