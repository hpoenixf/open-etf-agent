import type { ResearchHistory } from '../tools/research-intent.mts';

export type Fields = Readonly<Record<string, unknown>>;
export type ToolCall = Readonly<{ id: string; name: string; arguments: Fields }>;
export type ReasoningItem = Readonly<{
  type: 'reasoning';
  id: string;
  summary: readonly [];
  encrypted_content: string;
}>;

export type Proposal =
  | { kind: 'final'; text: string; usage: unknown }
  | {
      kind: 'calls';
      calls: ToolCall[];
      openAIReasoning?: readonly ReasoningItem[];
      usage: unknown;
    };

type HistoryItem = ResearchHistory[number];
export type Message =
  | Readonly<{ role: 'user' | 'system'; content: string }>
  | Readonly<{ role: 'assistant'; content: string; calls?: never }>
  | Readonly<{
      role: 'assistant';
      calls: readonly ToolCall[];
      openAIReasoning?: readonly ReasoningItem[];
      content?: null;
    }>
  | Readonly<{ role: 'tool'; callId: string; result: NonNullable<HistoryItem['result']> & Fields }>;
export type Reservation = Readonly<{
  rootId: string;
  runId: string;
  modelOrdinal: number;
  inputHash: string;
  purpose?: string;
}>;
export type GatewayInput = Readonly<{
  messages: readonly Message[];
  tools: readonly Readonly<{ name: string; description?: string; parameters?: Fields }>[];
  finalOnly?: boolean;
  reasoningByCall?: Readonly<Record<string, readonly ReasoningItem[]>>;
}>;
export type GatewayRequest = GatewayInput &
  Readonly<{
    signal?: AbortSignal;
    reservation?: Reservation;
  }>;

export type GatewayGrant = Readonly<{
  providerApproved?: boolean;
  syntheticDataApproved?: boolean;
  dataApproved?: boolean;
  costApproved?: boolean;
}>;
export type TransportFact =
  | { status: 'responded'; usage: unknown }
  | {
      status: 'response-error' | 'protocol-error' | 'http-error' | 'unknown';
      code: unknown;
      connectivityFailure?: true;
    };
// Optional, transport-only prefix. Never part of the replayable message history.
export type PrivateReference = (input: {
  route: Readonly<{ provider?: string; endpoint: string; model: string }>;
  reservation?: Reservation;
  signal?: AbortSignal;
}) => Promise<{ current(): boolean; messages: readonly Message[] } | undefined>;
export type TransportOptions = Readonly<{
  privateReference?: PrivateReference;
  ownerIdleTimeout?: boolean;
  fetchImpl?: (url: URL, options: RequestInit, reservation?: Reservation) => Promise<Response>;
  observeTransport?: (
    fact: TransportFact & {
      type: 'model-transport';
      model: string;
      ordinal?: number;
      at: number;
      end: number;
    }
  ) => void;
}>;

export type Diagnostic = Readonly<{
  schemaVersion: 'provider-protocol-diagnostic@1';
  phase: 'normalization' | 'stream-event' | 'stream-final';
  reason: string;
  finishKind?: string;
  wireFinish?: 'stop' | 'tool_calls' | 'missing' | 'other';
  wireContent?: 'text' | 'absent' | 'other';
  wireCalls?: 'absent' | 'empty' | 'bounded' | 'excess' | 'other';
  bytes?: number;
  hashScope?: 'complete-body' | 'consumed-prefix';
  bodySha256?: string;
  frames?: number;
  toolFragments?: number;
  doneObserved?: boolean;
  outputObserved?: boolean;
  idFailure?: string;
  incomingIdKind?: string;
  previousIdPresent?: boolean;
  incomingEmpty?: boolean;
  field?: 'name' | 'arguments';
  incomingValueKind?: string;
}>;
