import { createHash } from 'node:crypto';

export type Tokens = { input: number | null; output: number | null; total: number | null };
export type ProviderUsage = Readonly<
  Tokens & {
    protocol: 'chat-completions' | 'responses' | 'gemini';
    modelKey: string;
  }
>;

// The only handoff is the actual proposal object returned to Admission.
// A reconstructed proposal, user input, or observer event cannot supply usage.
const receipts = new WeakMap<object, { reservation: object; value: ProviderUsage }>();
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export function captureProviderUsage(
  proposal: object,
  reservation: object | undefined,
  protocol: ProviderUsage['protocol'],
  model: string,
  value: unknown,
  provider?: string
) {
  if (!reservation || !value || typeof value !== 'object' || Array.isArray(value)) return;
  const u = value as Record<string, unknown>;
  // Responses already maps input/output in its decoder. Gemini completion
  // includes thoughts. Never infer totals or absent values from another field.
  const input = count(protocol === 'gemini' ? u.promptTokens : u.prompt_tokens);
  const output = count(protocol === 'gemini' ? u.completionTokens : u.completion_tokens);
  const total = count(protocol === 'gemini' ? u.totalTokenCount : u.total_tokens);
  if (input === null && output === null && total === null) return;
  const modelKey = createHash('sha256')
    .update(JSON.stringify([protocol, provider, model]))
    .digest('hex');
  receipts.set(proposal, {
    reservation,
    value: Object.freeze({ protocol, modelKey, input, output, total })
  });
}

export function originalProviderUsage(proposal: unknown, reservation: unknown) {
  if (!proposal || typeof proposal !== 'object') return;
  const receipt = receipts.get(proposal);
  if (!receipt || receipt.reservation !== reservation) return;
  receipts.delete(proposal);
  return receipt.value;
}
