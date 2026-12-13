import {
  normalizeWebAcquisitionPlan,
  validateWebTransportRecord,
  validateWebAcquisitionTerminal
} from '../../src/web-acquisition-records.mjs';
import { inspectWebAcquisition, acquireProjectWebSources } from '../../src/web-acquisition.mjs';
declare const wire: unknown;
const plan = normalizeWebAcquisitionPlan(wire);
const observation = validateWebTransportRecord(wire, plan);
const terminal = validateWebAcquisitionTerminal(wire, plan);
if (observation.schemaVersion === 'web-fetch-observation@2') {
  const bytes: number = observation.receivedBytes;
  void bytes;
}
if (terminal.status === 'failed' && !terminal.dispatchOutcomeKnown) {
  const unresolved: null = terminal.unknownRequests;
  void unresolved;
}
const key = { projectDir: 'project', acquisitionId: 'request' };
const inspected = await inspectWebAcquisition(key);
if (inspected.status === 'succeeded') {
  const manifest: string = inspected.manifestSha256;
  void manifest;
}
// @ts-expect-error implicit approval is not a permitted request
await acquireProjectWebSources({ ...key, urls: [] });
// @ts-expect-error an unknown outcome cannot be automatically dispatched again
const retry: true = inspected.automaticReplayAllowed;
void retry;
