import { createHash } from 'node:crypto';
import { createTaskTime } from '../runtime/temporal.mts';
import { PUBLICATION_BINDING } from '../artifacts/publication.mts';

import type {
  Checkpoint,
  Schedule as Occurrence,
  ScheduleReference
} from '../session/contracts.mts';
import type { Definition } from '../session/definition.mts';

export type ConfirmedSchedule = Occurrence & { timeZone: string; definitionRevision: number };
type CompositionBindings = {
  readonly adapters: readonly { readonly id: string; readonly version: string }[];
  readonly plugins: readonly unknown[];
};
type CompositionConfig = {
  allowedTools?: readonly string[];
  allowedDocuments?: readonly string[];
  requireReport?: boolean;
  publication?: string;
  ordinaryResponse?: unknown;
  documentProtection?: unknown;
  workingInput?: {
    memoryLibrary?: unknown;
    memoryLibraryId?: string;
    compaction?: { version?: string; mode?: string };
  };
};
export const SCHEDULE_PROFILE = 'schedule-occurrence@1';
export const SCHEDULE_COMPOSITION_BINDING = Object.freeze({
  id: 'schedule-composition',
  version: 'schedule-composition@1'
});
export function hasScheduleComposition(bindings?: CompositionBindings | null) {
  return (
    bindings?.adapters?.some(
      (item) => scheduleCanonical(item) === scheduleCanonical(SCHEDULE_COMPOSITION_BINDING)
    ) === true
  );
}
export function validateScheduleCompositionScope(
  config: CompositionConfig,
  bindings: CompositionBindings
) {
  const allowed = [
    'read_page',
    'read_result',
    'read_note',
    'read_pdf_page',
    'calculate_change',
    'create_csv',
    'save_report',
    'memory_search',
    'memory_read',
    'memory_list'
  ];
  if (
    !hasScheduleComposition(bindings) ||
    bindings.adapters.some((item) => item.id === 'schedule-public-synthetic') ||
    (config.allowedTools?.some?.((name) => name.startsWith('memory_')) &&
      !(config.workingInput?.memoryLibrary || config.workingInput?.memoryLibraryId)) ||
    config.requireReport !== true ||
    config.publication !== 'publication@1' ||
    config.ordinaryResponse ||
    config.documentProtection ||
    (config.workingInput?.compaction &&
      ![
        'gateway-history-compaction@1',
        'gateway-history-compaction@2',
        'gateway-history-compaction@3',
        undefined
      ].includes(config.workingInput.compaction.version)) ||
    (config.workingInput?.compaction &&
      config.workingInput.compaction.version === undefined &&
      config.workingInput.compaction.mode !== 'gateway') ||
    !Array.isArray(config.allowedTools) ||
    !config.allowedTools.includes('save_report') ||
    config.allowedTools.some((x) => !allowed.includes(x) && !bindings.plugins.length) ||
    new Set(config.allowedTools).size !== config.allowedTools.length ||
    !Array.isArray(config.allowedDocuments) ||
    !config.allowedDocuments.length ||
    !bindings.adapters.some(
      (item) => scheduleCanonical(item) === scheduleCanonical(PUBLICATION_BINDING)
    )
  )
    fail('SCHEDULE_SCOPE_UNSUPPORTED');
}

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export const scheduleCanonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
const hash = (value: unknown) =>
  createHash('sha256').update(scheduleCanonical(value)).digest('hex');
const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/.test(value) &&
  !value.includes('://');
