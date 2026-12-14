import { validateInteractionCheckpoint } from '../human/interaction.mts';
import { validateResponseCheckpoint } from '../human/response.mts';
import { validateControlObservations } from '../runtime/run-control.mts';
import {
  cancelRuntimeCheckpoint,
  validateGatewayOutcomeCheckpoint
} from '../runtime/checkpoint-effects.mts';
import type { CancelledRuntimeCheckpoint } from '../runtime/checkpoint-effects.mts';

const phases = new Set<unknown>([
  'ready',
  'working-input',
  'model-reserved',
  'proposal-sealed',
  'tool-dispatched',
  'result-committed',
  'result-consumed',
  'terminal'
]);
const terminalStatuses = new Set<unknown>(['completed', 'failed', 'cancelled']);
const advisoryMilestones = new Set<unknown>([20, 50, 80]);
const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};

type RecordView = {
  readonly evidenceAdvisoryDelivered?: unknown;
  readonly schemaVersion?: unknown;
  readonly status?: unknown;
  readonly phase?: unknown;
};

// Check the shape before the Session codec serializes a checkpoint. This does
// not claim ownership of a Run or write facts; those remain in Session.
export function validateSessionCheckpoint(
  input: unknown,
  {
    terminal,
    ordinary,
    interaction
  }: {
    terminal: boolean;
    ordinary: boolean;
    interaction: boolean;
  }
): void {
  const value = input as RecordView | null | undefined;
  if (
    value?.evidenceAdvisoryDelivered !== undefined &&
    !advisoryMilestones.has(value.evidenceAdvisoryDelivered)
  )
    fail('INVALID_RESEARCH_ADVISORY');
  if (interaction) validateInteractionCheckpoint(value);
  else validateResponseCheckpoint(value, ordinary);
  validateGatewayOutcomeCheckpoint(value);
  validateControlObservations(value);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.schemaVersion !== 'runtime-checkpoint@1' ||
    !(phases.has(value.phase) || (ordinary && value.phase === 'awaiting-response')) ||
    (terminal
      ? value.phase !== 'terminal' || !terminalStatuses.has(value.status)
      : value.phase === 'terminal')
  )
    fail('INVALID_CHECKPOINT');
}

type CancellationCodec = {
  readonly parse: (bytes: string, maximum: number) => unknown;
  readonly encode: (checkpoint: CancelledRuntimeCheckpoint, terminal: true) => string;
  readonly maximumBytes: number;
};

// Root (sync and async) and Child use the same bounded parse, transition and
// encode. The existing Session encoder still validates the profile and bytes.
export function createCancelledCheckpointEncoder({
  parse,
  encode,
  maximumBytes
}: CancellationCodec): (snapshot: string) => string {
  return (snapshot) => encode(cancelRuntimeCheckpoint(parse(snapshot, maximumBytes)), true);
}
