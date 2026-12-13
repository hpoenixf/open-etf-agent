import { run } from '../runtime.mjs';

export type Turn = Readonly<{
  messages: readonly unknown[];
  tools: readonly unknown[];
  signal: AbortSignal;
}>;
type LocalInput = Readonly<{
  question: string;
  signal: AbortSignal;
  outputRoot?: string;
  gateway:
    | { mode: string; next(turn: Turn): Promise<unknown> }
    | ReturnType<typeof import('../fixture-gateway.mjs').createFixtureGateway>
    | Awaited<ReturnType<typeof import('../extensions.mjs').prepareSkillMcp>>['gateway'];
  extensions?: readonly { name: string }[];
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  requireReport?: boolean;
  rootBudget?: ReturnType<typeof import('../working-demo.mjs').prepareCompactionDemo>['rootBudget'];
  workingInput?: ReturnType<
    typeof import('../working-demo.mjs').prepareCompactionDemo
  >['workingInput'];
  contextBytes?: number;
  hooks?: ReturnType<typeof import('../hooks.mjs').createHookChain>;
  pdfInput?: { path?: string };
  durable?: never;
}>;

// The CLI passes raw fixture/JSONL proposals, not a pre-validated model reply.
// Keep this distinction here: Runtime validates each proposal, owns the tool
// dispatch and resolves raw PDF inputs. The CLI cannot submit durable work.
export function runLocal(input: LocalInput) {
  return run(input as Parameters<typeof run>[0]);
}

export function completed(outcome: object): boolean {
  return 'status' in outcome && outcome.status === 'completed';
}
