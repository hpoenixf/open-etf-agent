import type { Pool } from 'pg';
import { createDeliveryStore } from '../../src/schedule-delivery/postgres.mts';
import type {
  Draft,
  Definition,
  Occurrence,
  Task,
  ReceiptEvent,
  ActionResult
} from '../../src/schedule-delivery/store-contracts.mts';

declare const pool: Pool;
declare const draft: Draft;
declare const definition: Definition;
declare const receipt: ReceiptEvent;
const store = createDeliveryStore({ pool, clock: Date.now });
const action: Promise<ActionResult> = store.applyAction(draft);
const task: Promise<Task | undefined> = store.task('owner', 'periodic');
const occurrence: Promise<Occurrence | null> = store.receipt('owner', receipt);
void [task, occurrence, action];
// @ts-expect-error an action needs a confirmed draft, not a preview's card
void store.applyAction(draft.card);
// @ts-expect-error rescheduling is tied to the expected task revision
void store.applyAction({ ...draft, card: { taskId: 'a', operation: 'reschedule', definition } });
// @ts-expect-error generation success must include the verified report
void store.settleGeneration('owner', 'once', 'token', { status: 'generated' });
// @ts-expect-error a transport return is not an asynchronous delivery receipt
void store.settleMail('owner', 'once', 'token', { status: 'delivered' });
// @ts-expect-error cancellation cannot assert a generated report
void store.settleNativeCancellation('owner', 'once', { status: 'generated' });
// @ts-expect-error a callback must bind the original occurrence and attempt
void store.receipt('owner', { eventId: 'e', status: 'accepted', receiptId: 'r' });
// @ts-expect-error prepare requires the scheduled instant and run
void store.settlePreparation('owner', 'once', 'token', { status: 'prepared' });
