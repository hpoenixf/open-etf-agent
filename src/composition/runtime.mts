import { createRuntime } from '../runtime/driver.mts';

export const { run, submitRun, confirmScheduledRun, materializeScheduledRun } = createRuntime(
  async () => ({
    ...(await import('../research-project/control-policy.mts')),
    finalizeFilingAnswer: async (input) =>
      (await import('../research-project/filing-answer-finalizer.mts')).finalizeFilingAnswer(input)
  })
);
export {
  cancelRuntimeCheckpoint,
  projectModelReservation,
  validateGatewayOutcomeCheckpoint,
  validateRuntimeCheckpoint
} from '../runtime/driver.mts';
