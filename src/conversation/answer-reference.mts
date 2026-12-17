import { sha256 } from '../artifacts/source.mts';
import { buildOwnerFollowupQuestion } from './owner-context.mts';

// A browser may name one immutable publication but cannot supply its text,
// choose a project, invent a Run, or attach a conversation transcript.
export type AnswerReference = Readonly<{
  conversationId: string;
  messageId: string;
  runId: string;
  revision: number;
  bodySha256: string;
}>;
type Candidate = {
  input: {
    sourceManifestSha256: string | null;
    dailyResearch?: unknown;
    geminiPublicSha256?: string;
    materialSelectionId?: string;
    continuationOfMessageId?: string;
    parent: unknown;
    review: unknown;
  };
  run: {
    runId: string;
    status: string;
    rootStatus: string;
    snapshot: {
      gatewayOutcome?: unknown;
      unknownEffects?: readonly unknown[];
      partialEffects?: readonly unknown[];
      inFlight?: unknown;
    };
  };
  output: {
    runId?: string;
    kind?: string;
    publicationStatus?: string | null;
    answer?: { text?: string; sha256?: string };
    publication?: {
      content?: { text?: string };
      receipt?: { runId?: string; rootId?: string; revision?: number };
    };
  };
};

export function isAnswerReference(value: unknown): value is AnswerReference {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'bodySha256,conversationId,messageId,revision,runId'
  )
    return false;
  const ref = value as AnswerReference;
  return (
    [ref.conversationId, ref.messageId].every(
      (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(id)
    ) &&
    typeof ref.runId === 'string' &&
    /^conversation-[a-f0-9]{40}$/.test(ref.runId) &&
    Number.isSafeInteger(ref.revision) &&
    ref.revision > 0 &&
    typeof ref.bodySha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(ref.bodySha256)
  );
}

export function eligibleAnswer({ input, run, output }: Candidate) {
  const { snapshot } = run;
  const text = output.answer?.text;
  const receipt = output.publication?.receipt;
  const bodySha256 = output.answer?.sha256;
  if (
    input.sourceManifestSha256 !== null ||
    input.dailyResearch !== undefined ||
    input.geminiPublicSha256 !== undefined ||
    input.materialSelectionId !== undefined ||
    input.continuationOfMessageId !== undefined ||
    input.parent !== null ||
    input.review !== null ||
    run.status !== 'completed' ||
    run.rootStatus !== 'completed' ||
    snapshot.gatewayOutcome === 'unknown' ||
    snapshot.unknownEffects?.length ||
    snapshot.partialEffects?.length ||
    snapshot.inFlight ||
    output.runId !== run.runId ||
    output.kind !== 'published-answer' ||
    output.publicationStatus !== 'published' ||
    !text?.trim() ||
    text !== output.publication?.content?.text ||
    !receipt?.revision ||
    receipt.runId !== run.runId ||
    receipt.rootId !== run.runId ||
    !bodySha256 ||
    sha256(text) !== bodySha256
  )
    return;
  return { revision: receipt.revision, bodySha256, text };
}

export function invalidAnswerReference(): never {
  const code = 'CONVERSATION_ANSWER_UNAVAILABLE';
  throw Object.assign(new Error(code), { code });
}
// Reuse the established history frame and byte limits. The source question
// must not follow the chosen answer, nor may a failed fit silently remove it.
export function withSelectedAnswer(request: string, answer: string) {
  const question = buildOwnerFollowupQuestion(request, [{ question: '', answer }]);
  if (question === request) invalidAnswerReference();
  return question;
}
