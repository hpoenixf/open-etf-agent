import { validateCompactionCheckpoint } from './compaction-checkpoint.mts';
import { RESEARCH_CONTROL } from './product-contract.mts';
import { INTERACTION_PROFILE, validateInteractionCheckpoint } from '../human/interaction.mts';
import { RESPONSE_PROFILE, validateResponseCheckpoint } from '../human/response.mts';
import { validateTaskTime, taskTimeMessage } from './temporal.mts';
import {
  hasPrimaryResponsesBinding,
  validateOpenAIReasoning
} from '../providers/openai-responses.mts';
import { validateControlObservations } from './run-control.mts';
import { validateGatewayOutcomeCheckpoint } from './checkpoint-effects.mts';
import { validateProposal } from './proposal.mts';
import { checkedRuntimeJournal, validateRuntimeJournal } from './checkpoint-journal.mts';

type Message = {
  readonly role?: unknown;
  readonly calls?: unknown;
  readonly openAIReasoning?: unknown;
};
type Checkpoint = Parameters<typeof validateCompactionCheckpoint>[0] &
  Readonly<{
    phase: string;
    status?: unknown;
    gatewayOutcome?: unknown;
    host?: { readonly receipt?: unknown } | null;
    proposal?: unknown;
    cursor: number;
    result?: { readonly callId?: unknown } | null;
    filingCompositionRound?: number;
    rounds: number;
    openAISelected?: unknown;
    messages: readonly Message[];
    working?: { readonly messages: readonly Message[] } | null;
  }>;
type Definition = Parameters<typeof checkedRuntimeJournal>[1] &
  Parameters<typeof validateCompactionCheckpoint>[1] & {
    readonly bindings?: unknown;
    readonly config?: Readonly<{
      ordinaryResponse?: unknown;
      interaction?: { readonly maxQuestions: number };
      reportDelivery?: unknown;
      researchControl?: unknown;
      directResponses?: unknown;
      taskTime?: unknown;
    }>;
  };

const failure = (code: string) => Object.assign(new Error(code), { code });
export const canonical = (value: unknown): string | undefined =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  );
export function validateRuntimeCheckpoint(state: Checkpoint, definition: Definition): void {
  if (definition.config?.ordinaryResponse === INTERACTION_PROFILE)
    validateInteractionCheckpoint(state, definition.config.interaction!.maxQuestions);
  else validateResponseCheckpoint(state, definition.config?.ordinaryResponse === RESPONSE_PROFILE);
  validateGatewayOutcomeCheckpoint(state);
  validateControlObservations(state);
  if (
    definition.config?.reportDelivery === 'artifact-required@1' &&
    state?.status === 'completed' &&
    !state.host?.receipt
  )
    throw failure('INVALID_REPORT_DELIVERY_OUTCOME');
  const journal = checkedRuntimeJournal(state, definition);
  if (
    [
      'proposal-sealed',
      'awaiting-response',
      'tool-dispatched',
      'result-committed',
      'result-consumed'
    ].includes(state.phase)
  ) {
    validateProposal(state.proposal);
    if (state.proposal.kind === 'calls' && state.cursor > state.proposal.calls.length)
      throw failure('INVALID_RUNTIME_CHECKPOINT');
    if (
      state.phase === 'result-committed' &&
      (state.proposal.kind !== 'calls' ||
        state.result?.callId !== state.proposal.calls[state.cursor]?.id)
    )
      throw failure('INVALID_RUNTIME_CHECKPOINT');
  }
  if (
    state.filingCompositionRound !== undefined &&
    (!Number.isSafeInteger(state.filingCompositionRound) ||
      state.filingCompositionRound < 1 ||
      state.filingCompositionRound > state.rounds ||
      definition.config?.researchControl !== RESEARCH_CONTROL)
  )
    throw failure('INVALID_FILING_COMPOSITION');
  if (
    state.openAISelected !== undefined &&
    (state.openAISelected !== true || definition.config?.directResponses !== true)
  )
    throw failure('INVALID_DIRECT_RESPONSES_CHECKPOINT');
  for (const m of [...state.messages, ...(state.working?.messages ?? [])])
    if (m.openAIReasoning !== undefined) {
      if (
        (!state.openAISelected && !hasPrimaryResponsesBinding(definition.bindings)) ||
        m.role !== 'assistant' ||
        !Array.isArray(m.calls) ||
        !m.calls.length
      )
        throw failure('INVALID_DIRECT_RESPONSES_CHECKPOINT');
      validateOpenAIReasoning(m.openAIReasoning);
    }
  validateCompactionCheckpoint(state, definition);
  if (definition.config?.taskTime) {
    validateTaskTime(definition.config.taskTime);
    if (
      state.working &&
      JSON.stringify(state.working.messages[1]) !==
        JSON.stringify(taskTimeMessage(definition.config.taskTime))
    )
      throw failure('INVALID_TASK_TIME_CHECKPOINT');
  }
  validateRuntimeJournal(journal, canonical);
}
