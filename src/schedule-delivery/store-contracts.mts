import type { Pool } from 'pg';

export interface StoreOptions {
  pool: Pick<Pool, 'connect'>;
  namespace?: string;
  clock?: () => number;
  existingSchemaTablePrefix?: string;
}
export type Timing =
  | { kind: 'once'; firstAt: number }
  | { kind: 'daily'; firstAt: number; localTime: string; everyMs: number }
  | { kind: 'interval'; firstAt: number; everyMs: number };
export type Destination = {
  enabled: boolean;
  verified: boolean;
  recipientRef: string;
  revision: string;
};
export interface Definition {
  schemaVersion: 'scheduled-delivery@1';
  title: string;
  question: string;
  timing: Timing;
  timeZone: string;
  maxLatenessMs: number;
  briefing: 'morning' | 'evening' | null;
  email:
    | { enabled: false; recipientRef?: never; revision?: never }
    | (Omit<Destination, 'verified'> & { enabled: true });
}
export interface Task {
  taskId: string;
  workspaceId: string;
  state: 'active' | 'paused' | 'cancelled';
  definition: Definition;
  revision: number;
  nextDue: number | null;
  createdAt: number;
  updatedAt: number;
}
export type Card = { taskId: string } & (
  | { operation: 'create'; definition: Definition }
  | { operation: 'reschedule'; definition: Definition; expectedRevision: number }
  | { operation: 'pause' | 'resume' | 'cancel'; expectedRevision: number }
);
export interface Draft {
  workspaceId: string;
  conversationId: string;
  id: string;
  revision: string;
  card: Card;
}
export type ActionResult = Pick<Task, 'taskId' | 'revision' | 'state' | 'nextDue'>;
export type Report = {
  runId: string;
  revisionId: string;
  sha256: string;
  text: string;
  source?: {
    schemaVersion: 'schedule-owner-conversation-source@1';
    projectId: string;
    conversationId: string;
    messageId: string;
    runId: string;
    intentSha256: string;
  } & ({ kind: 'report'; revisionId: string } | { kind: 'published-answer'; revisionId: null });
};
type Unresolved = { status: 'unknown' } | { status: 'failed'; definite: boolean; code?: string };
export type Generation = { status: 'generated'; report: Report } | Unresolved;
type NativeReceipt = { runId: string; scheduledAt: string };
export type Preparation = { status: 'prepared'; receipt: NativeReceipt } | Unresolved;
export type Cancellation = { status: 'cancelled' | 'terminal' | 'unknown' };
export type MailOutcome =
  { status: 'accepted'; receiptId: string } | { status: 'not-dispatched' | 'unknown' };
export type ReceiptEvent = {
  eventId: string;
  occurrenceId: string;
  attemptToken: string;
  idempotencyKey: string;
  reportSha256: string;
  status: 'accepted' | 'delivered' | 'failed' | 'unknown';
  receiptId: string;
  code?: string;
};
export type DeliveryState =
  | 'off'
  | 'pending'
  | 'cancelled'
  | 'blocked'
  | 'dispatching'
  | 'relay_accepted'
  | 'delivered'
  | 'failed'
  | 'delivery_unknown';
export interface Delivery {
  status: DeliveryState;
  attempt: number;
  dispatched: boolean | null;
  createdAt?: number;
  updatedAt: number;
  attemptToken?: string;
  idempotencyKey?: string;
  reportSha256?: string;
  recipientRef?: string;
  recipientRevision?: string;
  attemptedAt?: number;
  code?: string;
  receiptId?: string;
}
export type MailAttempt = Delivery & {
  status: 'dispatching';
  attemptToken: string;
  attemptedAt: number;
  idempotencyKey: string;
  reportSha256: string;
  dispatched: null;
};
type PreparationView = {
  status: 'not-required' | 'pending' | 'preparing' | 'unknown' | 'prepared' | 'failed';
  token?: string;
  startedAt?: number;
  receipt?: NativeReceipt | null;
  updatedAt?: number;
  code?: string | null;
  cancelStatus?: Cancellation['status'];
  cancelCheckedAt?: number;
};
export type Occurrence = {
  occurrenceId: string;
  taskId: string;
  revision: number;
  due: number;
  runId: string;
  definition: Definition;
  status:
    | 'scheduled'
    | 'queued'
    | 'missed'
    | 'cancelled'
    | 'generating'
    | 'generation_unknown'
    | 'generation_failed'
    | 'generated';
  generationCode: string | null;
  cancelRequested: boolean;
  claimToken: string | null;
  claimedAt: number | null;
  report: Report | null;
  preparation: PreparationView;
  delivery: (Delivery & { delivered: boolean }) | null;
};
// node-postgres exposes bigint as text unless the caller installed a parser.
type BigIntValue = number | string;
export type TaskRow = {
  task_id: string;
  workspace_id: string;
  state: Task['state'];
  definition: Definition;
  revision: number;
  next_due: BigIntValue | null;
  created_at: BigIntValue;
  updated_at: BigIntValue;
};
export type RevisionRow = Pick<TaskRow, 'revision' | 'definition' | 'state' | 'next_due'> & {
  at_ms: BigIntValue;
  action_id: string;
};
export type ActionRow = { revision_hash: string; request_hash: string; result: ActionResult };
export type OccurrenceRow = {
  occurrence_id: string;
  task_id: string;
  revision: number;
  due: BigIntValue;
  run_id: string;
  definition: Definition;
  status: Occurrence['status'];
  generation_code: string | null;
  cancel_requested: boolean;
  claim_token: string | null;
  claimed_at: BigIntValue | null;
  report: Report | null;
  preparation: PreparationView;
  delivery?: Delivery | null;
};
export type DeliveryRow<Body extends Delivery = Delivery> = { occurrence_id: string; body: Body };
export type AuditRow = {
  sequence: BigIntValue;
  kind: string;
  item_id: string;
  at_ms: BigIntValue;
  detail: Record<string, unknown>;
};
