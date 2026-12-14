// @ts-check
import { createRuntime } from './runtime/driver.mts';

export const { run, submitRun, confirmScheduledRun, materializeScheduledRun } = createRuntime(
  async () => ({
    ...(await import('./research-control-policy.mjs')),
    finalizeFilingAnswer: async (input) =>
      (await import('./filing-answer-finalizer.mjs')).finalizeFilingAnswer(input)
  })
);
export {
  cancelRuntimeCheckpoint,
  projectModelReservation,
  validateGatewayOutcomeCheckpoint,
  validateRuntimeCheckpoint
} from './runtime/driver.mts';
