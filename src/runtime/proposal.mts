import { PUBLICATION_TEXT_MAX_BYTES } from '../artifacts/publication.mts';

type Proposal = {
  readonly kind?: unknown;
  readonly text?: unknown;
  readonly calls?: unknown;
};

type ToolCall = {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly arguments?: unknown;
};

export type RuntimeToolCall = {
  readonly id: string;
  readonly name: string;
  readonly arguments: object;
};

type RuntimeProposal =
  | { readonly kind: 'final'; readonly text: string }
  | { readonly kind: 'calls'; readonly calls: readonly RuntimeToolCall[] };

function refuse(code: 'INVALID_PROPOSAL' | 'INVALID_CALL'): never {
  throw Object.assign(new Error(code), { code });
}

// Provider output and persisted checkpoints both enter here. Validate the
// existing fields without normalizing or replacing the supplied proposal.
export function validateProposal(value: unknown): asserts value is RuntimeProposal {
  const p = value as Proposal | null | undefined;
  if (
    p?.kind === 'final' &&
    typeof p.text === 'string' &&
    Buffer.byteLength(p.text) <= PUBLICATION_TEXT_MAX_BYTES
  )
    return;
  if (p?.kind !== 'calls' || !Array.isArray(p.calls) || !p.calls.length || p.calls.length > 16)
    refuse('INVALID_PROPOSAL');
  const calls: readonly unknown[] = p.calls;
  for (const value of calls) {
    const c = value as ToolCall | null | undefined;
    if (
      !c ||
      typeof c.id !== 'string' ||
      !c.id ||
      c.id.length > 200 ||
      typeof c.name !== 'string' ||
      !c.arguments ||
      typeof c.arguments !== 'object' ||
      Array.isArray(c.arguments)
    )
      refuse('INVALID_CALL');
  }
}
