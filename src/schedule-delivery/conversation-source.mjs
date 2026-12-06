import { createHash } from 'node:crypto';

const hex = /^[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const digest = (value) => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
const fail = () => {
  throw Object.assign(new Error('SCHEDULE_DELIVERY_REPORT_INVALID'), {
    code: 'SCHEDULE_DELIVERY_REPORT_INVALID'
  });
};
const SOURCE_FIELDS = [
  'schemaVersion',
  'projectId',
  'conversationId',
  'messageId',
  'runId',
  'intentSha256',
  'kind',
  'revisionId'
];

// This identity is a projection of the trusted workspace and occurrence.
// The scheduler occurrence ID is not the Conversation Runtime Run ID.
export function ownerScheduleConversation(projectId, occurrenceId) {
  if (
    typeof projectId !== 'string' ||
    !id.test(projectId) ||
    typeof occurrenceId !== 'string' ||
    !hex.test(occurrenceId)
  )
    fail();
  const conversationId = 'sc-' + digest([projectId, occurrenceId]).slice(0, 40);
  const messageId = 'scheduled-request';
  return {
    projectId,
    conversationId,
    messageId,
    runId: 'conversation-' + digest([projectId, conversationId, messageId]).slice(0, 40)
  };
}

// Only called for evidence already read by the trusted execution adapter.
// This does not authorize a caller, verify the raw Conversation store, or
// confer a runtime Run ID on the scheduler occurrence.
export function ownerScheduleReportSource(source, projectId, occurrenceId, revisionId) {
  if (
    !source ||
    Object.getPrototypeOf(source) !== Object.prototype ||
    Object.keys(source).length !== SOURCE_FIELDS.length ||
    SOURCE_FIELDS.some((k) => !Object.hasOwn(source, k)) ||
    source.schemaVersion !== 'schedule-owner-conversation-source@1' ||
    typeof source.intentSha256 !== 'string' ||
    !hex.test(source.intentSha256)
  )
    fail();
  const identity = ownerScheduleConversation(projectId, occurrenceId);
  if (Object.entries(identity).some(([key, value]) => source[key] !== value)) fail();
  const actualRevision =
    source.kind === 'report'
      ? source.revisionId
      : source.kind === 'published-answer' && source.revisionId === null
        ? 'conversation-answer-' + source.intentSha256
        : null;
  if (typeof actualRevision !== 'string' || !actualRevision || actualRevision !== revisionId)
    fail();
  return {
    schemaVersion: source.schemaVersion,
    ...identity,
    intentSha256: source.intentSha256,
    kind: source.kind,
    revisionId: source.revisionId
  };
}
