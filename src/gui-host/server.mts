import {
  PROFILE as PUBLIC_SOFR_PROFILE,
  publicSofrWebAuthority
} from '../data/public-sofr-profile.mjs';
import { household } from '../household/workspace.mts';
import { workspacePanel } from '../portfolio-ledger/workspace-panel.mts';
import { privateHoldingIntent } from '../gui/portfolio-intent.mts';
import { workspaceQuery } from '../portfolio-ledger/workspace-query.mts';
import { bindOwnerMemoryRecall, type OwnerMemoryRecallHost } from '../owner-memory/recall.mts';
import { readOwnerRequestUsage } from './owner-request-usage.mts';
import { readBrowserAsset } from './browser-assets.mts';
import {
  ownerTimelineScope,
  ownerTimelineScopeHeader,
  readOwnerTimeline
} from './owner-timeline.mts';
import { readOwnerSavedResearch } from './owner-saved-research.mts';
import {
  permitsDailyOpenAIOccurrence,
  readDailyOpenAIApproval,
  requireCurrentDailyOpenAIApproval,
  type DailyOpenAIBinding
} from './daily-openai-permit.mts';
import { bindHome, type HomeOptions } from '../home-recommendations/host.mts';
import {
  bindOwnerRecentContext,
  type OwnerRecentContextBinding,
  type OwnerRecentContextGrant
} from '../recent-context/dispatch.mts';
import type { StoredSource } from '../artifacts/result-store.mts';
import {
  ownerCaptureBinding,
  readConversationMemoryCard,
  confirmSuggestedConversationMemory
} from '../owner-memory/conversation-capture.mjs';
import { ownerToolCatalog } from './tool-catalog.mts';
import { isResearchSkillChoice } from '../finance/financial-analysis-methods.mts';
import {
  INPUT_CHART_SKILL,
  INPUT_CHART_AUTO,
  hasSuppliedChartData
} from '../finance/chart/input.mts';
import type { DueFollowUp } from '../schedule/follow-up-due.mts';
import { dailyBriefLabel, dailyWindowHours } from '../conversation/daily-context.mts';
import {
  readDailyOfficialSnapshot,
  type OfficialBriefFeedRecord
} from '../conversation/daily-official-candidates.mts';
import {
  CHART_COMPUTE_DATE_MODE,
  CHART_PDF_COMPUTE_CANONICAL,
  linkedChartComputeMode,
  chartComputeAvailable
} from '../finance/chart/compute.mts';
import { AGENT_CHART_SKILL, agentChartChoice } from '../finance/chart/agent.mts';
import { OWNER_CHART_SKILL, OWNER_CHART_AUTO } from '../finance/chart/owner.mts';
import {
  readResearchIntent,
  isAutoResearchProfile,
  isDeepResearchProfile,
  readDeepResearchProgress
} from '../tools/research-intent.mts';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Dirent } from 'node:fs';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createConversation,
  verifyConversationTarget,
  inspectConversationMessage,
  readConversationTurn,
  readDailyConversationBaseline,
  readConversationMessage,
  readConversationDisplayPage,
  readConversationDisplayTurns,
  readConversationInput,
  readConversationHistoryEntry,
  readConversationMemoryCapture,
  titleForConversationInput,
  submitConversationMessage,
  workConversationMessage,
  cancelConversationMessage,
  readConversationBody,
  readConversationSources
} from '../conversation/service.mts';
import {
  createResearchProject,
  dailyWatchConfigVersion,
  inspectResearchProject,
  inspectResearchTask,
  maintainOwnerGuiAdmission,
  readProjectJson,
  supportsOwnerFreeform,
  updateResearchProject,
  validateResearchConfig
} from '../research-project/project.mts';
import {
  importProjectSources,
  importUploadedPdf,
  PROJECT_SOURCE_LIMITS
} from '../research-project/sources.mts';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage/files.mts';
import {
  OWNER_LINKED_PDF_REVISION,
  OWNER_LINKED_PDF_LOCAL_MISS,
  OWNER_LINKED_PDF_INDEXED_CELLS,
  prepareOwnerSearch
} from './owner-web.mts';
import { prepareOwnerDailyDigest } from './daily-digest-delivery.mts';
import { prepareScheduledSmtp } from '../schedule/smtp.mts';
import {
  createScheduledReportEmailHook,
  deliverDailyBriefCopy,
  type DailyBriefCopyPolicy,
  inspectScheduledEmailDelivery,
  prepareFullWatchEmail
} from '../schedule/report-email.mts';
import { openPostgresDailyWatch } from './daily-postgres.mts';
import { DAILY_TIME_ZONE, dailySlot } from './daily-watch.mts';
import { dailyBriefDiagnostics } from './daily-brief-diagnostics.mts';
import { createSkillCatalog } from '../skills/catalog.mts';
import { offerReasoningEffort } from '../providers/chat.mts';
import { readConversationProgress, readConversationRecovery } from '../conversation/progress.mts';
import { readGuiResearchProgress, readGuiReasoningEffort } from './progress.mts';
import { createGoHealth } from '../providers/go-health.mts';
import { prepareGuiLiveConfig } from './live-config.mts';
import { prepareOwnerLangfuse } from './langfuse.mts';
import { OWNER_MEMORY_JSON_LIMIT } from '../owner-memory/http.mjs';
import { configuredProjectPostgresUrl, projectPostgres } from '../research-project/persistence.mts';
import {
  freezeMaterialSelection,
  listMaterialChoices,
  previewMaterialSelection,
  readMaterialSelection,
  resolveMaterialSelectionForSubmit
} from '../research-project/material-selection.mts';
import { ownerClarification, prepareOwnerResponse } from './owner-clarification.mts';
import {
  eligibleAnswer,
  isAnswerReference,
  type AnswerReference
} from '../conversation/answer-reference.mts';
import { ownerAnswerFeedback } from '../feedback/workspace.mts';
import { sha256 } from '../artifacts/source.mts';
import { verifiedPostgresTables } from '../postgres/async-transaction.mts';
import { dailyTables } from '../postgres/schema.mts';
import { acquirePostgresScheduledWorker } from '../postgres/scheduled-worker.mts';

type Config = ReturnType<typeof validateResearchConfig>;
type PublicSource = { id: string; title: string; documentId: string };
type WorkspaceRole = 'combined' | 'web' | 'scheduled-worker';
type HostEndpoint = {
  handle: (request: Request) => Response | null | undefined | Promise<Response | null | undefined>;
  available: (request: IncomingMessage) => boolean | Promise<boolean>;
};
type ConversationBinding = Parameters<typeof ownerCaptureBinding>[0];
type ConversationInput = Awaited<ReturnType<typeof readConversationInput>>;
type CaptureInput = {
  text: string;
  sourceManifestSha256: string | null;
  approveGeminiPublic?: boolean;
  geminiPublicSha256?: string;
};
type RunView = {
  status: string;
  definition?: { config?: { researchControl?: string; researchProfile?: string } };
  snapshot?: {
    messages?: Parameters<typeof readResearchIntent>[0];
    proposal?: unknown;
  };
};
type Outlook = {
  kind?: string;
  publicationStatus?: string | null;
  answer?: { text?: string; warning?: string };
  publication?: { content?: { text?: string }; receipt?: { revision?: number } };
  report?: { text: string; sha256: string } | null;
  deliveryWarning?: string;
  revision?: {
    revisionId: string;
    sources?: readonly {
      sourceId: string;
      text: string;
      sha256: string;
      page?: number;
      pdf?: StoredSource['pdf'];
    }[];
  } | null;
};
type MailReceipt = { status: string; attempts?: number };
type MailJob = {
  projectDir: string;
  watchId: string;
  date: string;
  conversationId: string;
  messageId: string;
  runId: string | null;
  scheduledAt: string;
  briefLabel?: string;
  signal: AbortSignal;
};
type WebSubmission = {
  answerReference?: AnswerReference;
  projectDir: string;
  conversationId: string;
  messageId: string;
  text: string;
  sourceManifestSha256: string | null;
  chatFirstHop?: 'openai-responses@1';
  dailyResearch?: {
    watchId: string;
    date: string;
    revision: number;
    baseline: Record<string, unknown> | null;
    followUps?: DueFollowUp[];
  };
  dailyBrief?: {
    skill: unknown;
    asOf: string;
    windowHours?: number;
    officialPublishers?: unknown;
  };
  dailyBriefHarness?: Parameters<typeof submitConversationMessage>[0]['dailyBriefHarness'];
  chartSkill?: string;
  researchDepth?: string;
  reasoningEffort?: string;
  ownerLinkedPdfRevision?: string;
  skillId?: string;
  approveGeminiPublic?: true;
  ownerMemoryCapture?: ConversationBinding;
  materialSelectionId?: string;
  authorization?: {
    providerApproved: true;
    dataApproved: true;
    costApproved: true;
    openAIApproved?: true;
    dailyOpenAIPrimary?: DailyOpenAIBinding;
  };
};
type SubmittedTurn = { runId: string; status: string | undefined; messageId: string };
function submitWebTurn(binding: WebSubmission): Promise<SubmittedTurn> {
  return submitConversationMessage({
    authorization: undefined,
    dailyResearch: undefined,
    dailyBrief: undefined,
    chartSkill: undefined,
    researchDepth: undefined,
    reasoningEffort: undefined,
    ownerLinkedPdfRevision: undefined,
    skillId: undefined,
    approveGeminiPublic: undefined,
    enableOwnerClarification: undefined,
    ownerMemoryCapture: undefined,
    ...binding
  });
}

type FixtureTurn = { role: string; result?: { value?: { sourceId?: string; text?: string } } };
type WorkspaceOptions = {
  projectDir?: string;
  // Trusted authenticated mount only. A missing Project must never initialize.
  expectedExistingProjectId?: string;
  origin?: string;
  liveConfig?: unknown;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  ownerWebTransport?: Parameters<typeof workConversationMessage>[0]['ownerWebTransport'];
  ownerWindFetch?: Parameters<typeof workConversationMessage>[0]['ownerWindFetch'];
  dailyClock?: () => number;
  onDailyCompleted?: (job: MailJob) => Promise<MailReceipt | undefined>;
  dailyBriefCopy?: DailyBriefCopyPolicy;
  // Only a trusted launcher's public, already acquired records. This never
  // adds a fetch path or takes source settings from a browser or Watch.
  dailyOfficialPublishers?: readonly OfficialBriefFeedRecord[];
  // Dedicated Worker composition only. Never read from a watch or an HTTP request.
  dailyBriefHarness?: WebSubmission['dailyBriefHarness'];
  // Trusted test launcher only. Never read this from a browser or infer it from a Key.
  isolatedDailyOpenAITrial?: true;
  smtpOptions?: Parameters<typeof prepareScheduledSmtp>[1];
  ownerDailyDigest?: ReturnType<typeof prepareOwnerDailyDigest>;
  langfuseOptions?: Parameters<typeof prepareOwnerLangfuse>[1];
  afterConversationWork?: (binding: { conversationId: string; messageId: string }) => unknown;
  homeRecommendations?: HomeOptions;
  ownerMemoryManagement?: HostEndpoint;
  ownerRecentContext?: OwnerRecentContextBinding;
  ownerMemoryRecall?: OwnerMemoryRecallHost;
  resolveOwnerMemoryCapture?: (binding: {
    req: IncomingMessage;
    conversationId: string;
    messageId: string;
    ownerText: string;
    projectId: string;
  }) => ConversationBinding | Promise<ConversationBinding>;
  scheduleManagement?: HostEndpoint;
  processRole?: WorkspaceRole;
};
function onlyFedSnapshot(value: unknown) {
  return Array.isArray(value) && value.length <= 12
    ? value.filter(
        (item) => item && typeof item === 'object' && item.publisher === 'federal-reserve'
      )
    : undefined;
}
type HistoryRow = { id: string; title?: string | null; lastActivity?: bigint | null };
type Paging = { before?: string; through?: string };
function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';
}

const routeId = '[A-Za-z0-9_-]{1,48}';
const idPattern = new RegExp('^' + routeId + '$');
const conversationPath = new RegExp('^/api/conversations/(' + routeId + ')$');
const pagedConversationPath = new RegExp(
  '^/api/conversations/(' + routeId + ')\\?turns=50(?:&(before|through)=(' + routeId + '))?$'
);
const pdfPath = new RegExp('^/api/conversations/(' + routeId + ')/pdf$');
const pdfId = /^[a-f0-9]{64}$/;
const dailyPath = new RegExp('^/api/daily-watch(?:/(w[a-f0-9]{24}))?$');
const progressPath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/progress$'
);
const eventsPath = new RegExp(
  '^/api/conversations/(' +
    routeId +
    ')/messages/(' +
    routeId +
    ')/progress/events(?:[?]after=([^&]*))?$'
);
const reportPath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/report[.]md$'
);
const feedbackPath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/feedback$'
);
const usagePath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/usage$'
);
const bodyPath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/body$'
);
const sourcesPath = new RegExp(
  '^/api/conversations/(' + routeId + ')/messages/(' + routeId + ')/sources$'
);
const actionPath = new RegExp(
  '^/api/conversations/(' +
    routeId +
    ')/messages(?:/(' +
    routeId +
    ')/(work|cancel|confirm-memory|clarification))?$'
);
const config = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'fixture' as const,
    provider: 'fixture',
    protocol: 'fixture@1' as const,
    model: 'gui-local-demo'
  },
  capabilities: ['report']
};
const validatedConfig = validateResearchConfig({ ...config, contextBytes: 1048576 });
const seedFiles = [
  ['etf-fees.md', 'ETF 费率样例'],
  ['etf-tracking.md', 'ETF 跟踪样例']
];
const uiRoot = new URL('../gui/', import.meta.url);
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/gui.mjs', ['gui.mjs', 'text/javascript']],
  ['/schedule-management-page.mjs', ['schedule-management-page.mjs', 'text/javascript']],
  ['/schedule-management-page.css', ['schedule-management-page.css', 'text/css']],
  ['/home-recommendations.mjs', ['home-recommendations.mjs', 'text/javascript']],
  ['/owner-memory.mjs', ['owner-memory.mjs', 'text/javascript']],
  ['/markdown.mjs', ['markdown.mjs', 'text/javascript']],
  ['/portfolio-intent.mjs', ['portfolio-intent.mjs', 'text/javascript']],
  ['/public-pdf-navigation.mjs', ['public-pdf-navigation.mjs', 'text/javascript']],
  ['/clarification.mjs', ['clarification.mjs', 'text/javascript']],
  ['/answer-feedback.mjs', ['answer-feedback.mjs', 'text/javascript']],
  ['/request-usage.mjs', ['request-usage.mjs', 'text/javascript']],
  ['/answer-image.mjs', ['answer-image.mjs', 'text/javascript']],
  ['/brand-mark.mjs', ['brand-mark.mjs', 'text/javascript']],
  ['/vendor/marked-16.4.2.mjs', ['vendor/marked-16.4.2.mjs', 'text/javascript']],
  ['/gui.css', ['gui.css', 'text/css']],
  ['/financial-chart-view.mjs', ['financial-chart-view.mjs', 'text/javascript']]
]);

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
function reject(status: number, code: string): never {
  throw new RequestError(status, code);
}
function exact(input: unknown, keys: readonly string[]): input is Record<string, unknown> {
  return (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    Object.keys(input).sort().join() === [...keys].sort().join()
  );
}
async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) reject(413, 'INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function inputFor(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  if (req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json')
    reject(415, 'JSON_REQUIRED');
  const bytes = await readBody(req, 18432);
  try {
    const input: unknown = JSON.parse(bytes.toString('utf8'));
    return input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : null;
  } catch {
    reject(400, 'INVALID_JSON');
  }
}
const readableDelivery = (output: ReturnType<typeof projectedOutput> | null) =>
  Boolean(output?.answer || output?.report?.text);
