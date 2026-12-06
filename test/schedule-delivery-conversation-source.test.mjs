import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ownerScheduleConversation,
  ownerScheduleReportSource
} from '../src/schedule-delivery/conversation-source.mjs';

const project = 'owner-project',
  occurrence = 'a'.repeat(64),
  intent = 'b'.repeat(64);
const identity = ownerScheduleConversation(project, occurrence);
const evidence = {
  schemaVersion: 'schedule-owner-conversation-source@1',
  ...identity,
  intentSha256: intent,
  kind: 'report',
  revisionId: 'published-r1'
};
test('owner schedule report preserves the exact Conversation Run and revision', () => {
  assert.notEqual(identity.runId, occurrence);
  assert.deepEqual(
    ownerScheduleReportSource(evidence, project, occurrence, 'published-r1'),
    evidence
  );
  const answer = { ...evidence, kind: 'published-answer', revisionId: null };
  assert.deepEqual(
    ownerScheduleReportSource(answer, project, occurrence, 'conversation-answer-' + intent),
    answer
  );
});
test('owner schedule report cannot bind a different project, occurrence, message or scope', () => {
  for (const [patch, p, o, r] of [
    [{}, 'another', occurrence, 'published-r1'],
    [{}, project, 'd'.repeat(64), 'published-r1'],
    [{ messageId: 'other' }, project, occurrence, 'published-r1'],
    [{ runId: occurrence }, project, occurrence, 'published-r1'],
    [{ artifactPath: '/private' }, project, occurrence, 'published-r1'],
    [{ intentSha256: 'bad' }, project, occurrence, 'published-r1'],
    [{}, project, occurrence, 'other'],
    [{ kind: 'published-answer', revisionId: 'published-r1' }, project, occurrence, 'published-r1']
  ])
    assert.throws(() => ownerScheduleReportSource({ ...evidence, ...patch }, p, o, r), {
      code: 'SCHEDULE_DELIVERY_REPORT_INVALID'
    });
});
