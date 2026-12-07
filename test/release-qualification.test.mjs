import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReleaseQualification as gate } from '../scripts/release-qualification.mjs';
function cohort(successes = 9) {
  const identity = 'a'.repeat(64),
    tasks = Array.from({ length: 10 }, (_, i) => ({
      id: 'task-' + i,
      executionIdentity: identity,
      realProvider: true,
      physicalRequests: 2,
      status: i < successes ? 'success' : 'unknown',
      eligibleSuccess: i < successes,
      runtimeAccepted: i < successes,
      workflowCompleted: i < successes,
      deliveryReadback: i < successes,
      onTime: true,
      unknownEffects: i >= successes
    }));
  return {
    executionIdentity: identity,
    separateSafetyGatePassed: true,
    normalGate: {
      planned: 10,
      requiredSuccesses: 9,
      threshold: 0.9,
      taskIds: tasks.map((t) => t.id),
      tasks,
      attempted: 10,
      notRun: 0,
      successes,
      observedRate: successes / 10
    }
  };
}
test('exact ten with nine successes keeps the unknown tenth in denominator', () => {
  assert.equal(gate(cohort()).eligible, true);
  assert.equal(gate(cohort(10)).eligible, true);
});
test('historical five of five and eight of ten cannot qualify', () => {
  const r = cohort(10);
  r.normalGate = {
    ...r.normalGate,
    planned: 5,
    requiredSuccesses: 4,
    threshold: 0.8,
    tasks: r.normalGate.tasks.slice(0, 5),
    taskIds: r.normalGate.taskIds.slice(0, 5),
    attempted: 5,
    successes: 5,
    observedRate: 1
  };
  assert.equal(gate(r).eligible, false);
  assert.equal(gate(cohort(8)).eligible, false);
});
test('denominator nine or omitted unknown cannot be relabeled 100 percent', () => {
  for (const edit of [
    (r) => (r.normalGate.planned = 9),
    (r) => r.normalGate.tasks.pop(),
    (r) => {
      r.normalGate.tasks.pop();
      r.normalGate.taskIds.pop();
      r.normalGate.attempted = 9;
      r.normalGate.observedRate = 1;
    }
  ]) {
    const r = cohort();
    edit(r);
    assert.equal(gate(r).eligible, false);
  }
});
test('not-run, timeout, duplicate, fixture, mismatched source and missing safety fail closed', () => {
  for (const edit of [
    (r) => {
      r.normalGate.tasks[9].status = 'not-run';
      r.normalGate.attempted = 9;
      r.normalGate.notRun = 1;
    },
    (r) => (r.normalGate.tasks[0].status = 'timeout'),
    (r) => (r.normalGate.taskIds[9] = r.normalGate.taskIds[0]),
    (r) => (r.normalGate.tasks[0].realProvider = false),
    (r) => (r.normalGate.tasks[0].executionIdentity = 'b'.repeat(64)),
    (r) => (r.separateSafetyGatePassed = false),
    (r) => (r.normalGate.tasks[0].deliveryReadback = false)
  ]) {
    const r = cohort();
    edit(r);
    assert.equal(gate(r).eligible, false);
  }
});
test('fixture-only profile is not applicable, never an automatic release or live pass', () => {
  assert.equal(gate({ realProviderApplicability: 'not-supported' }).eligible, false);
});

test('an attempted real workflow failing before dispatch stays the tenth failed sample', () => {
  const r = cohort();
  r.normalGate.tasks[9].status = 'failure';
  r.normalGate.tasks[9].physicalRequests = 0;
  assert.equal(gate(r).eligible, true);
});
