import {
  createSharedAdmission,
  readPostgresAdmissionGroup,
  projectSettledModelRejection
} from '../../src/admission/owner.mts';
import type { PostgresBinding } from '../../src/postgres/owner-scope.mts';
import type {
  CapacityRow,
  TicketView,
  Acknowledgements,
  ExpiryStop,
  ReleaseEvent
} from '../../src/admission/contracts.mts';
import { readRow, type Steps } from '../../src/admission/effects.mts';

declare const postgres: PostgresBinding;
declare const error: unknown;
declare const stop: ExpiryStop;
declare const release: ReleaseEvent;
const capacity: Promise<CapacityRow> = readPostgresAdmissionGroup(postgres, 'route', 8, 5);
const owner = await createSharedAdmission({ postgres, routeId: 'route', readOnly: true });
const ticket: TicketView | null = await owner.inspectReservation({
  rootId: 'run',
  modelOrdinal: 1
});
const row: Steps<{ ticket_id: string } | undefined> = readRow<{ ticket_id: string }>(
  'SELECT ticket_id FROM expiry_stops'
);
void [capacity, ticket, row, projectSettledModelRejection(error)];
void createSharedAdmission({
  routeId: 'route',
  // @ts-expect-error an authenticated binding requires the namespace
  postgres: { workspace: 'sample', connectionString: 'fixture' }
});
// @ts-expect-error a root alone cannot identify the model reservation
void owner.inspectReservation({ rootId: 'run' });
// @ts-expect-error a stop is not a release receipt
const unsupportedRelease: ReleaseEvent = stop;
void unsupportedRelease;
// @ts-expect-error an unknown remote outcome cannot be treated as a confirmed refund
release.refund = true;
// @ts-expect-error no local release can permit replay
const forbidden: Acknowledgements = { preserveUnknown: true, noRefund: true, noReplay: false };
void forbidden;
// @ts-expect-error the adapter must return the projected ticket row, not a commit receipt
row.return?.({ commit: true });
