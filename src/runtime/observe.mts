import { isReasoningEffort } from '../providers/chat.mts';
import { projectArtifactEffects } from '../artifacts/store.mts';
import { projectMemoryEffect } from '../memory/effects.mts';
import { open, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { safeDirectory } from '../tools/host.mts';
import { diagnosticHookFailures } from './tool-diagnostics.mts';
type TimelineEntry = {
  type: string;
  runId?: string;
  rootId?: string;
  taskId?: string | null;
  sequence?: number;
  settlementPhase?: 'pre-settlement';
  terminalAuthority?: string;
  remainingRounds?: number;
  kind?: 'calls' | 'final';
  callId?: string;
  callIds?: readonly string[];
  name?: string;
  status?: string;
  code?: string | null;
  dispatched?: boolean;
  hookErrors?: ReturnType<typeof diagnosticHookFailures>;
  durationMs?: number;
  toolsDispatched?: number;
  modelOrdinal?: number;
  modelBoundary?: string;
  modelReason?: string;
  modelDecision?: string;
  priorDelivery?: string;
  reasoningEffort?: string;
  usage?: Partial<Record<'prompt_tokens' | 'completion_tokens' | 'total_tokens', number>> | null;
  cost?: number | null;
  artifactEffects?: NonNullable<ReturnType<typeof projectArtifactEffects>>;
  artifactId?: string;
  memoryEffect?: NonNullable<ReturnType<typeof projectMemoryEffect>>;
} & Partial<
  Record<
    'round' | 'toolCount' | 'schemaBytes' | 'beforeBytes' | 'afterBytes' | 'softProjectedResults',
    number
  >
> &
  Partial<Record<'requestBytes' | 'thresholdBytes' | 'limitBytes', number | null>> &
  Partial<Record<'noteRef' | 'persistedNoteRef', string | null>>;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const deliveryEvents = new Set([
  'model_route_boundary',
  'worker_cancel_requested',
  'protected_final_degraded',
  'filing_answer_degraded',
  'filing_chart_composition_filtered',
  'filing_chart_composition_skipped'
]);
export async function readTimeline(directory: string) {
  const root = await safeDirectory(directory);
  const file = await open(join(root, 'run.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW);
  let text;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 2097152)
      throw new Error('Timeline file exceeds supported bounds');
    const buffer = Buffer.alloc(2097153);
    let at = 0;
    while (at < buffer.length) {
      const { bytesRead } = await file.read(buffer, at, buffer.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at > 2097152) throw new Error('Timeline file exceeds supported bounds');
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, at));
  } finally {
    await file.close();
  }
  const lines = text.split('\n').filter(Boolean);
  if (lines.length > 10000) throw new Error('Timeline entry limit');
  const identity = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);
  const count = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const checks: Record<string, (value: unknown) => boolean> = {
    runId: identity,
    rootId: identity,
    taskId: (value) => value === null || identity(value),
    sequence: (value) => count(value) && value > 0,
    type: (value) =>
      typeof value === 'string' &&
      ([
        'run_started',
        'run_resumed',
        'run_yielded',
        'model_proposal',
        'summary_proposal',
        'tool_proposal',
        'tool_result',
        'file_saved',
        'run_finished',
        'worker_interrupted',
        'working_note',
        'compaction_pressure',
        'context_fit',
        'validation_correction_offered',
        'model_protocol_rejected',
        'model_failover',
        'filing_chart_composition_offered'
      ].includes(value) ||
        ['model_tool_menu', 'model_tool_menu_rejected'].includes(value)),
    settlementPhase: (value) => value === 'pre-settlement',
    terminalAuthority: (value) =>
      typeof value === 'string' && ['Session.finish', 'Runtime.return'].includes(value),
    remainingRounds: count,
    kind: (value) => typeof value === 'string' && ['calls', 'final'].includes(value),
    callId: identity,
    callIds: (value) => Array.isArray(value) && value.length <= 16 && value.every(identity),
    name: (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value),
    status: (value) =>
      typeof value === 'string' &&
      [
        'awaiting-response',
        'interrupted',
        'reused',
        'completed',
        'failed',
        'cancelled',
        'succeeded',
        'rejected',
        'unknown',
        'applied',
        'no-eligible-group',
        'no-backed-material',
        'budget-exhausted',
        'summary-failed',
        'summary-input-capacity',
        'summary-timeout',
        'stale',
        'memory-stale',
        'frontier-memory-excluded',
        'invalid-summary',
        'no-net-saving',
        'unchanged-no-net-saving',
        'capacity-unknown',
        'pressured',
        'under-threshold',
        'persistence-failed',
        'invalid-note-receipt'
      ].includes(value),
    code: (value) =>
      value === null || (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,100}$/.test(value)),
    dispatched: (value) => typeof value === 'boolean',
    durationMs: finite,
    toolsDispatched: count
  };
  const entries = lines.map((line) => {
    const event: unknown = JSON.parse(line);
    if (
      !record(event) ||
      typeof event.type !== 'string' ||
      !(checks.type(event.type) || deliveryEvents.has(event.type))
    )
      throw new Error('Malformed or unsupported timeline event');
    const entry: Partial<TimelineEntry> = {};
    for (const [key, valid] of Object.entries(checks))
      if (Object.hasOwn(event, key) && valid(event[key]))
        Object.assign(entry, { [key]: event[key] });
    if (event.type === 'model_route_boundary') {
      if (count(event.modelOrdinal) && event.modelOrdinal > 0)
        entry.modelOrdinal = event.modelOrdinal;
      if (
        typeof event.modelBoundary === 'string' &&
        ['not-dispatched', 'provider-rejected', 'settled-response', 'outcome-unknown'].includes(
          event.modelBoundary
        )
      )
        entry.modelBoundary = event.modelBoundary;
      if (
        typeof event.modelReason === 'string' &&
        [
          'primary-unavailable-before-dispatch',
          'first-two-routes-unavailable-before-dispatch',
          'exact-model-not-found',
          'provider-rate-limited',
          'empty-final-stop',
          'tool-calls-on-final',
          'admission-attempt-limit',
          'admission-queue-rejected',
          'pre-dispatch-refused',
          'provider-finish-rejected',
          'remote-outcome-unknown',
          'transport-timeout',
          'provider-output-unsealed'
        ].includes(event.modelReason)
      )
        entry.modelReason = event.modelReason;
      if (
        typeof event.modelDecision === 'string' &&
        [
          'switch-before-dispatch',
          'switch-after-rejection',
          'recover-originals',
          'stop-budget',
          'keep-delivery',
          'stop-unknown',
          'stop-not-dispatched',
          'stop-existing-effects',
          'stop-route-policy',
          'stop-route-input-limit'
        ].includes(event.modelDecision)
      )
        entry.modelDecision = event.modelDecision;
      if (
        typeof event.priorDelivery === 'string' &&
        ['none', 'tool-effect', 'report', 'answer'].includes(event.priorDelivery)
      )
        entry.priorDelivery = event.priorDelivery;
    }
    if (event.type === 'model_proposal' && isReasoningEffort(event.reasoningEffort))
      entry.reasoningEffort = event.reasoningEffort;
    if (event.type === 'model_proposal' || event.type === 'summary_proposal') {
      const usage: NonNullable<TimelineEntry['usage']> = {};
      if (record(event.usage)) {
        for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const)
          if (count(event.usage[key])) usage[key] = event.usage[key];
      }
      entry.usage = Object.keys(usage).length ? usage : null;
      entry.cost = finite(event.cost) ? event.cost : null;
    }
    if (event.type === 'model_tool_menu' || event.type === 'model_tool_menu_rejected') {
      for (const key of ['round', 'toolCount', 'schemaBytes'] as const)
        if (count(event[key])) entry[key] = event[key];
    }
    if (event.type === 'context_fit') {
      for (const key of ['beforeBytes', 'afterBytes', 'softProjectedResults'] as const)
        if (count(event[key])) entry[key] = event[key];
    }
    if (event.type === 'compaction_pressure') {
      for (const key of ['requestBytes', 'thresholdBytes', 'limitBytes'] as const)
        if (event[key] === null || count(event[key])) entry[key] = event[key];
    }
    if (event.type === 'working_note') {
      for (const key of ['beforeBytes', 'afterBytes'] as const)
        if (count(event[key])) entry[key] = event[key];
      for (const key of ['noteRef', 'persistedNoteRef'] as const)
        if (
          event[key] === null ||
          (typeof event[key] === 'string' && /^note:sha256:[a-f0-9]{64}$/.test(event[key]))
        )
          entry[key] = event[key];
    }
    if (event.type === 'tool_result') {
      const hookErrors = diagnosticHookFailures(event.hookErrors);
      if (hookErrors.length) entry.hookErrors = hookErrors;
      const artifacts = projectArtifactEffects(event.artifactEffects);
      if (artifacts) entry.artifactEffects = artifacts;
      if (
        typeof event.artifactId === 'string' &&
        /^artifact:sha256:[a-f0-9]{64}$/.test(event.artifactId)
      )
        entry.artifactId = event.artifactId;
      const effect = projectMemoryEffect(event.memoryEffect);
      if (effect) entry.memoryEffect = effect;
    }
    return { ...entry, type: event.type };
  });
  return { schemaVersion: 'readonly-metadata@1', replayable: false, entries } as const;
}
