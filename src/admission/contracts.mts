import type { PostgresBinding } from '../postgres/owner-scope.mts';
import type { createModelReservationAuthority } from '../runtime/recovery-proof.mts';

export type Reservation = NonNullable<
  ReturnType<ReturnType<typeof createModelReservationAuthority>['project']>
>;
export type ReservationKey = Pick<Reservation, 'rootId' | 'modelOrdinal'>;
export type AdmissionOptions = {
  directory?: string;
  routeId: string;
  maxQueue?: number;
  pollMs?: number;
  queueTimeoutMs?: number;
  readOnly?: boolean;
  existingOnly?: boolean;
  capacity?: number;
  maxAttempts?: number;
  postgres?: PostgresBinding;
};
export type CapacityRow = { route_id: string; max_queue: number; capacity_limit: number | null };
export type RequestRow = { request_id: string };
export type State = 'queued' | 'admitted' | 'dispatched' | 'completed' | 'cancelled' | 'unknown';
export type Ticket = Omit<Reservation, 'purpose'> & {
  sequence: number;
  ticketId: string;
  reservationId: string;
  deadlineAt: number;
  state: State;
  createdAt: number;
  updatedAt: number;
};
export type TicketIdentity = Pick<
  Ticket,
  | 'ticketId'
  | 'reservationId'
  | 'rootId'
  | 'runId'
  | 'modelOrdinal'
  | 'inputHash'
  | 'owner'
  | 'fence'
> & { routeId: string };
export type StopRecord = { ticket_id: string; event_hash: string; event: string };
export type ReleaseRecord = {
  ticket_id: string;
  operation_id: string;
  intent_hash: string;
  event: string;
};
export type Expiry = {
  origin: 'createdAt-includes-queue';
  createdAt: number;
  dueAt: number;
  observedAt: number;
};
export type ExpiryStop = Omit<Expiry, 'origin'> & {
  schemaVersion: 'admission-expiry-stop@1';
  policy: 'two-hour-local-revocation@1';
  ticket: Ticket;
  originalTicketSha256: string;
  localEffect: 'logical-adoption-revocation';
  remoteOutcome: 'unknown';
};
export type StopView = { current: Ticket; prior: ExpiryStop | null };
export type StopRequest = StopView & {
  ticketId: string;
  original: Ticket;
  observedAt: number;
  originalTicketSha256: string;
};
export type TerminalProof = Pick<Ticket, 'runId' | 'rootId' | 'fence' | 'modelOrdinal'> & {
  snapshotSha256: string;
  status: 'completed' | 'failed' | 'cancelled';
  rootStatus: 'completed' | 'failed' | 'cancelled';
  leaseUntil: 0;
  gatewayOutcome: 'unknown';
};
export type Acknowledgements = { preserveUnknown: true; noReplay: true; noRefund: true };
export type ReleasePolicy = 'manual-local-release' | 'two-hour-local-release@1';
export type ReleaseIntent = {
  operationId: string;
  identity: TicketIdentity;
  expectedTicketSha256: string;
  reason: string;
  acknowledgements: Acknowledgements;
  policy?: ReleasePolicy;
  expiry?: Expiry;
};
export type ReleaseEvent = ReleaseIntent & {
  schemaVersion: 'admission-local-release@1';
  policy: ReleasePolicy;
  terminalProof: TerminalProof;
  releasedAt: number;
  remoteOutcome: 'unknown';
  businessOutcome: 'unknown';
  billingOutcome: 'unknown';
  refund: false;
  replay: false;
};
export type TicketView = Ticket & {
  ticketSha256: string;
  fallbackModel?: string;
  expiryStop?: ExpiryStop;
  localRelease?: ReleaseEvent;
};
export type Snapshot = {
  routeId: string;
  capacity: number;
  maxQueue: number;
  occupied: number;
  requests: TicketView[];
};
export type RunView = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  rootStatus: string;
  status: string;
  owner: string | null;
  fence: number;
  leaseUntil: number;
  rootUsage: { model: number };
  snapshot?: {
    outcome?: { code?: string; answer?: string };
    phase?: string;
    purpose?: string;
    rounds?: number;
    working?: { hash?: string } | null;
    summaryRequest?: { schemaVersion?: string; messages?: unknown[]; hash?: string };
  };
};
export type Session = {
  inspect(runId: string): RunView;
  inspectAsync?(runId: string): Promise<RunView>;
  inspectAdmissionPairAsync?(
    parentRunId: string,
    childRunId: string
  ): Promise<readonly [RunView, RunView]>;
};
export type ReleaseRequest = ReleaseIntent & { session: Session };
export type RecoveryRequest = { session: Session; ticketId: string; expectedTicketSha256: string };
export type Recovery = { stop: ExpiryStop; release: ReleaseEvent; alreadyReleased?: true };
export type Maintenance = { session: Session; rootId: string; shortUnknown?: boolean };
export type MaintenanceOp =
  | ['ticket' | 'inspect' | 'read-release', string]
  | ['recover', RecoveryRequest]
  | ['append', ReleaseRequest];
export type MaintenanceItem = {
  ticketId: string;
  state: 'blocked' | 'not-due' | 'already-released' | 'released';
  code?: string;
  observedAt?: number;
  dueAt?: number;
  event?: ReleaseEvent;
};
export type MaintenanceResult = {
  policy: 'three-minute-local-release@1' | 'two-hour-local-release@1';
  origin: 'entered-unknown' | 'createdAt-includes-queue';
  observedAt: number;
  items: MaintenanceItem[];
};
export type Rejection = {
  rootId: string;
  modelOrdinal: number;
  inputHash: string;
  model: string;
  reason:
    'empty-final-stop' | 'tool-calls-on-final' | 'exact-model-not-found' | 'provider-rate-limited';
};
export type NextInput = {
  reservation: unknown;
  messages: readonly unknown[];
  tools?: readonly unknown[];
  signal?: AbortSignal;
  finalOnly?: boolean;
};
export type Gateway = {
  mode?: string;
  inputBudget?: unknown;
  finalOnlyInputBudget?: unknown;
  next(input: NextInput): Promise<unknown>;
};
export type BindRun = { session: Session; runId: string };
export type WrapOptions = BindRun & {
  beforeDispatch?: (
    input: NextInput,
    ticket: Readonly<Pick<Ticket, 'ticketId' | 'rootId' | 'runId' | 'modelOrdinal' | 'inputHash'>>
  ) => unknown;
  sameGroupFallback?: Gateway;
  independentFallback?: Gateway;
  shouldUseDirect?: (signal: AbortSignal) => boolean | Promise<boolean>;
  modelRoute?: string;
  protectedGlmAlternate?: boolean;
};
export type BoundGateway = Gateway & {
  admission: 'shared-admission@1';
  bindRun(binding: BindRun): BoundGateway;
  bindRunAsync?(binding: BindRun): Promise<BoundGateway>;
  protectedFinalAlternate?: boolean;
  directResponses?: boolean;
  directResponsesGateway?: Gateway;
  shouldUseDirect?: WrapOptions['shouldUseDirect'];
  takeModelFallback(error: unknown, receipt: unknown): FallbackGateway | null;
};
export type FallbackGateway = Gateway & {
  directResponses?: boolean;
  fallbackReason?: Rejection['reason'];
  takeModelFallback?: BoundGateway['takeModelFallback'];
};
