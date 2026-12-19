import type {
  OwnerRecentContextGrant,
  RecentContextProjector
} from '../recent-context/dispatch.mts';
import type { DailyOpenAIBinding } from '../gui-host/daily-openai-permit.mts';
import type { OpenAIResponsesUsageDiagnostic } from '../providers/openai-responses.mts';
import type { Gateway as RuntimeGateway } from '../runtime/contracts.mts';
export type ProjectRef = { projectDir: string };
export type TaskRef = ProjectRef & { runId: string };
export type Fields = Record<string, unknown>;
export type SecretNames = {
  profile?: string;
  apiKeyEnv: string;
  model: string;
  maxOutputTokens: number;
  maxAttempts: number;
};
export type GatewayConfig = { provider: string; model: string; stream?: boolean } & (
  | { mode: 'live'; protocol: 'chat-completions'; endpoint: string; apiKeyEnv: string }
  | {
      mode: 'live';
      protocol: 'responses';
      endpoint: string;
      apiKeyEnv: string;
      maxOutputTokens?: number;
    }
  | { mode: 'fixture'; protocol: 'fixture@1'; endpoint?: never; apiKeyEnv?: never }
);
export type Limits = {
  maxRounds: number;
  maxTools: number;
  timeoutMs: number;
  model: number;
  tool: number;
};
export type ProjectConfig = {
  schemaVersion: string;
  gateway: GatewayConfig;
  capabilities: string[];
  limits: Limits;
  contextBytes?: number;
  contextWorkingSetBytes?: number;
  allowedTools?: string[];
  childExecution?: Fields;
  childMethod?: {
    schemaVersion: 'child-method@1' | 'child-method@2';
    id: string;
    version: string;
    text: string;
    contentSha256: string;
    allowedTools: string[];
    limits: Pick<Limits, 'maxRounds' | 'maxTools' | 'timeoutMs'>;
    input: Fields;
    output: Fields;
  };
  compaction?: {
    thresholdBytes: number;
    summaryTimeoutMs?: number;
    maxSummaryRounds?: number;
    pressureMode?: string;
  };
  timeZone?: string;
  trustedPackages?: { modulePath: string; sha256: string; trustedCodeApproved: boolean }[];
  interaction?: { maxQuestions: number };
  knowledge?: Fields & { algorithm?: string; maxResults?: number };
  knowledgeQuery?: Fields & {
    schemaVersion: string;
    maxTokens: number;
    maxQueries: number;
    sourceManifestSha256: string;
    modelManifestSha256: string;
    pageEvidenceSha256: string;
  };
  ownerConnectivity?: {
    web?: boolean;
    search?: string;
    searchAlternates?: string[];
    wind?: boolean;
    linkedPdf?: boolean;
    evidenceReadOutcomes?: boolean;
  };
  openAIResponsesProfile?:
    'text-only@1' | 'text-only-pinned@1' | 'text-only-astra@1' | 'text-only-comparison@1';
  ownerOpenAIResponses?: SecretNames;
  ownerGeminiFree?: SecretNames;
  ownerReasoningEffort?: string;
  ownerGoMimoFallback?: string;
  toolMenu?: string;
  researchDelivery?: string;
};
export type ConfigInput = Omit<ProjectConfig, 'limits' | 'interaction'> & {
  limits?: Partial<Limits>;
  interaction?: { maxQuestions?: number };
};
export type ProjectRecord = {
  schemaVersion: string;
  config: ProjectConfig;
  configSha256: string;
  projectId: string;
  persistence?: string;
};
export type Group = { policy: string; groupId: string };
export type Approval = {
  syntheticDataApproved?: boolean;
  providerApproved?: boolean;
  dataApproved?: boolean;
  costApproved?: boolean;
  openAIApproved?: boolean;
  dailyOpenAIPrimary?: DailyOpenAIBinding;
};
export type Schedule = Fields & {
  scheduledInstant: string;
  timeZone: string;
  maxLatenessMs: number;
};
export type UserSelection = {
  chatFirstHop?: 'openai-responses@1';
  question: string;
  sourceManifestSha256: string | null;
  authorization?: Approval | null;
  dailyBriefBudget?: string;
  memoryMode?: string;
  memoryEntryIds?: string[];
  memoryIntents?: Fields[];
  taskTime?: { anchorInstant?: string; timeZone?: string; marketCalendar?: unknown };
  schedule?: Schedule;
  reportDelivery?: string;
  knowledgeVectorEvidence?: Fields;
  chartSkill?: string;
  researchDepth?: string;
  reasoningEffort?: string;
  ownerLinkedPdfRevision?: string;
  skillId?: string;
  geminiPublicSha256?: string;
};
export type SubmitTask = TaskRef &
  Omit<UserSelection, 'dailyBriefBudget'> & {
    sendImagePage?: number;
    dailyBriefBudget?: boolean;
    harness?: 'single-call@1';
    requireUnusedRunId?: true;
    expectedConfigSha256?: string;
    expectedPostgresProjectId?: string;
    enableOwnerClarification?: boolean;
    ownerMemoryCapture?: unknown;
    specialistSelection?: unknown;
    methodPreview?: unknown;
  };
