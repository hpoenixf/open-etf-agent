import {dirname, resolve} from 'node:path';
import {readTimeline} from './observe.mjs';
import {inspectResearchTask, inspectResearchCapacity, readResearchDelivery, readResearchPublication, readResearchReport} from './research-project.mjs';
import {diagnoseRun} from './run-diagnostics.mjs';

const fail = code => { throw Object.assign(new Error(code), {code}); };

/**
 * Existing Project/Session/Admission/Publication remain the authorities. This
 * reader never submits, resumes, claims, settles, retries or cancels a Run.
 * Body-bearing API values are reduced immediately to receipt identities and
 * booleans; none is passed to diagnoseRun or included in error output.
 */
export async function readRunDiagnostics({projectDir, runId, now = Date.now()} = {}) {
  if (typeof projectDir !== 'string' || typeof runId !== 'string' || !runId || !Number.isSafeInteger(now) || now < 0) fail('INVALID_DIAGNOSTIC_SELECTION');
  projectDir = resolve(projectDir);
  const {run} = await inspectResearchTask({projectDir, runId});
  const availability = {session: 'available', timeline: 'not-applicable', admission: 'not-applicable',
    delivery: 'not-applicable', publication: 'not-applicable', report: 'not-applicable'};
  if (!run) return diagnoseRun({runId, rootId: runId, mode: 'existing-project-readonly', events: [], availability});
  const actualRunId = run.runId, rootId = run.rootId;
  const checkpoint = {runId: actualRunId, rootId, status: run.status,
    ownerActive: typeof run.owner === 'string' && run.leaseUntil > now,
    rootUsage: {model: run.rootUsage.model, tool: run.rootUsage.tool}, snapshot: {
      phase: run.snapshot.phase, code: run.snapshot.code, gatewayOutcome: run.snapshot.gatewayOutcome,
      unknownEffects: (run.snapshot.unknownEffects ?? []).map(() => null),
      partialEffects: (run.snapshot.partialEffects ?? []).map(() => null),
      inFlight: run.snapshot.inFlight ? {name: run.snapshot.inFlight.name} : null,
    }};
  const readers = [
    ['timeline', async () => {
      if (typeof run.directory !== 'string' || dirname(resolve(run.directory)) !== resolve(projectDir, 'outputs')) fail('DIAGNOSTIC_TIMELINE_SCOPE');
      return (await readTimeline(run.directory)).entries;
    }],
    ['admission', async () => (await inspectResearchCapacity({projectDir, runId})).requests.filter(Boolean).map(ticket => ({
      ticketId: ticket.ticketId, runId: ticket.runId, rootId: ticket.rootId, state: ticket.state,
      modelOrdinal: ticket.modelOrdinal, fence: ticket.fence, createdAt: ticket.createdAt, updatedAt: ticket.updatedAt,
    }))],
    ['delivery', async () => {
      const value = await readResearchDelivery({projectDir, runId});
      return value.parts.map(part => ({runId: part.receipt.runId, rootId: part.receipt.rootId,
        callId: part.receipt.callId, ordinal: part.receipt.ordinal}));
    }],
    ['publication', async () => Boolean((await readResearchPublication({projectDir, runId})).publication)],
    ['report', async () => {
      if (!run.snapshot.host?.receipt && !run.snapshot.publication?.receipt) return null;
      await readResearchReport({projectDir, runId});
      return true;
    }],
  ];
  const results = await Promise.allSettled(readers.map(([, reader]) => reader()));
  const values = {};
  for (const [index, result] of results.entries()) {
    const [name] = readers[index];
    availability[name] = result.status === 'fulfilled' ? result.value === null ? 'not-applicable' : 'available' : 'unavailable';
    if (result.status === 'fulfilled') values[name] = result.value;
  }
  return diagnoseRun({runId: actualRunId, rootId, mode: 'existing-project-readonly', events: values.timeline ?? [],
    checkpoint, admissions: values.admission ?? [],
    delivery: {runId: actualRunId, rootId, parts: values.delivery ?? [], finalCommitted: values.publication === true,
      reportReadable: values.report === true}, availability});
}