function projectedOutput(output: Outlook, feedback = false) {
  const answer = output.answer ?? output.publication?.content;
  return {
    kind: output.kind,
    publicationStatus: output.publicationStatus ?? null,
    answer: answer?.text ?? null,
    ...(feedback &&
    output.publicationStatus === 'published' &&
    answer?.text &&
    answer.text === output.publication?.content?.text &&
    output.publication.receipt?.revision
      ? {
          feedbackTarget: {
            revision: output.publication.receipt.revision,
            bodySha256: sha256(answer.text)
          }
        }
      : {}),
    report: output.report
      ? {
          text: output.report.text,
          sha256: output.report.sha256,
          revisionId: output.revision?.revisionId
        }
      : null,
    sources:
      output.revision?.sources?.map(({ sourceId, text, sha256, page, pdf }) => ({
        sourceId,
        text,
        sha256,
        ...(pdf ? { pdfPage: page } : {})
      })) ?? [],
    warning: output.deliveryWarning ?? output.answer?.warning ?? null
  };
}
function demoGateway(source: PublicSource | undefined) {
  const proposed = (name: string, args: Record<string, unknown>) => ({
    kind: 'calls',
    calls: [{ id: name, name, arguments: args }]
  });
  return {
    mode: 'fixture',
    async next({ messages }: { messages: readonly FixtureTurn[] }) {
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.result?.value);
      if (!results.length)
        return proposed('read_page', { documentId: source!.documentId, page: 1 });
      if (!results[0]?.sourceId || typeof results[0].text !== 'string')
        throw new Error('Fixture source unavailable');
      if (results.length === 1)
        return proposed('save_report', {
          text: [
            '# 离线演练报告',
            '',
            '这份演练报告由固定脚本生成，不是模型对问题的分析。',
            '',
            results[0].text.trim(),
            '',
            '来源：[1]'
          ].join('\n'),
          sourceIds: [results[0].sourceId]
        });
      return { kind: 'final', text: '演练报告已保存。' };
    }
  };
}
async function guiProject(
  projectDir: string,
  expectedConfig: Config,
  live: unknown,
  freeform: boolean,
  expectedExistingProjectId?: string
) {
  let project;
  let created = false;
  try {
    project = await inspectResearchProject({ projectDir });
  } catch (e) {
    if (expectedExistingProjectId !== undefined || errorCode(e) !== 'ENOENT') throw e;
    project = await createResearchProject({ directory: projectDir, config: expectedConfig });
    created = true;
  }
  if (
    expectedExistingProjectId !== undefined &&
    (project.projectId !== expectedExistingProjectId ||
      project.persistence !== 'postgres@1' ||
      !isDeepStrictEqual(project.config, expectedConfig))
  )
    reject(409, 'GUI_EXISTING_PROJECT_BINDING');
  if (!isDeepStrictEqual(project.config, expectedConfig)) {
    const {
      ownerConnectivity: oldConnectivity,
      ownerOpenAIResponses: oldOpenAI,
      ownerGeminiFree: oldGemini,
      ...oldBase
    } = project.config;
    const {
      ownerConnectivity: nextConnectivity,
      ownerOpenAIResponses: nextOpenAI,
      ownerGeminiFree: nextGemini,
      ...nextBase
    } = expectedConfig;
    // Only the trusted launch config can change connectivity on this existing
    // owner project. Other changes still fail closed. Old Run definitions
    // retain their original profile and historical readback.
    if (
      !freeform ||
      !isDeepStrictEqual(oldBase, nextBase) ||
      (!nextConnectivity &&
        !oldConnectivity &&
        !oldOpenAI &&
        !nextOpenAI &&
        !oldGemini &&
        !nextGemini)
    ) {
      reject(400, live ? 'GUI_LIVE_PROJECT_REQUIRED' : 'GUI_DEMO_PROJECT_REQUIRED');
    }
    project = await updateResearchProject({
      projectDir,
      config: expectedConfig,
      expectedConfigSha256: project.configSha256
    });
  }
  projectDir = await safeDirectory(projectDir);
  const sources =
    freeform || expectedConfig.openAIResponsesProfile === PUBLIC_SOFR_PROFILE
      ? []
      : await Promise.all(
          seedFiles.map(async ([name, title]) => {
            const { manifestSha256, catalog } = await importProjectSources({
              projectDir,
              files: [fileURLToPath(new URL(name, uiRoot))]
            });
            if (!catalog) reject(500, 'GUI_FIXTURE_CATALOG_UNAVAILABLE');
            return { id: manifestSha256, title, documentId: catalog.documents[0].id };
          })
        );
  return {
    created,
    projectDir,
    sources,
    projectId: project.projectId,
    configSha256: project.configSha256,
    persistence: project.persistence
  };
}

// Trusted server composition only. An account host must authenticate and
// resolve its Project before mounting this listener-free handler.
export async function createLocalGuiWorkspace(options: WorkspaceOptions = {}) {
  return openWorkspace('mount', options);
}

