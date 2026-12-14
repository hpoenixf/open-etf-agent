import type { Call, State } from './contracts.mts';

type Operations = {
  state(): Readonly<State>;
  maxRounds: number;
  check(): void;
  requestProposal(): Promise<boolean>;
  consumeCall(call: Call): Promise<void>;
  ready(): Promise<void>;
  publishFinal(): Promise<void>;
};

const failure = (code: string) => Object.assign(new Error(code), { code });

// Independent bounded executor. A turn may submit one tool or one final answer.
// No native-loop fallback, bundled calls, implicit retries or checkpoint migration.
// Reserved/unknown effects are reconciled (or refused) by the enclosing Session.
export async function runSingleCallLoop(ops: Operations) {
  for (;;) {
    ops.check();
    const before = ops.state();
    if (before.failureCode) throw failure(before.failureCode);
    if (before.phase === 'ready' || before.phase === 'working-input') {
      if (before.rounds >= ops.maxRounds) throw failure('ROUND_LIMIT');
      if (!(await ops.requestProposal())) throw failure('INVALID_RUNTIME_CHECKPOINT');
    }
    ops.check();
    const { phase, proposal, cursor } = ops.state();
    if (!proposal) throw failure('INVALID_RUNTIME_CHECKPOINT');
    if (proposal.kind === 'final') {
      if (phase !== 'proposal-sealed') throw failure('INVALID_RUNTIME_CHECKPOINT');
      return ops.publishFinal();
    }
    if (proposal.calls.length !== 1) throw failure('SINGLE_CALL_REQUIRED');
    if (phase === 'proposal-sealed' || phase === 'result-committed') {
      if (cursor !== 0) throw failure('INVALID_RUNTIME_CHECKPOINT');
      await ops.consumeCall(proposal.calls[0]);
    }
    const settled = ops.state();
    if (settled.phase !== 'result-consumed' || settled.cursor !== 1)
      throw failure('INVALID_RUNTIME_CHECKPOINT');
    ops.check();
    await ops.ready();
  }
}