function fields<K extends string>(
  value: unknown,
  keys: readonly K[]
): asserts value is Record<K, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    fail('INVALID_SCHEDULE');
}
function fixedTime(scheduledInstant: string, timeZone: string) {
  const input = { anchorInstant: scheduledInstant, timeZone };
  return createTaskTime(input);
}
function assertSchedule(value: unknown): asserts value is ConfirmedSchedule {
  fields(value, [
    'scheduleId',
    'definitionRevision',
    'scheduledInstant',
    'timeZone',
    'maxLatenessMs'
  ]);
  if (
    typeof value.scheduledInstant !== 'string' ||
    typeof value.timeZone !== 'string' ||
    !identifier(value.scheduleId) ||
    typeof value.definitionRevision !== 'number' ||
    !Number.isSafeInteger(value.definitionRevision) ||
    value.definitionRevision < 1 ||
    typeof value.maxLatenessMs !== 'number' ||
    !Number.isSafeInteger(value.maxLatenessMs) ||
    value.maxLatenessMs < 1
  )
    fail('INVALID_SCHEDULE');
  fixedTime(value.scheduledInstant, value.timeZone);
}
export function validateSchedule(value: unknown): ConfirmedSchedule {
  assertSchedule(value);
  return structuredClone(value);
}
export function scheduleRunId(value: unknown) {
  const { scheduleId, definitionRevision, scheduledInstant } = validateSchedule(value);
  return 'schedule-' + hash({ scheduleId, definitionRevision, scheduledInstant });
}
function assertReference(value: unknown): asserts value is ScheduleReference {
  fields(value, ['schemaVersion', 'scheduleId', 'confirmationHash']);
  if (
    value.schemaVersion !== SCHEDULE_PROFILE ||
    !identifier(value.scheduleId) ||
    typeof value.confirmationHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.confirmationHash)
  )
    fail('INVALID_SCHEDULE_REFERENCE');
}
export function validateScheduleReference(value: unknown) {
  assertReference(value);
  return structuredClone(value);
}
// A confirmed envelope is an original Runtime definition + initial checkpoint,
// not a second executor's job format. Session also applies its original codecs.
export function prepareSchedule(input: unknown, definition: Definition, snapshot: Checkpoint) {
  const schedule = validateSchedule(input);
  const anchor = Date.parse(schedule.scheduledInstant);
  if (
    schedule.maxLatenessMs >= definition.limits.timeoutMs ||
    definition.deadlineAt !== anchor + definition.limits.timeoutMs ||
    !Number.isSafeInteger(definition.deadlineAt)
  )
    fail('INVALID_SCHEDULE_WINDOW');
  const config = definition.config;
  if (
    scheduleCanonical(config.taskTime) !==
    scheduleCanonical(fixedTime(schedule.scheduledInstant, schedule.timeZone))
  )
    fail('SCHEDULE_SCOPE_UNSUPPORTED');
  if (hasScheduleComposition(definition.bindings))
    validateScheduleCompositionScope(config, definition.bindings);
  else if (
    config.documentCatalog !== undefined ||
    config.pdfSnapshot !== undefined ||
    scheduleCanonical(config.taskTime) !==
      scheduleCanonical(fixedTime(schedule.scheduledInstant, schedule.timeZone)) ||
    config.requireReport !== true ||
    config.publication !== 'publication@1' ||
    config.workingInput !== undefined ||
    config.ordinaryResponse !== undefined ||
    config.documentProtection !== undefined ||
    scheduleCanonical(config.allowedTools) !== scheduleCanonical(['read_page', 'save_report']) ||
    scheduleCanonical(config.allowedDocuments) !== scheduleCanonical(['atlas-a', 'atlas-b']) ||
    definition.bindings.plugins.length ||
    definition.bindings.adapters.length !== 2 ||
    !definition.bindings.adapters.some(
      (item) => scheduleCanonical(item) === scheduleCanonical(PUBLICATION_BINDING)
    ) ||
    !definition.bindings.adapters.some(
      (item) =>
        item.id === 'schedule-public-synthetic' &&
        item.version === '1' &&
        typeof item.contentSha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(item.contentSha256)
    )
  )
    fail('SCHEDULE_SCOPE_UNSUPPORTED');
  if (
    snapshot.phase !== 'ready' ||
    snapshot.rounds !== 0 ||
    snapshot.toolsDispatched !== 0 ||
    snapshot.messages.length !== 1 ||
    snapshot.usedIds.length ||
    snapshot.unknownEffects.length ||
    snapshot.partialEffects.length ||
    snapshot.host !== null ||
    snapshot.working !== null ||
    snapshot.proposal !== null ||
    snapshot.result !== null
  )
    fail('INVALID_SCHEDULE_CHECKPOINT');
  const envelope = {
    schemaVersion: SCHEDULE_PROFILE,
    schedule,
    definition: structuredClone(definition),
    snapshot: structuredClone(snapshot)
  };
  return {
    envelope,
    reference: {
      schemaVersion: SCHEDULE_PROFILE,
      scheduleId: schedule.scheduleId,
      confirmationHash: hash(envelope)
    },
    runId: scheduleRunId(schedule)
  };
}