export type FrozenTask = UserSelection & {
  visualPdf?: import('../pdf/visual-proof.mts').VisualPage;
  researchMethod?: {
    schemaVersion: 'research-template-method@1';
    id: string;
    revision: number;
    templateSha256: string;
    previewSha256: string;
  };
  harness?: 'single-call@1';
  schemaVersion: string;
  runId: string;
  projectId: string;
  config: ProjectConfig;
  grantId: string;
  memoryIntents: Fields[];
  memoryLibraryId: string | null;
  memorySelection?: MemorySelection;
  admission?: Group;
  specialistSelection?: Fields & { selection: unknown };
  ownerMemoryCaptureBinding?: string;
  ownerClarification?: string;
  researchControl?: string;
  chartPromptRevision?: string;
  financialMethodsRevision?: string;
  ownerWebExcerptRevision?: string;
  ownerEvidenceReadRevision?: string;
  researchProfileRevision?: string;
  knowledgeVersion?: string;
  hostProjection?: string;
  childInputProjection?: string;
  reportGuidance?: string;
};
export type MemoryIntent = ProjectRef & {
  operation: 'save' | 'revise' | 'forget' | 'pause' | 'restore' | 'pin' | 'unpin';
  text?: string;
  entryId?: string;
  expectedRevision?: number;
  intentId: string;
  explicit: boolean;
};
export type Controls = {
  gateway?: Gateway;
  apiKey?: string;
  openAIKey?: string;
  geminiFreeKey?: string;
  goHealth?: { outage(signal?: AbortSignal): Promise<boolean>; observe(fact: unknown): void };
  fetchImpl?: ProjectFetch;
  hostSignal?: AbortSignal;
  onCheckpoint?: (fact: unknown) => unknown;
  signal?: AbortSignal;
  dispatch?: boolean;
  embeddingBackend?: unknown;
  localEmbedding?: unknown;
  ownerWebTransport?: object;
  dailyPublisherPass?: import('../conversation/daily-publisher-recovery.mts').DailyPublisherPass;
  ownerWindSettings?: unknown;
  ownerSearchSettings?: Parameters<
    typeof import('../gui-host/owner-web.mts').openOwnerWeb
  >[0]['searchSettings'];
  ownerWindFetch?: typeof fetch;
  observeGuiRun?: (event: unknown) => unknown;
  observeOpenAIResponsesUsage?: DirectOptions['observeUsageShape'];
  ownerAdmission?: boolean;
  checkpointAccess?: string;
  onDelivery?: (value: unknown) => unknown;
  ownerMemoryCapture?: unknown;
  ownerRecentContext?: OwnerRecentContextGrant;
  ownerMemoryRecall?: import('../providers/contracts.mts').PrivateReference;
  confirmDailyOpenAI?: (binding: DailyOpenAIBinding, ordinal: number) => Promise<void>;
};
export type Reservation = {
  rootId: string;
  runId: string;
  modelOrdinal: number;
  purpose?: string;
  inputHash: string;
};
export type Ticket = Reservation & { routeId: string; ticketId: string; status: string };
export type ProjectFetch = (
  url: string | URL | Request,
  init?: RequestInit,
  context?: Reservation | null
) => Promise<Response>;
export type GatewayInput = import('../providers/contracts.mts').GatewayRequest;
export type DispatchInput = {
  messages: {
    role: string;
    content?: string;
    result?: { value?: { kind?: string; memoryRefs: unknown[] } };
  }[];
  reservation?: Reservation;
  signal?: AbortSignal;
};
export type Gateway = { mode: string; inputBudget?: unknown; next(input: GatewayInput): unknown };
export type RunBinding = { runId: string };
export type BoundGateway = Omit<
  RuntimeGateway,
  'bindRun' | 'bindRunAsync' | 'selectGeminiBeforeDispatch'
> & {
  bindRun(binding: RunBinding): BoundGateway;
  bindRunAsync?(binding: RunBinding): Promise<BoundGateway>;
  selectGeminiBeforeDispatch?(
    signal?: AbortSignal
  ): Promise<{ model: string; gateway: BoundGateway } | null>;
};
export type Adapter = { id: string; version: string; contentSha256?: string };
export type MemoryKey = { id: string; revision: number; sha256: string };
export type MemorySelection = { entries: MemoryKey[]; libraryId: string };
export type Run = { runId: string; status: string };
export type ProjectOptions = {
  readOnly?: boolean;
  existingOnly?: boolean;
  profile?: string;
  leaseMs?: number;
  queueTimeoutMs?: number;
  pollMs?: number;
  capacity?: number;
  maxAttempts?: number;
};

export type ProjectTransport = {
  privateReference?: import('../providers/contracts.mts').PrivateReference;
  apiKey?: string;
  fetchImpl?: ProjectFetch;
  ownerIdleTimeout?: boolean;
  observeTransport?: (fact: unknown) => unknown;
  authorization?: Approval | null;
};
export type ChatOptions = ProjectTransport & {
  provider: string;
  endpoint: string;
  model: string;
  stream: boolean;
  researchProfile?: string;
  reasoningEffort?: string;
  reasoningEffortProfile?: string;
};
export type DirectOptions = ProjectTransport & {
  pinnedTextModel?: string;
  comparisonTextModel?: string;
  selectedImage?: import('../providers/visual-page-request.mts').SelectedImage;
  maxOutputTokens?: number;
  maxInputBytes: number;
  ownerRecentContext?: RecentContextProjector;
  observeUsageShape?: (fact: OpenAIResponsesUsageDiagnostic) => void;
};
export type FreeOptions = Omit<ProjectTransport, 'authorization'> & {
  model: string;
  publicPrompt: string;
  maxOutputTokens: number;
  authorization: { approvedPublicOnly: true; freeProjectVerified: true };
};
export type AdmissionOptions = {
  session: object;
  runId: string;
  beforeDispatch?: (input: DispatchInput, ticket: Reservation) => Promise<void>;
  sameGroupFallback?: Gateway;
  independentFallback?: BoundGateway;
  shouldUseDirect?: (signal: AbortSignal) => Promise<boolean>;
  modelRoute?: string;
  protectedGlmAlternate?: boolean;
};