// Only startLocalGui owns a loopback listener. A caller-supplied origin or a
// host option must never be enough to enable local source-bound uploads.
async function openWorkspace(
  scope: 'mount' | 'loopback' | 'isolated-trial',
  options: WorkspaceOptions
) {
  const {
    projectDir: configuredProjectDir,
    expectedExistingProjectId,
    origin: mountOrigin,
    liveConfig,
    env = process.env,
    fetchImpl,
    ownerWebTransport,
    ownerWindFetch,
    dailyClock,
    onDailyCompleted,
    dailyBriefCopy,
    dailyOfficialPublishers,
    dailyBriefHarness,
    isolatedDailyOpenAITrial,
    smtpOptions,
    ownerDailyDigest,
    langfuseOptions,
    afterConversationWork,
    homeRecommendations,
    ownerMemoryManagement,
    ownerRecentContext,
    ownerMemoryRecall,
    resolveOwnerMemoryCapture,
    scheduleManagement,
    processRole = 'combined'
  } = options;
  if (!['combined', 'web', 'scheduled-worker'].includes(processRole))
    reject(400, 'INVALID_GUI_PROCESS_ROLE');
  if (
    dailyBriefHarness !== undefined &&
    (dailyBriefHarness !== 'single-call@1' ||
      processRole !== 'scheduled-worker' ||
      isolatedDailyOpenAITrial)
  )
    reject(400, 'INVALID_DAILY_BRIEF_HARNESS');
  if (typeof configuredProjectDir !== 'string') reject(400, 'GUI_PROJECT_REQUIRED');
  const consumesDaily = processRole !== 'web';
  if (
    homeRecommendations &&
    (processRole !== 'web' ||
      !homeRecommendations.store ||
      typeof homeRecommendations.resolveSession !== 'function')
  )
    reject(500, 'INVALID_HOME_RECOMMENDATION_HOST');
  if (resolveOwnerMemoryCapture !== undefined && typeof resolveOwnerMemoryCapture !== 'function')
    reject(500, 'INVALID_OWNER_MEMORY_CAPTURE_HOST');
  if (
    ownerMemoryManagement !== undefined &&
    (!ownerMemoryManagement ||
      typeof ownerMemoryManagement.handle !== 'function' ||
      typeof ownerMemoryManagement.available !== 'function')
  ) {
    reject(500, 'INVALID_OWNER_MEMORY_HOST');
  }
  if (
    scheduleManagement !== undefined &&
    (!scheduleManagement ||
      typeof scheduleManagement.handle !== 'function' ||
      typeof scheduleManagement.available !== 'function')
  ) {
    reject(500, 'INVALID_SCHEDULE_MANAGEMENT_HOST');
  }
  const live = liveConfig === undefined ? null : prepareGuiLiveConfig(liveConfig, env);
  const publicSofr = live?.config.openAIResponsesProfile === PUBLIC_SOFR_PROFILE;
  if (publicSofr && (scope !== 'loopback' || processRole !== 'web'))
    reject(400, 'GUI_PUBLIC_SOFR_LOOPBACK_WEB_ONLY');
  const mode = live ? 'live-research' : 'offline-demo';
  const goHealth =
    live?.openAIKey || live?.geminiFreeKey ? createGoHealth({ fetchImpl }) : undefined;
  const telemetry = live && !publicSofr ? prepareOwnerLangfuse(env, langfuseOptions) : null;
  let telemetryLoop: ReturnType<typeof setInterval> | undefined;
  const expectedConfig = live?.config ?? validatedConfig;
  const wrongProject = live ? 'GUI_LIVE_PROJECT_REQUIRED' : 'GUI_DEMO_PROJECT_REQUIRED';
  const freeform = supportsOwnerFreeform(expectedConfig);
  const localPdf = live?.config.capabilities.includes('pdf') === true;
  if (
    localPdf &&
    (scope !== 'loopback' ||
      processRole !== 'combined' ||
      homeRecommendations ||
      ownerMemoryManagement ||
      ownerRecentContext ||
      ownerMemoryRecall ||
      resolveOwnerMemoryCapture ||
      scheduleManagement)
  )
    reject(400, 'GUI_PDF_EVIDENCE_LOCAL_ONLY');
  const acceptsPdf = freeform || localPdf;
  const materialPreflight = localPdf && !freeform;
  const admissionMode = env.ETF_GUI_CONCURRENT_ADMISSION;
  if (admissionMode !== undefined && !['0', '1'].includes(admissionMode))
    reject(500, 'GUI_ADMISSION_MODE_INVALID');
  if (admissionMode === '1' && !freeform) reject(500, 'GUI_ADMISSION_MODE_UNSUPPORTED');
  const ownerAdmission = admissionMode === '1',
    workerCapacity = ownerAdmission ? 5 : 1;
  const needsConsent = live && !freeform;
  const reasoningEffort = offerReasoningEffort(expectedConfig);
  const connectivity = expectedConfig.ownerConnectivity ?? {};
  const chartAvailable = freeform;
  const agentChart = chartAvailable && Boolean(live) && env.ETF_GUI_AGENT_FINANCIAL_CHART === '1';
  const chartCompute = agentChart && env.ETF_GUI_CHART_COMPUTE === '1' && chartComputeAvailable();
  const chartAuto =
    chartAvailable && connectivity.wind === true && env.ETF_GUI_FINANCIAL_CHART_AUTO === '1';
  const ownerSearchSettings = Object.fromEntries(
    [connectivity.search, ...(connectivity.searchAlternates ?? [])]
      .filter(Boolean)
      .map((provider) => [provider, prepareOwnerSearch(provider, env)])
  );
  const ownerWindSettings = connectivity.wind
    ? (await import('./owner-wind.mts')).prepareOwnerWind(true, env)
    : undefined;
  // Qualify the explicitly selected store before creating the Project or opening
  // a listener/worker. Provider overrides cannot change the persistence binding
  // used by the Project, and a database failure must not select a local store.
  const postgresUrl = configuredProjectPostgresUrl();
  if (expectedExistingProjectId !== undefined && (scope !== 'mount' || !postgresUrl))
    reject(409, 'GUI_EXISTING_PROJECT_BINDING');
  const qualifiedTables = postgresUrl
    ? await verifiedPostgresTables(postgresUrl, freeform ? dailyTables : [])
    : [];
  const demo = await guiProject(
    configuredProjectDir,
    expectedConfig,
    live,
    freeform,
    expectedExistingProjectId
  );
  const projectDir = demo.projectDir;
  const authenticatedMount =
    scope === 'mount' && expectedExistingProjectId === demo.projectId && processRole === 'web';
  const timelineScope = authenticatedMount ? ownerTimelineScope(demo.projectId) : undefined;
  const timelineHeaders = {
    'cache-control': 'private, no-store',
    vary: 'Cookie, X-Owner-Timeline-Workspace'
  };
  const authenticatedOwnerResearch =
    authenticatedMount && freeform && demo.persistence === 'postgres@1';
  const householdEnabled = authenticatedMount && qualifiedTables.includes('household_events');
  const feedbackEnabled = authenticatedMount && qualifiedTables.includes('answer_feedback_events');
  const savedResearch = authenticatedMount;
  const savedAssets: [string, [string, string]][] = savedResearch
    ? [
        ['/saved-research', ['saved-research.html', 'text/html']],
        ['/saved-research.css', ['saved-research.css', 'text/css']],
        ['/saved-research.mjs', ['saved-research.mjs', 'text/javascript']]
      ]
    : [];
  const timelineAssets: [string, [string, string]][] = authenticatedMount
    ? [
        ['/timeline', ['owner-timeline.html', 'text/html']],
        ['/owner-timeline.css', ['owner-timeline.css', 'text/css']],
        ['/owner-timeline.mjs', ['owner-timeline.mjs', 'text/javascript']]
      ]
    : [];
  const assetsByPath = new Map(
    await Promise.all(
      [...assets, ...savedAssets, ...timelineAssets].map(
        async ([route, [name, type]]) =>
          [
            route,
            {
              bytes: await (name.endsWith('.mjs')
                ? readBrowserAsset(name)
                : readFile(new URL(name, uiRoot))),
              type
            }
          ] as const
      )
    )
  );
  const hostSignal = new AbortController();
  const publicSofrHost = publicSofr
    ? publicSofrWebAuthority({ signal: hostSignal.signal, fetchImpl })
    : undefined;
  // An unconfigured programmatic Research host can still serve ordinary
  // conversations; only a verified PostgreSQL Project owns Daily state.
  const dailyProject =
    freeform && postgresUrl ? await inspectResearchProject({ projectDir }) : null;
  const dailyDatabase = dailyProject ? projectPostgres(dailyProject) : undefined;
  const dailyConfigVersion = dailyProject ? dailyWatchConfigVersion(dailyProject) : null;
  const labeledDailyBriefOnly = env.ETF_GUI_DAILY_WATCH_SKILL_SCOPE === 'labeled';
  const dailyFollowUpRead = env.ETF_GUI_DAILY_FOLLOW_UPS === '1';
  const dailyBriefSkill =
    dailyDatabase &&
    env.ETF_GUI_DAILY_AUTORUN === '1' &&
    env.ETF_GUI_DAILY_WATCH_SKILL === 'daily-watch-brief'
      ? await (
          await createSkillCatalog({
            root: fileURLToPath(new URL('../owner-skills/', import.meta.url)),
            maxBytes: 3000
          })
        ).read('daily-watch-brief')
      : undefined;
  const suppliedOfficial =
    connectivity.web === true && dailyBriefSkill
      ? (dailyOfficialPublishers ??
        (processRole === 'scheduled-worker' && env.ETF_GUI_DAILY_FED_SNAPSHOT
          ? onlyFedSnapshot(await readDailyOfficialSnapshot(env.ETF_GUI_DAILY_FED_SNAPSHOT))
          : undefined))
      : undefined;
  const officialPublishers =
    Array.isArray(suppliedOfficial) && suppliedOfficial.length <= 12
      ? structuredClone(suppliedOfficial)
      : undefined;
  const morningHours = dailyBriefSkill
    ? dailyWindowHours(env.ETF_GUI_DAILY_MORNING_WINDOW_HOURS)
    : undefined;
  const eveningHours = dailyBriefSkill
    ? dailyWindowHours(env.ETF_GUI_DAILY_EVENING_WINDOW_HOURS)
    : undefined;
  if (
    isolatedDailyOpenAITrial !== undefined &&
    (isolatedDailyOpenAITrial !== true ||
      scope !== 'isolated-trial' ||
      processRole !== 'scheduled-worker' ||
      typeof fetchImpl !== 'function' ||
      dailyClock !== undefined ||
      !dailyDatabase ||
      expectedConfig.limits.model !== 1 ||
      !live?.openAIKey ||
      !live.config.ownerOpenAIResponses ||
      live.config.ownerConnectivity !== undefined ||
      env.ETF_GUI_DAILY_AUTORUN !== '1' ||
      dailyBriefSkill ||
      agentChart ||
      ownerAdmission ||
      ownerWebTransport ||
      ownerWindFetch ||
      ownerMemoryManagement ||
      ownerRecentContext ||
      ownerMemoryRecall ||
      resolveOwnerMemoryCapture ||
      scheduleManagement ||
      afterConversationWork ||
      smtpOptions ||
      onDailyCompleted ||
      ownerDailyDigest ||
      dailyBriefCopy ||
      telemetry)
  )
    reject(400, 'DAILY_OPENAI_TRIAL_HOST_INVALID');
  const daily = dailyDatabase
    ? await openPostgresDailyWatch(projectDir, dailyDatabase, demo.created, dailyClock)
    : null;
  const home =
    homeRecommendations && daily && live
      ? bindHome(homeRecommendations, demo.projectId, projectDir, daily)
      : undefined;
  let smtp: ReturnType<typeof prepareScheduledSmtp> | undefined,
    digestProfile: ReturnType<typeof prepareOwnerDailyDigest> | null,
    fullWatch: ReturnType<typeof prepareFullWatchEmail> | undefined;
  try {
    digestProfile =
      daily && !isolatedDailyOpenAITrial
        ? (ownerDailyDigest ?? prepareOwnerDailyDigest(env, smtpOptions))
        : null;
    smtp =
      daily && !digestProfile && !isolatedDailyOpenAITrial
        ? prepareScheduledSmtp(env, smtpOptions)
        : null;
    const watchContent = env.ETF_DAILY_WATCH_EMAIL_CONTENT ?? 'text';
    if (!['text', 'full-report'].includes(watchContent)) reject(500, 'WATCH_FULL_EMAIL_MODE');
    if (daily && watchContent === 'full-report') {
      if (digestProfile || !smtp || onDailyCompleted) reject(500, 'WATCH_FULL_EMAIL_MODE');
      fullWatch = prepareFullWatchEmail({
        recipient: smtp.resolveDestination(),
        origin: env.ETF_DAILY_WATCH_EMAIL_OWNER_ORIGIN
      });
    }
  } catch (error) {
    daily?.close();
    throw error;
  }
  const ownerMailbox = fullWatch?.destination ?? smtp?.resolveDestination();
  // Bind owner confirmation to the provider's recipient+revision identity.
  const emailVersion = ownerMailbox?.version ?? (onDailyCompleted ? 'injected-owner-mail@1' : null);
  const deliveryHook: ((job: MailJob) => Promise<MailReceipt | undefined>) | undefined =
    onDailyCompleted ??
    (smtp && daily
      ? (createScheduledReportEmailHook({
          resolveConfirmedDestination: async ({
            watchId,
            date
          }: {
            watchId: string;
            date: string;
          }) =>
            (await daily.emailConfirmed(watchId, date, emailVersion, {
              fullWatchEmail: !!fullWatch
            })) &&
            (await holdsDailyFence()) &&
            !hostSignal.signal.aborted
              ? ownerMailbox
              : null,
          transport: smtp.transport,
          fullReportOrigin: fullWatch?.ownerOrigin,
          readPublishedParts: undefined
        }) as (job: MailJob) => Promise<MailReceipt>)
      : undefined);
  const emailConsentToken = deliveryHook ? randomUUID() : null;
  const emailPreview = ownerMailbox?.address.replace(/^(.).*@/, '$1***@');
  const digestVersion = digestProfile?.version ?? null;
  const digestConsentToken = digestProfile ? randomUUID() : null;
  const dailyAutorun = !!daily && env.ETF_GUI_DAILY_AUTORUN === '1';
  if (processRole === 'scheduled-worker' && !dailyAutorun && !digestProfile) {
    daily?.close();
    reject(400, 'SCHEDULED_WORKER_NOT_CONFIGURED');
  }
  let dailyFence: Awaited<ReturnType<typeof acquirePostgresScheduledWorker>> | undefined;
  try {
    const postgres = consumesDaily && (dailyAutorun || digestProfile) ? dailyDatabase : null;
    if (postgres) {
      const { connectionString, workspace } = postgres;
      if (!connectionString)
        throw Object.assign(new Error('PROJECT_POSTGRES_URL_REQUIRED'), {
          code: 'PROJECT_POSTGRES_URL_REQUIRED'
        });
      dailyFence = await acquirePostgresScheduledWorker({ connectionString, workspace });
    }
  } catch (error) {
    daily?.close();
    throw error;
  }
  const holdsDailyFence = async () => !dailyFence || (await dailyFence.held());
  let dailyLoop: ReturnType<typeof setInterval> | undefined,
    dailyFlight: Promise<void> | null = null,
    digestFlight: Promise<void> | null = null;
  const publicSources = demo.sources.map(({ id, title }) => ({ id, title }));
  let origin = mountOrigin;
  // Explicit owner-only launch opt-in. A conversation remains single-worker so
  // admission does not capture a racing/incomplete predecessor as history.
  const working = new Map<string, Promise<unknown>>(),
    submitting = new Set<string>(),
    cancelling = new Map<
      string,
      { messageId: string; promise: ReturnType<typeof cancelConversationMessage> }
    >();
  // Offline PostgreSQL worker checkpoints and cancellation can wait without
  // blocking the Web process. Keep the legacy path during submit and for live work.
  const asyncOfflineCancel = !live && !freeform && demo.persistence === 'postgres@1';
  const hasConversationSubmission = (id: string) =>
    [...submitting].some((key) => key.split('/')[0] === id);
  const cancelMessage = (conversationId: string, messageId: string) => {
    const existing = cancelling.get(conversationId);
    if (existing) {
      if (existing.messageId !== messageId) reject(409, 'GUI_WORKER_BUSY');
      return existing.promise;
    }
    if (!asyncOfflineCancel || hasConversationSubmission(conversationId))
      return cancelConversationMessage({ projectDir, conversationId, messageId });
    const promise = cancelConversationMessage({
      projectDir,
      conversationId,
      messageId,
      preferAsyncSession: true
    }).finally(() => cancelling.delete(conversationId));
    cancelling.set(conversationId, { messageId, promise });
    return promise;
  };
  let admissionLoop: ReturnType<typeof setInterval> | undefined,
    admissionFlight: Promise<unknown> | null = null;
  const sweepAdmission = () => {
    if (!ownerAdmission || hostSignal.signal.aborted) return;
    if (!admissionFlight)
      admissionFlight = maintainOwnerGuiAdmission({ projectDir })
        .catch(() => {
          /* Keep unavailable evidence held. */
        })
        .finally(() => {
          admissionFlight = null;
        });
    return admissionFlight;
  };
  const used = () => new Set([...working.keys(), ...submitting]).size;
  const reserve = (key: string) => {
    if (
      cancelling.has(key.split('/')[0]) ||
      submitting.has(key) ||
      [...working.keys(), ...submitting].some(
        (other) => other !== key && other.split('/')[0] === key.split('/')[0]
      ) ||
      (!working.has(key) && used() >= workerCapacity)
    )
      reject(409, 'GUI_WORKER_BUSY');
    submitting.add(key);
  };
  function observedResearchRoute(
    input: Pick<ConversationInput, 'researchDepth'>,
    run: RunView | null | undefined
  ) {
    if (!run) return null;
    if (
      input.researchDepth === 'auto' &&
      run.definition?.config?.researchControl === 'research-control@1' &&
      isDeepResearchProfile(run.definition.config.researchProfile)
    )
      return 'deep';
    if (
      input.researchDepth === 'auto' &&
      isAutoResearchProfile(run.definition?.config?.researchProfile)
    ) {
      const adopted = readResearchIntent(run.snapshot?.messages ?? []);
      return adopted !== 'direct' ? adopted : run.status === 'completed' ? 'direct' : null;
    }
    const mode = input.researchDepth,
      profile = run.definition?.config?.researchProfile;
    if (!(
      (mode === 'deep' && isDeepResearchProfile(profile)) ||
      (mode === 'standard' && profile === 'standard-research@1')
    ))
      return null;
    return run.status === 'completed' ||
      run.snapshot?.proposal ||
      run.snapshot?.messages?.some((m) => m.role === 'assistant' && m.calls?.length)
      ? mode
      : null;
  }
  function setOrigin(value: string) {
    if (origin !== undefined) throw new Error('GUI_ORIGIN_ALREADY_SET');
    origin = value;
  }
  const workKey = (conversationId: string, messageId: string) => conversationId + '/' + messageId;
  const sourceFor = (id: unknown) => demo.sources.find((s) => s.id === id);

  async function list({ titles = false } = {}) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(projectDir, 'conversations'), { withFileTypes: true });
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return [];
      throw e;
    }
    if (entries.length > 128) reject(409, 'GUI_HISTORY_LIMIT');
    const rows: HistoryRow[] = entries
      .filter((e) => e.isDirectory() && idPattern.test(e.name))
      .map((e) => ({ id: e.name }));
    if (!titles) return rows;
    // Keep concurrent reads bounded. Unreadable rows stay below dated rows.
    for (let i = 0; i < rows.length; i += 4)
      await Promise.all(
        rows.slice(i, i + 4).map(async (row) => {
          try {
            Object.assign(
              row,
              await readConversationHistoryEntry({ projectDir, conversationId: row.id })
            );
          } catch {
            row.title = null;
            row.lastActivity = null;
          }
        })
      );
    const activity = (row: HistoryRow) => row.lastActivity ?? -1n;
    return rows
      .sort((a, b) =>
        activity(a) > activity(b) ? -1 : activity(a) < activity(b) ? 1 : a.id.localeCompare(b.id)
      )
      .map(({ id, title }) => ({ id, title }));
  }
  async function captureAuthority(
    req: IncomingMessage,
    conversationId: string,
    messageId: string,
    input: CaptureInput
  ) {
    if (
      !resolveOwnerMemoryCapture ||
      !live ||
      !freeform ||
      processRole === 'scheduled-worker' ||
      input.sourceManifestSha256 !== null ||
      input.approveGeminiPublic ||
      input.geminiPublicSha256
    )
      return undefined;
    try {
      const grant = await resolveOwnerMemoryCapture({
        req,
        conversationId,
        messageId,
        ownerText: input.text,
        projectId: demo.projectId
      });
      return ownerCaptureBinding(grant) ? grant : undefined;
    } catch {
      return undefined;
    }
  }
  // Re-open only the accepted material. Never substitute a fresh selection.
  async function recoverySource(input: ConversationInput, attachment?: { id: string } | null) {
    const sourceId = input.sourceManifestSha256;
    if (materialPreflight && input.materialSelectionId) {
      try {
        return {
          id: await resolveMaterialSelectionForSubmit({
            projectDir,
            id: input.materialSelectionId,
            acceptedSource: sourceId,
            signal: hostSignal.signal
          })
        };
      } catch (e) {
        if (
          !['MATERIAL_SELECTION_NOT_FOUND', 'MATERIAL_SELECTION_UNRESOLVED'].includes(
            errorCode(e) ?? ''
          )
        )
          throw e;
        return false;
      }
    }
    if (
      freeform
        ? sourceId !== null && !attachment
        : !sourceFor(sourceId) && !(localPdf && attachment?.id === sourceId)
    )
      return false;
    return attachment;
  }
  async function detail(conversationId: string, req: IncomingMessage, paging?: Paging) {
    const messages = [];
    const isWorking = (messageId?: string) =>
      messageId !== undefined && working.has(workKey(conversationId, messageId));
    const options = { projectDir, conversationId, isWorking };
    const page =
      paging &&
      (await readConversationDisplayPage({
        ...options,
        before: paging.before,
        through: paging.through
      }));
    for await (const m of page?.turns ?? readConversationDisplayTurns(options)) {
      const { input, run, chartViews, workerWasRunning } = m;
      let output: ReturnType<typeof projectedOutput> | null = null,
        error = m.outputError;
      if (m.output) {
        try {
          output = projectedOutput(m.output, feedbackEnabled);
        } catch {
          error = 'OUTPUT_READ_FAILED';
        }
      }
      const source =
        authenticatedOwnerResearch &&
        !error &&
        run &&
        m.output &&
        m.configSha256 === demo.configSha256
          ? eligibleAnswer({ input, run, output: m.output })
          : undefined;
      const status = run?.status ?? 'admission-pending';
      const effectiveResearchIntent = observedResearchRoute(input, run);
      const deepProgress = readDeepResearchProgress(
        run?.definition?.config?.researchProfile,
        run?.snapshot,
        { deliveryReadback: status === 'completed' && readableDelivery(output) }
      );
      const effort = await readGuiReasoningEffort(projectDir, run, input.reasoningEffort);
      let memoryCapture;
      if (m.input.ownerMemoryCaptureBinding && run?.status === 'completed') {
        try {
          const grant = await captureAuthority(req, conversationId, m.messageId, m.input);
          if (grant)
            memoryCapture = await readConversationMemoryCard(
              grant,
              m.input.ownerMemoryCaptureBinding,
              run.snapshot
            );
        } catch {}
      }
      const attachment =
        acceptsPdf && input.sourceManifestSha256 && !sourceFor(input.sourceManifestSha256)
          ? await pdfAttachment(conversationId, input.sourceManifestSha256)
          : undefined;
      const busy = isWorking(m.messageId) || (status === 'active' && workerWasRunning);
      // Project only the action, not checkpoints, receipts, lease details or credentials.
      const question =
        authenticatedOwnerResearch && input.enableOwnerClarification && run
          ? await ownerClarification(
              { projectDir, projectId: demo.projectId, conversationId, messageId: m.messageId },
              run
            )
          : undefined;
      let canAnswer = false;
      let recoveryAction;
      if (
        !publicSofr &&
        run?.status === 'active' &&
        !busy &&
        m.configSha256 === demo.configSha256 &&
        !input.dailyResearch
      ) {
        const decision = await readConversationRecovery(projectDir, run);
        if (
          (decision.canResume || (decision.action === 'await-response' && question)) &&
          (await recoverySource(input, attachment)) !== false &&
          (!input.ownerMemoryCaptureBinding ||
            ownerCaptureBinding(await captureAuthority(req, conversationId, m.messageId, input)) ===
              input.ownerMemoryCaptureBinding)
        ) {
          if (decision.canResume) recoveryAction = decision.action;
          else if (question?.view.state === 'received') recoveryAction = 'resume';
          else canAnswer = question?.view.state === 'waiting';
        }
      }
      messages.push({
        ...(memoryCapture ? { memoryCapture } : {}),
        id: m.messageId,
        runId: m.runId,
        ...(source
          ? {
              answerReference: {
                conversationId,
                messageId: m.messageId,
                runId: m.runId,
                revision: source.revision,
                bodySha256: source.bodySha256
              }
            }
          : {}),
        ...(input.answerReference ? { referencedAnswer: input.answerReference } : {}),
        status,
        phase: run?.snapshot?.phase ?? null,
        // Durable output may already be readable while the worker still owns
        // this conversation's submission slot. Keep the composer waiting for that slot.
        code: run?.snapshot?.code ?? null,
        working: busy,
        ...(recoveryAction ? { recoveryAction } : {}),
        ...(question ? { clarification: { ...question.view, canAnswer } } : {}),
        question: input.text,
        ...(input.dailyResearch && dailyBriefLabel(input.text)
          ? { brief: { window: m.briefWindow } }
          : {}),
        sourceId: input.sourceManifestSha256,
        ...(input.materialSelectionId ? { frozenMaterials: true } : {}),
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(chartViews.length ? { chartViews } : {}),
        ...(typeof input.researchDepth === 'string' ? { researchDepth: input.researchDepth } : {}),
        ...(effectiveResearchIntent ? { effectiveResearchIntent } : {}),
        ...(deepProgress ? { deepProgress } : {}),
        ...((effectiveResearchIntent === 'research' || effectiveResearchIntent === 'deep') && output
          ? { evidenceAssessment: 'unreviewed' }
          : {}),
        ...(attachment === undefined ? {} : { attachment }),
        output,
        error
      });
    }
    return {
      id: conversationId,
      title: titleForConversationInput(page ? page.firstQuestion : messages[0]?.question),
      messages,
      ...(page ? { older: page.older } : {})
    };
  }
  let uploading = false;
  const pdfDirectory = (conversationId: string) =>
    join(projectDir!, 'conversations', conversationId, 'pdf-uploads');
  async function pdfAttachment(conversationId: string, id: unknown) {
    if (typeof id !== 'string' || !pdfId.test(id)) return null;
    try {
      const metadata: unknown = await readProjectJson(
        join(pdfDirectory(conversationId), id + '.json'),
        4096
      );
      if (
        !metadata ||
        typeof metadata !== 'object' ||
        !('id' in metadata) ||
        !('name' in metadata) ||
        !('pages' in metadata)
      )
        return null;
      const { id: storedId, name, pages } = metadata;
      if (
        storedId !== id ||
        typeof name !== 'string' ||
        typeof pages !== 'number' ||
        !Number.isSafeInteger(pages) ||
        pages < 1 ||
        pages > 16
      )
        reject(500, 'GUI_PDF_METADATA_INVALID');
      return { id, name, pages };
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return null;
      throw e;
    }
  }
  function begin(
    conversationId: string,
    messageId: string,
    sourceId: string | null,
    ownerMemoryCapture?: ConversationBinding,
    attachment?: { id: string } | null,
    attachedContext?: OwnerRecentContextGrant,
    memoryRecall?: Awaited<ReturnType<typeof bindOwnerMemoryRecall>>,
    confirmDailyOpenAI?: (binding: DailyOpenAIBinding, ordinal: number) => Promise<void>,
    observeDailyTransport?: (fact: unknown) => void
  ) {
    const key = workKey(conversationId, messageId);
    if (working.has(key)) return;
    if (
      hostSignal.signal.aborted ||
      cancelling.has(conversationId) ||
      working.size >= workerCapacity ||
      [...working.keys()].some((other) => other.split('/')[0] === conversationId)
    )
      reject(409, 'GUI_WORKER_BUSY');
    const source = sourceFor(sourceId);
    if (!publicSofr && !freeform && !source && !(localPdf && attachment?.id === sourceId))
      reject(409, 'GUI_SOURCE_UNKNOWN');
    const trace = telemetry?.start();
    const perform = () =>
      workConversationMessage({
        projectDir,
        conversationId,
        messageId,
        ownerMemoryCapture,
        ...(live
          ? {
              apiKey: live.apiKey,
              publicSofrHost,
              openAIKey: live.openAIKey,
              geminiFreeKey: live.geminiFreeKey,
              goHealth,
              fetchImpl,
              ownerWebTransport,
              ownerWindSettings,
              ownerSearchSettings,
              ownerWindFetch,
              ownerAdmission,
              ownerRecentContext: attachedContext,
              ownerMemoryRecall: memoryRecall,
              confirmDailyOpenAI,
              observeGuiRun: observeDailyTransport
                ? (fact: unknown) => {
                    observeDailyTransport(fact);
                    trace?.observe(fact as Parameters<NonNullable<typeof trace>['observe']>[0]);
                  }
                : trace?.observe
            }
          : {
              gateway: demoGateway(source),
              ...(asyncOfflineCancel ? { checkpointAccess: 'postgres-async@1' } : {})
            }),
        hostSignal: hostSignal.signal
      });
    const start = Promise.resolve().then(perform);
    // Trusted in-process fixture hook; normal workers take the original path.
    const p = (
      afterConversationWork
        ? start.then(() => afterConversationWork({ conversationId, messageId }))
        : start
    ).catch(() => {
      /* Lifecycle and original execution evidence remain in Project. */
    });
    if (trace)
      void p
        .then(async () => {
          const turn = await inspectConversationMessage({ projectDir, conversationId, messageId });
          if (!turn?.runId) return;
          const { run, definition } = await inspectResearchTask({ projectDir, runId: turn.runId });
          if (!run || !['completed', 'failed', 'cancelled'].includes(run.status)) return;
          // Use the same narrow persisted-body boundary as the GUI, never the bulk
          // History read, and never treat provider completion as delivery.
          let delivery = 'unavailable';
          try {
            const exact = await readConversationBody({ projectDir, conversationId, messageId });
            if (exact.body?.text) delivery = 'publication';
            else {
              const { output } = await readConversationMessage({
                projectDir,
                conversationId,
                messageId
              });
              delivery =
                output && 'kind' in output && output.kind === 'report' ? 'report' : 'not-created';
            }
          } catch (error) {
            if (errorCode(error) === 'PROJECT_REPORT_NOT_READY') delivery = 'not-created';
          }
          trace.finish(projectDir, {
            runId: run.runId,
            status: run.status,
            code: run.snapshot.code,
            delivery,
            admittedAt: run.definition?.deadlineAt - run.definition?.limits?.timeoutMs,
            modelUsed: run.rootUsage.model,
            toolUsed: run.rootUsage.tool,
            modelLimit: definition.config.limits.model,
            toolLimit: definition.config.limits.tool
          });
        })
        .catch(() => {});
    working.set(key, p);
    p.finally(() => {
      if (working.get(key) === p) working.delete(key);
    });
    return p;
  }
  async function sweepDailyEmail() {
    if (!daily || (!digestProfile && !deliveryHook) || hostSignal.signal.aborted) return;
    for (const previous of await daily.pendingEmail()) {
      // Rechecks and durable provider-attempt identity belong to the email
      // outbox. Running this projection again cannot restart research.
      if (hostSignal.signal.aborted) return;
      const diagnostic = dailyBriefDiagnostics(
        previous,
        previous.briefLabel,
        processRole === 'scheduled-worker' ? 'scheduled-worker' : 'combined'
      );
      const settle = async (state: string, attempts?: number) => {
        await daily.emailSettlement(previous, state);
        diagnostic?.primaryDelivery(state, attempts);
      };
      try {
        const delivery = await inspectScheduledEmailDelivery({
          directory: join(projectDir, 'scheduled-email'),
          occurrenceId: previous.watchId + ':' + previous.date
        });
        if (['accepted', 'unknown', 'not-dispatched'].includes(delivery.status)) {
          await settle(delivery.status, delivery.attempts);
          continue;
        }
        // A migrated pending attempt with no verifiable receipt is ambiguous.
        // Never interpret a missing filesystem outbox as permission to resend.
        if ('holdDelivery' in previous && previous.holdDelivery) {
          await settle('unknown');
          continue;
        }
        if (digestProfile) {
          await settle('not-dispatched');
          continue;
        }
        if (
          !(await daily.emailConfirmed(previous.watchId, previous.date, emailVersion, {
            fullWatchEmail: !!fullWatch
          }))
        ) {
          await settle('not-dispatched');
          continue;
        }
        if (!(await holdsDailyFence()) || hostSignal.signal.aborted) return;
        if (!deliveryHook) continue;
        // The scheduler owns this occurrence and validates its persisted binding.
        const result = await deliveryHook({
          projectDir,
          ...previous,
          watchId: previous.watchId,
          date: previous.date,
          signal: hostSignal.signal
        });
        if (result?.status === 'not-started') continue;
        await settle(
          result?.status === 'not-configured' ? 'not-dispatched' : (result?.status ?? 'unknown'),
          result?.attempts
        );
      } catch (error) {
        if (errorCode(error) === 'EMAIL_REPORT_NOT_VERIFIED') await settle('unavailable');
        if (errorCode(error) === 'EMAIL_OCCURRENCE_BINDING_CHANGED') await settle('unknown');
        // Other storage failures retain the same pending outbox identity.
      }
    }
  }
  // The primary settlement never awaits a copy. Only the dedicated Worker
  // observes today's explicitly selected slots; no historical scan or catch-up.
  let copyFlight: Promise<void> | undefined;
  async function sweepDailyBriefCopies() {
    if (
      processRole !== 'scheduled-worker' ||
      !dailyAutorun ||
      !daily ||
      !emailVersion ||
      !dailyBriefCopy ||
      !deliveryHook ||
      digestProfile ||
      hostSignal.signal.aborted
    )
      return;
    if (copyFlight) return copyFlight;
    const now = dailyClock ?? Date.now;
    const work = (async () => {
      const { date } = dailySlot(now(), '00:00');
      for (const watchId of dailyBriefCopy.watchIds) {
        if (hostSignal.signal.aborted || !(await holdsDailyFence())) return;
        try {
          const slot = await daily.eligibleBriefCopy(watchId, date, emailVersion);
          if (!slot?.briefLabel || !slot.runId || Date.parse(slot.scheduledAt) > now()) continue;
          await deliverDailyBriefCopy(
            { projectDir, ...slot, signal: hostSignal.signal },
            dailyBriefCopy,
            async () => {
              const current = await daily.eligibleBriefCopy(watchId, date, emailVersion);
              return (
                isDeepStrictEqual(current, slot) &&
                (await holdsDailyFence()) &&
                dailySlot(now(), '00:00').date === date &&
                Date.parse(slot.scheduledAt) <= now()
              );
            }
          );
        } catch {
          // A failed copy must not settle the original or prevent another slot.
          process.emitWarning('Daily brief copy held.', { code: 'DAILY_BRIEF_COPY_HELD' });
        }
      }
    })();
    copyFlight = work;
    try {
      await work;
    } finally {
      copyFlight = undefined;
    }
  }
  async function sweepDigest() {
    if (!daily || !consumesDaily || !digestProfile || digestFlight || hostSignal.signal.aborted)
      return;
    const work = (async () => {
      if (!(await holdsDailyFence())) return;
      for (const previous of await daily.digest.pending()) {
        // A killed sender might have durable acceptance in the outbox.
        // Settle the owner view if known, never replay a claimed day.
        try {
          const recovered = await digestProfile.inspect?.({
            projectDir,
            ownerId: demo.projectId,
            date: previous.date
          });
          if (['accepted', 'unknown', 'not-dispatched', 'unavailable'].includes(recovered?.status))
            await daily.digest.settle(previous.date, recovered.status);
        } catch {
          /* Hold ambiguous original identity. */
        }
      }
      await sweepDailyEmail(); // Observe old per-watch receipts; never send them in digest mode.
      if (!(await holdsDailyFence()) || hostSignal.signal.aborted) return;
      const slot = await daily.digest.claim(digestVersion, dailyConfigVersion, dailyAutorun);
      if (!slot) return;
      try {
        const result = await digestProfile.deliver({
          projectDir,
          ownerId: demo.projectId,
          ...slot,
          signal: hostSignal.signal,
          // A synchronous hook cannot confirm native ledger consent.
          // Adapters must await confirmCurrent before a send.
          confirmed: () => false,
          confirmCurrent: async () =>
            (await daily.digest.confirmed(slot.date, digestVersion)) &&
            (await holdsDailyFence()) &&
            !hostSignal.signal.aborted
        });
        await daily.digest.settle(
          slot.date,
          ['accepted', 'not-dispatched', 'unknown', 'unavailable', 'empty'].includes(result?.status)
            ? result.status
            : result?.status === 'not-configured'
              ? 'not-dispatched'
              : 'unknown'
        );
      } catch (error) {
        if (errorCode(error) === 'DIGEST_ROWS_INVALID')
          await daily.digest.settle(slot.date, 'unavailable');
        // In absence of positive settlement, no new dispatch.
      }
    })();
    digestFlight = work;
    try {
      await work;
    } finally {
      if (digestFlight === work) digestFlight = null;
    }
  }
  async function sweepDaily() {
    if (!daily || !consumesDaily || !dailyAutorun || dailyFlight || hostSignal.signal.aborted)
      return;
    const work = (async () => {
      if (!(await holdsDailyFence())) return;
      for (const previous of isolatedDailyOpenAITrial ? [] : await daily.pending()) {
        let runId = previous.runId;
        try {
          if (!runId) {
            // Crash after original Conversation admission but before our index
            // recorded its ID: recover observation only, never restart work.
            const turn = await inspectConversationMessage({
              projectDir,
              conversationId: previous.conversationId,
              messageId: previous.messageId
            });
            if (['completed', 'failed', 'cancelled'].includes(turn.status))
              await daily.settlement(previous, turn.status, turn.runId);
            else await daily.settlement(previous, 'submitted', turn.runId);
            continue;
          }
          const { run } = await inspectResearchTask({ projectDir, runId });
          if (run && ['completed', 'failed', 'cancelled'].includes(run.status))
            await daily.settlement(previous, run.status, run.runId);
        } catch {
          /* Missing or unreadable original evidence remains held/unknown. */
        }
      }
      await sweepDailyEmail();
      if (
        used() ||
        hostSignal.signal.aborted ||
        !isDeepStrictEqual((await inspectResearchProject({ projectDir })).config, expectedConfig) ||
        used() ||
        hostSignal.signal.aborted
      )
        return;
      if (!(await holdsDailyFence()) || used() || hostSignal.signal.aborted) return;
      const trial = isolatedDailyOpenAITrial ? await readDailyOpenAIApproval(projectDir) : null;
      if (isolatedDailyOpenAITrial && (!trial || !dailyConfigVersion)) return;
      const trialNow = Date.now;
      // A PostgreSQL claim yields. Hold the same capacity as the former
      // synchronous claim until its stable conversation identity is known.
      const claimKey = '/daily-claim';
      submitting.add(claimKey);
      let occurrence;
      try {
        occurrence = await daily.claim(dailyConfigVersion, {
          perWatchEmail: !digestProfile && !isolatedDailyOpenAITrial,
          fullWatchEmail: !!fullWatch,
          emailVersion,
          ...(trial
            ? {
                allowTrial: (candidate) =>
                  Boolean(dailyBriefLabel(candidate.question)) &&
                  permitsDailyOpenAIOccurrence(
                    trial,
                    {
                      ...candidate,
                      projectId: demo.projectId,
                      configSha256: dailyConfigVersion!
                    },
                    trialNow()
                  )
              }
            : {})
        });
      } finally {
        submitting.delete(claimKey);
      }
      if (!occurrence) return;
      const { conversationId, messageId, question } = occurrence;
      const slot = dailyBriefLabel(question);
      const configuredModel = trial?.model ?? expectedConfig.gateway.model;
      const containsKey = [live?.apiKey, live?.openAIKey, live?.geminiFreeKey].some(
        (key) => key && configuredModel.includes(key)
      );
      const diagnostic = dailyBriefDiagnostics(
        occurrence,
        slot,
        processRole === 'scheduled-worker' ? 'scheduled-worker' : 'combined',
        containsKey ? undefined : configuredModel
      );
      diagnostic?.claimed();
      const settleUnknown = async (runId?: string) => {
        await daily.settlement(occurrence, 'unknown', runId);
        diagnostic?.generation('unknown', 'unknown');
      };
      const dailyKey = workKey(conversationId, messageId);
      reserve(dailyKey);
      let runId: string | undefined, runWork;
      try {
        await createConversation({ projectDir, conversationId });
        let baseline = null;
        // Morning and evening briefs use fresh evidence only.
        for (const candidate of dailyBriefLabel(question)
          ? []
          : await daily.baselineCandidates(occurrence)) {
          try {
            const previous = await readDailyConversationBaseline({
              projectDir,
              conversationId: candidate.conversationId,
              messageId: candidate.messageId,
              watchId: occurrence.watchId,
              date: candidate.date,
              revision: occurrence.revision,
              text: question,
              configSha256: dailyConfigVersion
            });
            if (previous.runId !== candidate.runId) continue;
            const { text: _historicalText, ...ref } = previous;
            baseline = ref;
            break;
          } catch {
            // Missing or unreadable historical evidence is not authority.
            // Skip it; still answer today's question using current evidence.
          }
        }
        await daily.freezeBaseline(occurrence, baseline);
        if (!(await holdsDailyFence()) || hostSignal.signal.aborted) {
          await settleUnknown();
          return;
        }
        let followUps: DueFollowUp[] | undefined;
        if (slot && dailyFollowUpRead && !trial && dailyDatabase) {
          try {
            const { readDueFollowUps } = await import('../research-project/follow-ups.mts');
            followUps = await readDueFollowUps(
              { projectDir, projectId: demo.projectId },
              occurrence.scheduledAt,
              true
            );
          } catch {
            // Missing optional schema/authority never blocks or retries the watch.
            // No fallback to report text, conversation history, or local storage.
          }
          if (!(await holdsDailyFence()) || hostSignal.signal.aborted) {
            await settleUnknown();
            return;
          }
        }
        const turn = await submitWebTurn({
          projectDir,
          conversationId,
          messageId,
          text: question,
          sourceManifestSha256: null,
          dailyResearch: {
            watchId: occurrence.watchId,
            date: occurrence.date,
            revision: occurrence.revision,
            baseline,
            ...(followUps?.length ? { followUps } : {})
          },
          dailyBriefHarness: slot ? dailyBriefHarness : undefined,
          dailyBrief:
            dailyBriefSkill && (!labeledDailyBriefOnly || slot)
              ? {
                  skill: dailyBriefSkill,
                  asOf: new Date((dailyClock ?? Date.now)()).toISOString(),
                  ...(slot && !trial && officialPublishers ? { officialPublishers } : {}),
                  windowHours:
                    slot === '早报' ? morningHours : slot === '晚报' ? eveningHours : undefined
                }
              : undefined,
          authorization: {
            providerApproved: true,
            dataApproved: true,
            costApproved: true,
            ...(trial ? { openAIApproved: true, dailyOpenAIPrimary: trial } : {})
          }
        });
        runId = turn.runId;
        await daily.settlement(occurrence, 'submitted', runId);
        if (turn.status === 'active' && !hostSignal.signal.aborted)
          runWork = begin(
            conversationId,
            messageId,
            null,
            undefined,
            undefined,
            undefined,
            undefined,
            trial
              ? async (frozen, ordinal) => {
                  if (
                    hostSignal.signal.aborted ||
                    frozen.approvalSha256 !== trial.approvalSha256 ||
                    !('currentTrial' in daily) ||
                    !dailyConfigVersion ||
                    !runId ||
                    !(await daily.currentTrial(
                      {
                        watchId: occurrence.watchId,
                        date: occurrence.date,
                        revision: occurrence.revision,
                        question,
                        scheduledAtMs: trial.scheduledAtMs
                      },
                      dailyConfigVersion,
                      runId
                    )) ||
                    !(await holdsDailyFence()) ||
                    hostSignal.signal.aborted
                  )
                    reject(409, 'DAILY_OPENAI_TRIAL_SCOPE_CHANGED');
                  await requireCurrentDailyOpenAIApproval(projectDir, frozen, trialNow, ordinal);
                }
              : undefined,
            diagnostic?.observeTransport
          );
      } catch {
        await settleUnknown(runId);
        return;
      } finally {
        submitting.delete(dailyKey);
      }
      await runWork;
      const { run } = await inspectResearchTask({ projectDir, runId });
      if (!run || !['completed', 'failed', 'cancelled'].includes(run.status)) {
        await settleUnknown(runId);
        return;
      }
      await daily.settlement(occurrence, run.status, runId);
      if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
        diagnostic?.generation(
          run.status,
          run.snapshot.host?.receipt ||
            run.snapshot.publication ||
            run.snapshot.outcome?.publication
            ? 'receipt-present'
            : 'no-canonical-report'
        );
        if (run.status !== 'completed') diagnostic?.notAttempted('generation-not-completed');
        else if (!occurrence.emailPending) diagnostic?.notAttempted('primary-email-off');
        else if (!deliveryHook && !digestProfile)
          diagnostic?.notAttempted('primary-email-unconfigured');
      }
      await sweepDailyEmail();
    })();
    dailyFlight = work;
    try {
      await work;
    } finally {
      if (dailyFlight === work) dailyFlight = null;
    }
  }
  async function memoryAvailable(req: IncomingMessage) {
    if (!live || !ownerMemoryManagement || processRole === 'scheduled-worker') return false;
    try {
      return (await ownerMemoryManagement.available(req)) === true;
    } catch {
      return false;
    }
  }
  async function scheduleManagementAvailable(req: IncomingMessage) {
    if (!live || !scheduleManagement || processRole === 'scheduled-worker') return false;
    try {
      return (await scheduleManagement.available(req)) === true;
    } catch {
      return false;
    }
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const headers = {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin'
    };
    const send = (
      status: number,
      content: unknown,
      type?: string,
      extraHeaders: OutgoingHttpHeaders = {}
    ) => {
      const bytes = Buffer.isBuffer(content) ? content : Buffer.from(JSON.stringify(content));
      res.writeHead(status, {
        ...headers,
        'content-type': type ?? 'application/json; charset=utf-8',
        'content-length': bytes.length,
        ...extraHeaders
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    };
    try {
      if (
        !origin ||
        req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        reject(403, 'GUI_ORIGIN_REQUIRED');
      let target = req.url!;
      const timelineNavigation = /\?timelineOriginal=([a-f0-9]{64})$/u.exec(target);
      if (timelineNavigation) {
        const original = target.slice(0, timelineNavigation.index);
        if (original === '/' || reportPath.test(original)) {
          if (req.method !== 'GET' && req.method !== 'HEAD') reject(405, 'METHOD_NOT_ALLOWED');
          if (timelineNavigation[1] !== timelineScope) {
            if (original !== '/') reject(412, 'OWNER_TIMELINE_WORKSPACE_CHANGED');
            return send(
              412,
              Buffer.from(
                '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
                  '<title>未打开原会话</title><h1>工作台已切换，未打开原会话。</h1>' +
                  '<a href="/timeline">返回对话时间线</a></html>'
              ),
              'text/html; charset=utf-8',
              timelineHeaders
            );
          }
          target = original;
        }
      }
      const pathname = target.split('?', 1)[0];
      const requestedTimelineScope = req.headers[ownerTimelineScopeHeader];
      // A scoped page keeps this optional precondition on its existing routes.
      // Only the authenticated mount's own Project can satisfy it.
      if (requestedTimelineScope !== undefined && requestedTimelineScope !== timelineScope)
        return send(412, { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' }, undefined, timelineHeaders);
      if (pathname === '/api/owner-timeline') {
        if (!timelineScope) reject(404, 'NOT_FOUND');
        if (req.method !== 'GET' && req.method !== 'HEAD') reject(405, 'METHOD_NOT_ALLOWED');
        const result = await readOwnerTimeline(target, {
          projectDir,
          projectId: demo.projectId,
          isWorking: (conversationId, messageId) => working.has(workKey(conversationId, messageId))
        });
        return send(result.status, result.body, undefined, {
          ...timelineHeaders,
          [ownerTimelineScopeHeader]: timelineScope
        });
      }
      if (pathname === '/api/saved-research' || pathname.startsWith('/api/saved-research/')) {
        if (!savedResearch) reject(404, 'NOT_FOUND');
        if (req.method !== 'GET' && req.method !== 'HEAD') reject(405, 'METHOD_NOT_ALLOWED');
        const result = await readOwnerSavedResearch(target, {
          projectDir,
          projectId: demo.projectId
        });
        if (!result) reject(404, 'NOT_FOUND');
        return send(result.status, result.body);
      }
      if (
        pathname === '/api/home-recommendations' ||
        pathname === '/api/home-recommendations/consume'
      ) {
        if (!home) reject(404, 'NOT_FOUND');
        if (req.method !== 'GET' && req.method !== 'POST') reject(405, 'METHOD_NOT_ALLOWED');
        const result = await home.handle(
          req,
          origin,
          req.method === 'POST' ? await readBody(req, 512) : undefined
        );
        if (!result) reject(404, 'NOT_FOUND');
        return send(
          result.status,
          Buffer.from(await result.arrayBuffer()),
          'application/json; charset=utf-8',
          { 'cache-control': 'private, no-store', vary: 'Cookie' }
        );
      }
      if (pathname === '/api/schedule-management') {
        if (!scheduleManagement || !(await scheduleManagementAvailable(req)))
          reject(404, 'NOT_FOUND');
        if (req.method !== 'GET') reject(405, 'METHOD_NOT_ALLOWED');
        const requestHeaders = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          for (const part of Array.isArray(value) ? value : [value]) {
            if (part !== undefined) requestHeaders.append(name, part);
          }
        }
        const result = await scheduleManagement.handle(
          new Request(new URL(target, origin), { headers: requestHeaders })
        );
        if (!result) reject(404, 'NOT_FOUND');
        return send(
          result.status,
          Buffer.from(await result.arrayBuffer()),
          result.headers.get('content-type') ?? 'application/json; charset=utf-8',
          { 'cache-control': 'private, no-store', vary: 'Cookie' }
        );
      }
      const memoryPath =
        pathname === '/api/owner/memories' || pathname.startsWith('/api/owner/memories/');
      if (memoryPath) {
        if (!ownerMemoryManagement || !(await memoryAvailable(req))) reject(404, 'NOT_FOUND');
        if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method ?? ''))
          reject(405, 'METHOD_NOT_ALLOWED');
        if (req.method !== 'GET' && req.headers.origin !== origin)
          reject(403, 'GUI_ORIGIN_REQUIRED');
        const requestHeaders = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          for (const part of Array.isArray(value) ? value : [value]) {
            if (part !== undefined) requestHeaders.append(name, part);
          }
        }
        const body =
          req.method === 'GET'
            ? undefined
            : new Uint8Array(await readBody(req, OWNER_MEMORY_JSON_LIMIT));
        const result = await ownerMemoryManagement.handle(
          new Request(new URL(target, origin), {
            method: req.method,
            headers: requestHeaders,
            body
          })
        );
        if (!result) reject(404, 'NOT_FOUND');
        const privacy = { 'cache-control': 'private, no-store', vary: 'Cookie' };
        if (result.status === 204) {
          res.writeHead(204, { ...headers, ...privacy });
          return res.end();
        }
        return send(
          result.status,
          Buffer.from(await result.arrayBuffer()),
          result.headers.get('content-type') ?? 'application/json; charset=utf-8',
          privacy
        );
      }
      if (!['GET', 'HEAD', 'POST'].includes(req.method ?? '')) reject(405, 'METHOD_NOT_ALLOWED');
      if (
        req.method === 'POST' &&
        (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site')
      )
        reject(403, 'GUI_ORIGIN_REQUIRED');
      if (pathname === '/api/owner/household') {
        if (!householdEnabled || !postgresUrl || !timelineScope) reject(404, 'NOT_FOUND');
        if (req.method !== 'POST' || target !== pathname) reject(405, 'METHOD_NOT_ALLOWED');
        if (requestedTimelineScope !== timelineScope)
          reject(412, 'OWNER_TIMELINE_WORKSPACE_CHANGED');
        const input = await inputFor(req);
        try {
          const view = await household(
            { projectDir, projectId: demo.projectId, connectionString: postgresUrl },
            input
          );
          return send(200, view, undefined, timelineHeaders);
        } catch {
          return send(403, { error: 'HOUSEHOLD_REQUEST_UNAVAILABLE' }, undefined, timelineHeaders);
        }
      }
      if (pathname === '/api/owner/portfolio/query' || pathname === '/api/owner/portfolio/panel') {
        if (!authenticatedMount || !timelineScope) reject(404, 'NOT_FOUND');
        if (req.method !== 'POST' || target !== pathname) reject(405, 'METHOD_NOT_ALLOWED');
        if (requestedTimelineScope !== timelineScope)
          reject(412, 'OWNER_TIMELINE_WORKSPACE_CHANGED');
        const body = await inputFor(req);
        if (pathname === '/api/owner/portfolio/panel') {
          try {
            return send(
              200,
              await workspacePanel(projectDir, demo.projectId, body),
              undefined,
              timelineHeaders
            );
          } catch {
            return send(400, { error: 'INVALID_PORTFOLIO_REQUEST' }, undefined, timelineHeaders);
          }
        }
        if (!body || Object.keys(body).join() !== 'question' || typeof body.question !== 'string')
          reject(400, 'INVALID_PORTFOLIO_QUERY');
        const result = await workspaceQuery(projectDir, demo.projectId, body.question);
        return send(200, result, undefined, timelineHeaders);
      }
      const feedbackMatch = feedbackPath.exec(target);
      if (feedbackMatch) {
        if (!feedbackEnabled || !timelineScope) reject(404, 'NOT_FOUND');
        if (requestedTimelineScope !== timelineScope)
          return send(
            412,
            { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' },
            undefined,
            timelineHeaders
          );
        if (req.headers['sec-fetch-site'] === 'cross-site') reject(403, 'GUI_ORIGIN_REQUIRED');
        const input = req.method === 'POST' ? await inputFor(req) : undefined;
        const [, conversationId, messageId] = feedbackMatch;
        try {
          const view = await ownerAnswerFeedback(
            { projectDir, projectId: demo.projectId, conversationId, messageId },
            input
          );
          return send(200, view, undefined, timelineHeaders);
        } catch (error) {
          const code = errorCode(error);
          if (
            [
              'ENOENT',
              'UNKNOWN_RUN',
              'CONVERSATION_PROJECT_MISMATCH',
              'ANSWER_FEEDBACK_NOT_FOUND'
            ].includes(code)
          )
            return send(404, { error: 'NOT_FOUND' }, undefined, timelineHeaders);
          if (code === 'ANSWER_FEEDBACK_INPUT')
            return send(400, { error: code }, undefined, timelineHeaders);
          if (code === 'ANSWER_FEEDBACK_STALE' || code === 'ANSWER_FEEDBACK_NOT_PUBLISHED')
            return send(409, { error: code }, undefined, timelineHeaders);
          return send(503, { error: 'ANSWER_FEEDBACK_UNAVAILABLE' }, undefined, timelineHeaders);
        }
      }
      if (
        pathname === '/api/research-materials' ||
        pathname.startsWith('/api/research-materials/')
      ) {
        if (!materialPreflight) reject(404, 'NOT_FOUND');
        if (req.headers['sec-fetch-site'] === 'cross-site') reject(403, 'GUI_ORIGIN_REQUIRED');
        const scope = { projectDir, signal: hostSignal.signal };
        if (req.method === 'GET') {
          if (target === '/api/research-materials')
            return send(200, await listMaterialChoices(scope));
          const match = /^\/api\/research-materials\/selections\/([a-f0-9]{64})$/.exec(target);
          if (match) return send(200, await readMaterialSelection({ ...scope, id: match[1] }));
        }
        if (
          req.method === 'POST' &&
          (target === '/api/research-materials/preview' ||
            target === '/api/research-materials/freeze')
        ) {
          const frozen = target.endsWith('/freeze');
          const input = await inputFor(req);
          if (!exact(input, frozen ? ['projectId', 'items', 'previewId'] : ['projectId', 'items']))
            reject(400, 'MATERIAL_SELECTION_INPUT');
          if (input.projectId !== demo.projectId) reject(404, 'MATERIAL_SELECTION_NOT_FOUND');
          return frozen
            ? send(
                201,
                await freezeMaterialSelection({
                  ...scope,
                  items: input.items,
                  previewId: input.previewId
                })
              )
            : send(200, await previewMaterialSelection({ ...scope, items: input.items }));
        }
        reject(404, 'NOT_FOUND');
      }
      if (req.method !== 'POST') {
        const asset = assetsByPath.get(target);
        if (asset) return send(200, asset.bytes, asset.type + '; charset=utf-8');
        if (req.url === '/api/workspace')
          return send(200, {
            schemaVersion: 'local-gui@1',
            mode,
            reasoningEffort,
            turnPagination: true,
            ...(live?.geminiFreeKey ? { geminiFreePublicFallback: true } : {}),
            ...(freeform
              ? {
                  toolCatalog: ownerToolCatalog({
                    connectivity,
                    chartAvailable,
                    chartAuto: chartAuto || agentChart,
                    dailyBrief: Boolean(dailyBriefSkill)
                  })
                }
              : {}),
            ...(live
              ? {
                  liveNotice: {
                    ...(ownerAdmission ? { maxConcurrentRuns: workerCapacity } : {}),
                    maxModelCallsPerRun: expectedConfig.limits.model,
                    ...(publicSofr ? { publicSofrDate: expectedConfig.publicSofrDate } : {}),
                    ...(freeform
                      ? {
                          freeform: true,
                          connectivity: {
                            web: connectivity.web === true,
                            ...(connectivity.linkedPdf === true ? { linkedPdf: true } : {}),
                            search: !!connectivity.search,
                            ...(connectivity.search ? { searchProvider: connectivity.search } : {}),
                            ...(connectivity.searchAlternates
                              ? { searchAlternates: connectivity.searchAlternates }
                              : {}),
                            wind: connectivity.wind === true
                          }
                        }
                      : {})
                  }
                }
              : {}),
            capabilities: [
              'conversations',
              'progress',
              'run-progress@1',
              'reports',
              'sources',
              'read-web-sources',
              ...(savedResearch ? ['owner-saved-research'] : []),
              ...(authenticatedMount ? ['owner-timeline'] : []),
              ...(householdEnabled ? ['owner-household'] : []),
              ...((await home?.available(req, origin))
                ? ['home-recommendations', 'home-recommendations-schedule']
                : []),
              ...((await memoryAvailable(req)) ? ['owner-memory'] : []),
              ...((await scheduleManagementAvailable(req)) ? ['schedule-management'] : []),
              ...(acceptsPdf ? ['pdf-attachment'] : []),
              ...(materialPreflight ? ['research-material-preflight'] : []),
              ...(daily ? ['daily-watch'] : []),
              ...(freeform ? ['deep-research', 'research-intent'] : []),
              ...(chartAvailable ? ['financial-chart-skill'] : []),
              ...(chartAuto || agentChart ? ['financial-chart-auto'] : [])
            ],
            projectId: demo.projectId,
            ...(timelineScope ? { usageScope: timelineScope } : {}),
            conversations: await list({ titles: true }),
            sources: publicSources
          });
        if (req.url === '/api/daily-watch' && daily)
          return send(200, {
            timeZone: DAILY_TIME_ZONE,
            autorun: dailyAutorun,
            emailAvailable: !digestProfile && !!deliveryHook,
            ...(!digestProfile && emailConsentToken ? { emailConsentToken } : {}),
            ...(!digestProfile && emailPreview ? { emailPreview } : {}),
            ...(fullWatch ? { emailContentMode: 'full-report' } : {}),
            digest: {
              available: !!digestProfile,
              ...(await daily.digest.describe(digestVersion)),
              ...(digestProfile
                ? {
                    consentToken: digestConsentToken,
                    recipientPreview: digestProfile.recipientPreview,
                    contentMode: digestProfile.contentMode ?? 'links-only'
                  }
                : {})
            },
            items: await daily.list({
              emailVersion,
              configVersion: dailyConfigVersion,
              digestVersion
            })
          });
        const eventsMatch = eventsPath.exec(target);
        if (eventsMatch) {
          const [, conversationId, messageId, after] = eventsMatch;
          const result = await readConversationProgress(
            { projectDir, conversationId, messageId },
            after
          );
          if (!result) reject(404, 'NOT_FOUND');
          return send(200, result);
        }
        const progressMatch = progressPath.exec(target);
        if (progressMatch) {
          const [, conversationId, messageId] = progressMatch;
          const turn = await readConversationTurn({ projectDir, conversationId, messageId });
          if (!turn) reject(404, 'NOT_FOUND');
          const { input } = turn,
            run = turn.task?.run ?? null;
          const timeline = await readGuiResearchProgress(projectDir, run);
          const researchIntent = observedResearchRoute(input, run);
          let deepProgress = readDeepResearchProgress(
            run?.definition?.config?.researchProfile,
            run?.snapshot
          );
          if (run && deepProgress?.phase === 'delivery-unverified') {
            try {
              const view = await readConversationMessage({ projectDir, conversationId, messageId });
              if (readableDelivery(projectedOutput(view.output)))
                deepProgress = readDeepResearchProgress(
                  run.definition.config.researchProfile,
                  run.snapshot,
                  { deliveryReadback: true }
                );
            } catch {
              /* A terminal Run by itself does not prove readable delivery. */
            }
          }
          return send(200, {
            ...timeline,
            ...(researchIntent && researchIntent !== 'direct' ? { researchIntent } : {}),
            ...(deepProgress ? { deepProgress } : {})
          });
        }
        const usageMatch = usagePath.exec(target);
        if (usageMatch) {
          if (!timelineScope) reject(404, 'NOT_FOUND');
          if (requestedTimelineScope !== timelineScope)
            return send(
              412,
              { error: 'OWNER_TIMELINE_WORKSPACE_CHANGED' },
              undefined,
              timelineHeaders
            );
          const [, conversationId, messageId] = usageMatch;
          try {
            const view = await readOwnerRequestUsage(
              projectDir,
              demo.projectId,
              conversationId,
              messageId
            );
            if (view) return send(200, view, undefined, timelineHeaders);
          } catch (error) {
            if (
              !['ENOENT', 'UNKNOWN_RUN', 'CONVERSATION_PROJECT_MISMATCH'].includes(errorCode(error))
            )
              return send(503, { error: 'REQUEST_USAGE_UNAVAILABLE' }, undefined, timelineHeaders);
          }
          return send(404, { error: 'NOT_FOUND' }, undefined, timelineHeaders);
        }
        const bodyMatch = bodyPath.exec(target);
        if (bodyMatch) {
          const bodyHeaders =
            requestedTimelineScope !== undefined && timelineScope
              ? { ...timelineHeaders, [ownerTimelineScopeHeader]: timelineScope }
              : undefined;
          const [, conversationId, messageId] = bodyMatch;
          let result;
          try {
            result = await readConversationBody({ projectDir, conversationId, messageId });
          } catch (error) {
            if (
              ['ENOENT', 'UNKNOWN_RUN', 'CONVERSATION_PROJECT_MISMATCH'].includes(errorCode(error))
            )
              return send(404, { error: 'NOT_FOUND' }, undefined, bodyHeaders);
            return send(503, { error: 'BODY_READ_UNAVAILABLE' }, undefined, bodyHeaders);
          }
          if (!result.body)
            return send(
              409,
              { error: 'BODY_NOT_PUBLISHED', status: result.status },
              undefined,
              bodyHeaders
            );
          return send(200, result, undefined, bodyHeaders);
        }
        const sourcesMatch = sourcesPath.exec(target);
        if (sourcesMatch) {
          const [, conversationId, messageId] = sourcesMatch;
          let result;
          try {
            result = await readConversationSources({ projectDir, conversationId, messageId });
          } catch (error) {
            if (
              ['ENOENT', 'UNKNOWN_RUN', 'CONVERSATION_PROJECT_MISMATCH'].includes(errorCode(error))
            )
              return send(404, { error: 'NOT_FOUND' });
            return send(503, { error: 'SOURCES_READ_UNAVAILABLE' });
          }
          if (!result.published)
            return send(409, { error: 'BODY_NOT_PUBLISHED', status: result.status });
          return send(200, result.view);
        }
        const reportMatch = reportPath.exec(target);
        if (reportMatch) {
          const [, conversationId, messageId] = reportMatch;
          const { output } = await readConversationMessage({
            projectDir,
            conversationId,
            messageId
          });
          if (!output.report) reject(404, 'NOT_FOUND');
          return send(200, Buffer.from(output.report.text), 'text/markdown; charset=utf-8', {
            'content-disposition': 'attachment; filename="etf-report-' + messageId + '.md"'
          });
        }
        const pageMatch = pagedConversationPath.exec(target);
        if (pageMatch) {
          try {
            return send(
              200,
              await detail(pageMatch[1], req, pageMatch[2] ? { [pageMatch[2]]: pageMatch[3] } : {})
            );
          } catch (error) {
            if (errorCode(error) === 'CONVERSATION_CURSOR_NOT_FOUND') reject(404, 'NOT_FOUND');
            if (
              typeof errorCode(error) === 'string' &&
              errorCode(error).startsWith('CONVERSATION_INDEX_')
            )
              reject(503, 'GUI_HISTORY_UNAVAILABLE');
            throw error;
          }
        }
        const match = conversationPath.exec(target);
        if (match) return send(200, await detail(match[1], req));
        reject(404, 'NOT_FOUND');
      }
      if (req.url === '/api/daily-digest' && daily) {
        const input = await inputFor(req);
        if (
          input?.enabled === true &&
          (!digestProfile || input.consentToken !== digestConsentToken)
        )
          reject(409, 'GUI_DIGEST_RECONFIRM');
        if (input && Object.hasOwn(input, 'consentToken')) delete input.consentToken;
        return send(200, await daily.digest.save(input, digestVersion));
      }
      const dailyMatch = dailyPath.exec(target);
      if (dailyMatch && daily) {
        const input = await inputFor(req);
        if (
          input?.digestEnabled === true &&
          (!digestProfile || input.digestConsentToken !== digestConsentToken)
        )
          reject(409, 'GUI_DIGEST_RECONFIRM');
        if (input && Object.hasOwn(input, 'digestConsentToken')) delete input.digestConsentToken;
        if (input?.emailEnabled === true && (digestProfile || !deliveryHook))
          reject(400, 'GUI_DAILY_EMAIL_NOT_CONFIGURED');
        if (input?.emailEnabled === true && input?.emailConsentToken !== emailConsentToken)
          reject(409, 'GUI_DAILY_EMAIL_RECONFIRM');
        if (input && Object.hasOwn(input, 'emailConsentToken')) delete input.emailConsentToken;
        let guard;
        if (input && Object.hasOwn(input, 'homeRecommendation')) {
          if (!home || !(await home.available(req, origin))) reject(404, 'NOT_FOUND');
          if (dailyMatch[1]) reject(400, 'HOME_SCHEDULE_RECOMMENDATION_INVALID');
          guard = await home.guard(req, origin, input);
          if (!guard) reject(400, 'HOME_SCHEDULE_RECOMMENDATION_INVALID');
          delete input.homeRecommendation;
        }
        return send(
          dailyMatch[1] ? 200 : 201,
          await daily.save(
            input,
            dailyMatch[1],
            {
              emailVersion,
              configVersion: dailyConfigVersion,
              digestVersion,
              fullWatchEmail: !!fullWatch
            },
            guard
          )
        );
      }
      if (req.url === '/api/conversations') {
        if (!exact(await inputFor(req), [])) reject(400, 'INVALID_CONVERSATION');
        if ((await list()).length >= 128) reject(409, 'GUI_HISTORY_LIMIT');
        // The opaque ID is not a history sort key.
        const conversationId =
          'c' + Date.now() + '-' + randomUUID().replaceAll('-', '').slice(0, 24);
        await createConversation({ projectDir, conversationId });
        return send(201, { id: conversationId });
      }
      const pdfMatch = pdfPath.exec(target);
      if (pdfMatch) {
        if (!acceptsPdf) reject(404, 'NOT_FOUND');
        if (
          localPdf &&
          !isDeepStrictEqual((await inspectResearchProject({ projectDir })).config, expectedConfig)
        )
          reject(409, wrongProject);
        if (
          req.headers['content-type'] !== 'application/pdf' ||
          req.headers['content-encoding'] !== undefined
        )
          reject(415, 'GUI_PDF_CONTENT_TYPE');
        if (Number(req.headers['content-length']) > PROJECT_SOURCE_LIMITS.originalBytes)
          reject(413, 'INPUT_TOO_LARGE');
        if (uploading) reject(409, 'GUI_PDF_UPLOAD_BUSY');
        uploading = true;
        try {
          const [, conversationId] = pdfMatch;
          await verifyConversationTarget({ projectDir, conversationId });
          let name;
          try {
            name = decodeURIComponent(req.headers['x-pdf-name']?.toString() ?? '');
          } catch {
            reject(400, 'GUI_PDF_NAME_INVALID');
          }
          const directory = await ensureSafeDirectory(pdfDirectory(conversationId));
          const bytes = await readBody(req, PROJECT_SOURCE_LIMITS.originalBytes);
          const source = await importUploadedPdf({
            projectDir,
            bytes,
            name,
            signal: hostSignal.signal
          });
          try {
            await publishImmutable(
              directory,
              source.id + '.json',
              Buffer.from(JSON.stringify(source)),
              hostSignal.signal
            );
          } catch (e) {
            if (
              errorCode(e) !== 'EEXIST' ||
              !isDeepStrictEqual(await pdfAttachment(conversationId, source.id), source)
            )
              throw e;
          }
          return send(201, source);
        } finally {
          uploading = false;
        }
      }
      const match = actionPath.exec(target);
      if (!match) reject(404, 'NOT_FOUND');
      const [, conversationId, messageId, action] = match;
      if (action === 'confirm-memory') {
        if (req.headers.origin !== origin) reject(403, 'GUI_ORIGIN_REQUIRED');
        const input = await inputFor(req);
        if (
          !exact(input, ['callId']) ||
          typeof input.callId !== 'string' ||
          input.callId.length > 200
        )
          reject(400, 'INVALID_ACTION');
        const evidence = await readConversationMemoryCapture({
          projectDir,
          conversationId,
          messageId
        });
        const grant =
          evidence && (await captureAuthority(req, conversationId, messageId, evidence.input));
        if (!grant) reject(404, 'NOT_FOUND');
        const result = await confirmSuggestedConversationMemory(
          grant,
          evidence.binding,
          evidence.snapshot,
          input.callId
        );
        if (!result) reject(404, 'NOT_FOUND');
        return send(200, result, undefined, {
          'cache-control': 'private, no-store',
          vary: 'Cookie'
        });
      }
      if (!action) {
        const input = await inputFor(req);
        if (needsConsent && input?.approveLive !== true) reject(400, 'GUI_LIVE_APPROVAL_REQUIRED');
        const hasPdf = acceptsPdf && Object.hasOwn(input ?? {}, 'attachmentId');
        const hasAnswer = Object.hasOwn(input ?? {}, 'answerReference');
        if (hasAnswer && (!authenticatedOwnerResearch || !timelineScope))
          reject(400, 'INVALID_MESSAGE');
        if (hasAnswer && requestedTimelineScope !== timelineScope)
          reject(412, 'OWNER_TIMELINE_WORKSPACE_CHANGED');
        const answerReference =
          hasAnswer && isAnswerReference(input?.answerReference)
            ? input.answerReference
            : undefined;
        if (hasAnswer && (!answerReference || hasPdf || input?.approveGeminiPublic !== undefined))
          reject(400, 'INVALID_ANSWER_REFERENCE');
        const hasSelection = materialPreflight && Object.hasOwn(input ?? {}, 'materialSelectionId');
        const selectionId =
          hasSelection && typeof input?.materialSelectionId === 'string'
            ? input.materialSelectionId
            : undefined;
        const seed = sourceFor(input?.sourceId);
        if (
          !exact(
            input,
            publicSofr
              ? ['messageId', 'question', 'sourceId', 'approveLive']
              : freeform
                ? [
                    'messageId',
                    'question',
                    ...(hasAnswer ? ['answerReference'] : []),
                    ...(Object.hasOwn(input ?? {}, 'approveGeminiPublic')
                      ? ['approveGeminiPublic']
                      : []),
                    ...(hasPdf
                      ? ['attachmentId']
                      : Object.hasOwn(input ?? {}, 'chartSkill')
                        ? ['chartSkill']
                        : []),
                    ...(Object.hasOwn(input ?? {}, 'researchDepth') ? ['researchDepth'] : []),
                    ...(Object.hasOwn(input ?? {}, 'reasoningEffort') ? ['reasoningEffort'] : []),
                    ...(Object.hasOwn(input ?? {}, 'skillId') ? ['skillId'] : [])
                  ]
                : needsConsent
                  ? [
                      'messageId',
                      'question',
                      hasPdf ? 'attachmentId' : hasSelection ? 'materialSelectionId' : 'sourceId',
                      'approveLive'
                    ]
                  : ['messageId', 'question', 'sourceId']
          ) ||
          typeof input.messageId !== 'string' ||
          !idPattern.test(input.messageId) ||
          typeof input.question !== 'string' ||
          !input.question.trim() ||
          (Object.hasOwn(input, 'researchDepth') &&
            (typeof input.researchDepth !== 'string' ||
              !['auto', 'standard', 'deep'].includes(input.researchDepth))) ||
          Buffer.byteLength(input.question) > 12000 ||
          (hasSelection && (!selectionId || !/^[a-f0-9]{64}$/.test(selectionId))) ||
          (publicSofr
            ? input.sourceId !== '' || !input.question.includes(expectedConfig.publicSofrDate!)
            : !freeform && !hasPdf && !hasSelection && !seed)
        )
          reject(400, 'INVALID_MESSAGE');
        if (
          Object.hasOwn(input, 'reasoningEffort') &&
          (typeof input.reasoningEffort !== 'string' ||
            !reasoningEffort.options.includes(input.reasoningEffort))
        )
          reject(400, 'GUI_REASONING_EFFORT_UNSUPPORTED');
        if (
          Object.hasOwn(input, 'chartSkill') &&
          (!chartAvailable || input.chartSkill !== OWNER_CHART_SKILL)
        )
          reject(400, 'GUI_CHART_SKILL_UNAVAILABLE');
        if (Object.hasOwn(input, 'skillId') && (!freeform || !isResearchSkillChoice(input.skillId)))
          reject(400, 'GUI_RESEARCH_SKILL_UNAVAILABLE');
        if (
          Object.hasOwn(input, 'approveGeminiPublic') &&
          (!live?.geminiFreeKey ||
            input.approveGeminiPublic !== true ||
            input.attachmentId !== undefined ||
            input.chartSkill !== undefined ||
            input.skillId !== undefined)
        )
          reject(400, 'GUI_GEMINI_PUBLIC_SCOPE');
        if (authenticatedMount && privateHoldingIntent(input.question))
          reject(400, 'LOCAL_PORTFOLIO_QUERY_REQUIRED');
        const inputKey = workKey(conversationId, input.messageId);
        reserve(inputKey);
        try {
          if (
            !isDeepStrictEqual(
              (await inspectResearchProject({ projectDir })).config,
              expectedConfig
            )
          )
            reject(409, wrongProject);
          // A live replay acknowledges the same accepted intent. It does not restart work.
          let retry = false,
            priorInput;
          if (live) {
            try {
              priorInput = await readConversationInput({
                projectDir,
                conversationId,
                messageId: input.messageId
              });
              retry = true;
            } catch (error) {
              if (errorCode(error) !== 'ENOENT') throw error;
            }
          }
          if (retry && !isDeepStrictEqual(priorInput?.answerReference, answerReference))
            reject(409, 'CONVERSATION_ID_CONFLICT');
          if (retry && priorInput?.materialSelectionId !== input.materialSelectionId)
            reject(409, 'CONVERSATION_ID_CONFLICT');
          let attachment: { id: string } | null = null;
          if (hasPdf) attachment = await pdfAttachment(conversationId, input.attachmentId);
          else if (selectionId) {
            try {
              attachment = {
                id: await resolveMaterialSelectionForSubmit({
                  projectDir,
                  id: selectionId,
                  acceptedSource: retry ? priorInput?.sourceManifestSha256 : undefined,
                  signal: hostSignal.signal
                })
              };
            } catch (error) {
              if (
                retry &&
                ['MATERIAL_SELECTION_NOT_FOUND', 'MATERIAL_SELECTION_UNRESOLVED'].includes(
                  errorCode(error)
                )
              )
                reject(409, 'MATERIAL_SELECTION_ORIGINAL_UNAVAILABLE');
              throw error;
            }
          }
          if (hasPdf && !attachment) reject(400, 'GUI_PDF_ATTACHMENT_UNKNOWN');
          const sourceId = attachment?.id ?? seed?.id ?? null;
          // Auto follows the launch policy only at initial admission. An exact
          // old replay cannot retroactively acquire the changed auto policy.
          const supplied = !attachment && freeform && hasSuppliedChartData(input.question);
          const explicit = input.chartSkill === OWNER_CHART_SKILL;
          const priorExplicit = agentChartChoice(priorInput?.chartSkill)
            ? explicit
            : priorInput?.chartSkill === OWNER_CHART_SKILL ||
              priorInput?.chartSkill === INPUT_CHART_SKILL;
          const chartSkill = input.approveGeminiPublic
            ? undefined
            : retry && explicit === priorExplicit
              ? priorInput?.chartSkill
              : supplied
                ? explicit
                  ? INPUT_CHART_SKILL
                  : INPUT_CHART_AUTO
                : freeform && !attachment && agentChart
                  ? chartCompute
                    ? env.ETF_GUI_PDF_CHART_CHAIN === '1' && connectivity.linkedPdf === true
                      ? CHART_PDF_COMPUTE_CANONICAL
                      : CHART_COMPUTE_DATE_MODE
                    : AGENT_CHART_SKILL
                  : explicit
                    ? connectivity.wind
                      ? OWNER_CHART_SKILL
                      : undefined
                    : freeform && !attachment && input.researchDepth !== 'standard' && chartAuto
                      ? OWNER_CHART_AUTO
                      : undefined;
          const ownerMemoryCapture =
            answerReference || (retry && !priorInput?.ownerMemoryCaptureBinding)
              ? undefined
              : await captureAuthority(req, conversationId, input.messageId, {
                  text: input.question,
                  sourceManifestSha256: sourceId,
                  approveGeminiPublic: input.approveGeminiPublic === true ? true : undefined
                });
          if (
            retry &&
            priorInput?.ownerMemoryCaptureBinding !== ownerCaptureBinding(ownerMemoryCapture)
          )
            reject(409, 'GUI_MEMORY_CAPTURE_AUTHORITY_CHANGED');
          const m = await submitWebTurn({
            projectDir,
            conversationId,
            messageId: input.messageId,
            ...(answerReference ? { answerReference } : {}),
            ownerMemoryCapture,
            text: input.question,
            sourceManifestSha256: sourceId,
            ...(selectionId ? { materialSelectionId: selectionId } : {}),
            // Only this owner message entry may select a first hop. A retry keeps
            // the route accepted with the original intent, even across restarts.
            chatFirstHop: retry
              ? priorInput?.chatFirstHop
              : freeform &&
                  sourceId === null &&
                  !input.approveGeminiPublic &&
                  !explicit &&
                  !supplied &&
                  (input.researchDepth ?? 'auto') === 'auto' &&
                  (input.skillId ?? 'auto') === 'auto'
                ? live?.chatFirstHop
                : undefined,
            skillId: typeof input.skillId === 'string' ? input.skillId : undefined,
            approveGeminiPublic: input.approveGeminiPublic === true ? true : undefined,
            ownerLinkedPdfRevision: retry
              ? priorInput?.ownerLinkedPdfRevision
              : live &&
                  freeform &&
                  !attachment &&
                  !input.approveGeminiPublic &&
                  connectivity.linkedPdf === true
                ? linkedChartComputeMode(chartSkill)
                  ? OWNER_LINKED_PDF_INDEXED_CELLS
                  : agentChartChoice(chartSkill)
                    ? OWNER_LINKED_PDF_LOCAL_MISS
                    : OWNER_LINKED_PDF_REVISION
                : undefined,
            ...(chartSkill ? { chartSkill } : {}),
            ...(typeof input.researchDepth === 'string'
              ? { researchDepth: input.researchDepth }
              : {}),
            ...(typeof input.reasoningEffort === 'string'
              ? { reasoningEffort: input.reasoningEffort }
              : {}),
            ...(live
              ? {
                  authorization: {
                    providerApproved: true,
                    dataApproved: true,
                    costApproved: true,
                    ...(goHealth && !attachment ? { openAIApproved: true } : {})
                  }
                }
              : {})
          });
          if (m.status === 'active' && !retry) {
            const attachedContext =
              processRole === 'web' &&
              live &&
              freeform &&
              ownerAdmission &&
              !attachment &&
              !input.approveGeminiPublic &&
              !answerReference &&
              !ownerMemoryCapture
                ? await bindOwnerRecentContext(ownerRecentContext, req, {
                    projectId: demo.projectId,
                    conversationId,
                    messageId: input.messageId
                  })
                : undefined;
            begin(
              conversationId,
              input.messageId,
              sourceId,
              ownerMemoryCapture,
              attachment,
              attachedContext,
              processRole === 'web' &&
                live &&
                freeform &&
                !attachment &&
                !answerReference &&
                !input.approveGeminiPublic
                ? await bindOwnerMemoryRecall(
                    ownerMemoryRecall,
                    req,
                    {
                      projectId: demo.projectId,
                      conversationId,
                      messageId: input.messageId,
                      runId: m.runId
                    },
                    input.question
                  )
                : undefined
            );
          }
          return send(202, { id: m.messageId, runId: m.runId, status: m.status });
        } finally {
          submitting.delete(inputKey);
        }
      }
      const answering = action === 'clarification';
      if (answering) {
        if (!authenticatedOwnerResearch || !timelineScope) reject(404, 'NOT_FOUND');
        if (requestedTimelineScope !== timelineScope)
          reject(412, 'OWNER_TIMELINE_WORKSPACE_CHANGED');
      }
      const actionInput = await inputFor(req);
      if (needsConsent && action === 'work' && actionInput?.approveLive !== true)
        reject(400, 'GUI_LIVE_APPROVAL_REQUIRED');
      // The browser echoes its displayed Run only as a precondition. Resolve
      // authority from authenticated Project + conversation + message, never this field.
      const bindRun =
        answering ||
        (action === 'work' &&
          (authenticatedMount || Object.hasOwn(actionInput ?? {}, 'expectedRunId')));
      if (
        !exact(actionInput, [
          ...(needsConsent && action === 'work' ? ['approveLive'] : []),
          ...(answering ? ['questionId', 'questionHash', 'responseId', 'text'] : []),
          ...(bindRun ? ['expectedRunId'] : [])
        ])
      )
        reject(400, 'INVALID_ACTION');
      if (publicSofr && action !== 'cancel') reject(409, 'GUI_RECOVERY_UNAVAILABLE');
      const turn = await readConversationTurn({ projectDir, conversationId, messageId });
      if (!turn?.task) reject(404, 'NOT_FOUND');
      const { run, definition } = turn.task;
      if (action === 'cancel') {
        const result = await cancelMessage(conversationId, messageId);
        return send(200, {
          status:
            result && 'status' in result
              ? (result.status ?? 'cancel-requested')
              : 'cancel-requested'
        });
      }
      if (bindRun && actionInput.expectedRunId !== run?.runId)
        reject(412, 'GUI_ORIGINAL_RUN_CHANGED');
      const ref = { projectDir, projectId: demo.projectId, conversationId, messageId };
      if (answering && (!turn.input.enableOwnerClarification || turn.input.dailyResearch))
        reject(404, 'NOT_FOUND');
      const response =
        answering && run ? await prepareOwnerResponse(ref, run, actionInput) : undefined;
      if (response?.receipt) return send(200, response.receipt, undefined, timelineHeaders);
      if (!run || run.status !== 'active') reject(409, 'RUN_NOT_ACTIVE');
      const retryKey = workKey(conversationId, messageId);
      reserve(retryKey);
      try {
        if (!isDeepStrictEqual(definition.config, expectedConfig)) reject(409, wrongProject);
        const sourceId = definition.sourceManifestSha256;
        const attachment = await recoverySource(
          turn.input,
          acceptsPdf && sourceId !== null && !sourceFor(sourceId) && !turn.input.materialSelectionId
            ? await pdfAttachment(conversationId, sourceId)
            : null
        );
        if (attachment === false)
          reject(409, freeform ? 'GUI_LIVE_LEGACY_RETRY_DISABLED' : 'GUI_SOURCE_UNKNOWN');
        let ownerMemoryCapture;
        if (definition.ownerMemoryCaptureBinding) {
          ownerMemoryCapture = await captureAuthority(req, conversationId, messageId, turn.input);
          if (ownerCaptureBinding(ownerMemoryCapture) !== definition.ownerMemoryCaptureBinding)
            reject(409, 'GUI_MEMORY_CAPTURE_AUTHORITY_CHANGED');
        }
        // A previously displayed button is not a grant. Check the current
        // original checkpoint after asynchronous attachment/permission reads.
        const current = (await readConversationTurn({ projectDir, conversationId, messageId }))
          ?.task?.run;
        if (!current || current.runId !== run.runId) reject(412, 'GUI_ORIGINAL_RUN_CHANGED');
        if (working.has(retryKey)) reject(409, 'GUI_WORKER_BUSY');
        if (turn.input.dailyResearch) reject(409, 'GUI_RECOVERY_UNAVAILABLE');
        const decision = await readConversationRecovery(projectDir, current);
        let receipt;
        if (response?.accept) {
          if (
            decision.action !== 'await-response' ||
            current.snapshot.responseQuestion !== actionInput.questionId
          )
            reject(409, 'GUI_CLARIFICATION_CHANGED');
          receipt = await response.accept();
        } else if (!decision.canResume) {
          // A process can stop after persisting a reply but before starting the
          // worker. Allow an explicit continue only for this unadopted receipt.
          if (
            !authenticatedOwnerResearch ||
            !turn.input.enableOwnerClarification ||
            decision.action !== 'await-response' ||
            (await ownerClarification(ref, current))?.view.state !== 'received'
          )
            reject(409, 'GUI_RECOVERY_UNAVAILABLE');
        }
        begin(conversationId, messageId, sourceId as string | null, ownerMemoryCapture, attachment);
        return receipt
          ? send(200, receipt, undefined, timelineHeaders)
          : send(202, { id: messageId });
      } finally {
        submitting.delete(retryKey);
      }
    } catch (e) {
      const safeCode = errorCode(e);
      // Watch and digest adapters also throw HTTP-status-bearing errors.
      const declaredStatus =
        e instanceof Error &&
        'status' in e &&
        typeof e.status === 'number' &&
        Number.isInteger(e.status) &&
        e.status >= 400 &&
        e.status <= 599
          ? e.status
          : undefined;
      const code =
        declaredStatus && e instanceof Error
          ? e.message
          : safeCode && /^[A-Z0-9_]+$/.test(safeCode)
            ? safeCode
            : 'GUI_REQUEST_FAILED';
      const status =
        declaredStatus ??
        (code === 'ENOENT' || code === 'UNKNOWN_RUN'
          ? 404
          : code.includes('ID_CONFLICT') || code === 'CONVERSATION_ANSWER_UNAVAILABLE'
            ? 409
            : code === 'CONVERSATION_GEMINI_PUBLIC_SCOPE'
              ? 400
              : code === 'PDF_LIMIT_BYTES' ||
                  code === 'PDF_LIMIT_PAGES' ||
                  code === 'PDF_LIMIT_TEXT'
                ? 413
                : code === 'PROJECT_SOURCE_INVALID_INPUT' ||
                    code === 'PDF_ENCRYPTED' ||
                    code === 'PDF_PARSE_FAILED' ||
                    code === 'PDF_INVALID_FORMAT' ||
                    code === 'PDF_NO_TEXT_LAYER' ||
                    code === 'PDF_TIMEOUT'
                  ? 422
                  : 500);
      if (!res.headersSent && !res.destroyed) send(status, { error: code });
    }
  }
  if (ownerAdmission) {
    await sweepAdmission();
    admissionLoop = setInterval(sweepAdmission, 5000);
    admissionLoop.unref?.();
  }
  const sweepTelemetry = telemetry?.sweep;
  if (sweepTelemetry) {
    // Initialize the telemetry horizon before this workspace can admit new runs.
    await sweepTelemetry(projectDir).catch(() => {});
    telemetryLoop = setInterval(() => {
      void sweepTelemetry(projectDir).catch(() => {});
    }, 3600000);
    telemetryLoop.unref();
  }
  // The isolated trial only runs on the launcher's explicit one-shot sweep.
  if (!isolatedDailyOpenAITrial && consumesDaily && (dailyAutorun || digestProfile)) {
    dailyLoop = setInterval(() => {
      void sweepDaily().catch(() => {});
      void sweepDigest().catch(() => {});
      if (dailyBriefCopy) void sweepDailyBriefCopies().catch(() => {});
    }, 15_000);
    dailyLoop.unref();
  }
  let closing: Promise<unknown> | undefined;
  return {
    handle,
    setOrigin,
    mode,
    sweepDaily,
    sweepDailyBriefCopies,
    sweepDigest,
    leadershipLost: dailyFence?.leadershipLost,
    async close() {
      if (!closing) {
        clearInterval(dailyLoop);
        clearInterval(telemetryLoop);
        clearInterval(admissionLoop);
        hostSignal.abort();
        closing = Promise.allSettled([
          ...working.values(),
          dailyFlight,
          copyFlight,
          digestFlight,
          admissionFlight
        ]).then(async () => {
          try {
            daily?.close();
          } finally {
            await dailyFence?.close();
          }
        });
      }
      await closing;
    }
  };
}
// The split worker reuses the original scheduler, completion path and mail ledger.
export async function startLocalScheduledWorker(options: WorkspaceOptions = {}) {
  const workspace = await openWorkspace(
    options.isolatedDailyOpenAITrial ? 'isolated-trial' : 'mount',
    {
      ...options,
      origin: undefined,
      processRole: 'scheduled-worker'
    }
  );
  return {
    mode: workspace.mode,
    sweepDaily: workspace.sweepDaily,
    sweepDailyBriefCopies: workspace.sweepDailyBriefCopies,
    sweepDigest: workspace.sweepDigest,
    leadershipLost: workspace.leadershipLost,
    close: workspace.close
  };
}
export async function startLocalGui(options: WorkspaceOptions & { port?: number } = {}) {
  if (options.processRole === 'scheduled-worker') reject(400, 'INVALID_GUI_PROCESS_ROLE');
  const { port = 0 } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) reject(400, 'INVALID_GUI_PORT');
  const workspace = await openWorkspace('loopback', { ...options, origin: undefined });
  const server = createServer({ maxHeaderSize: 8192 }, workspace.handle);
  server.requestTimeout = 10000;
  server.headersTimeout = 8000;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (e) {
    await workspace.close();
    throw e;
  }
  const address = server.address();
  if (!address || typeof address === 'string') {
    await workspace.close();
    throw Error('GUI_ADDRESS_UNAVAILABLE');
  }
  const origin = 'http://127.0.0.1:' + address.port;
  workspace.setOrigin(origin);
  let closing: Promise<unknown> | undefined;
  return {
    origin,
    mode: workspace.mode,
    sweepDaily: workspace.sweepDaily,
    sweepDigest: workspace.sweepDigest,
    leadershipLost: workspace.leadershipLost,
    async close() {
      closing ??= Promise.all([
        new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
        workspace.close()
      ]);
      await closing;
    }
  };
}
