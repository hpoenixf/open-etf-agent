import type { State, Tool } from './contracts.mts';
import { RESEARCH_NEEDS_TOOL } from '../research-project/needs.mts';
import {
  RESEARCH_INTENT_TOOL,
  isDeepResearchNeedsActive,
  hasResearchEvidence,
  isAutoResearchProfile
} from '../tools/research-intent.mts';
import { projectResearchToolMenu, type ResearchToolMenu } from '../tools/research-tool-menu.mts';

type Turn = Readonly<{
  controlled: boolean;
  state: Pick<State, 'messages' | 'rounds'>;
  researchProfile: unknown;
  offerMidrunIntent: () => boolean;
  toolMenu?: ResearchToolMenu;
}>;

// Host registration, phase-specific limits and clarification checks have already
// narrowed this list. Never invent definitions, schemas or an alternate order.
export function projectTurnTools(
  eligible: readonly Tool[],
  { controlled, state, researchProfile, offerMidrunIntent, toolMenu }: Turn
) {
  const keepIntent = () => {
    const automatic = isAutoResearchProfile(researchProfile);
    if (!controlled && !automatic) return true;
    if (state.rounds === 0) return !automatic || hasResearchEvidence(eligible);
    return controlled && offerMidrunIntent();
  };
  const selected = eligible.filter(
    ({ name }) =>
      (name !== 'propose_owner_memory' || state.rounds === 0) &&
      (name !== RESEARCH_INTENT_TOOL || keepIntent()) &&
      (name !== RESEARCH_NEEDS_TOOL || isDeepResearchNeedsActive(researchProfile, state.messages))
  );
  const tools = toolMenu
    ? projectResearchToolMenu(selected, toolMenu, state.messages, {
        controlled,
        rounds: state.rounds
      })
    : selected;
  return {
    tools,
    // A guessed name cannot resurrect a withdrawn tool. Preserve the Host's
    // existing unknown-tool handling and dedicated phase/budget refusals.
    rejects(name: string) {
      return (
        (toolMenu !== undefined || eligible.some((t) => t.name === name)) &&
        !tools.some((t) => t.name === name)
      );
    }
  };
}
