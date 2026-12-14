import { previewReminderWrite, actionReminder } from '../../src/actions/reminders.mts';
import { reminderConfirmationAdapter } from '../../src/actions/reminder-confirmation.mts';
import { openOnceScheduleActions } from '../../src/actions/schedule-confirmation.mts';

async function contracts(store: string) {
  const adapter = reminderConfirmationAdapter(store);
  const card = adapter.preview({
    command: 'defer',
    options: { occurrence: '1', id: 'item', due: '2037-01-01T00:00:00Z' }
  });
  const receipt = await adapter.lookup({ revision: 'rev', card });
  if (receipt) {
    const state: 'pending' | 'displayed' | 'acknowledged' = receipt.result.state;
    // @ts-expect-error occurrence is normalized to an integer
    const count: string = receipt.result.occurrence;
    void [state, count];
  }
  // @ts-expect-error lookup must be bound to a specific confirmation
  await adapter.lookup({ card });
  // @ts-expect-error authority to execute reminders is separate from their preview
  await actionReminder({ command: 'list', options: {} });
  // @ts-expect-error due accepts a timestamp, not a numeric delay
  previewReminderWrite('add', { due: 30 });
  type Host = Parameters<typeof openOnceScheduleActions>[0];
  const accept: Host['confirmOnce'] = async ({ confirmOnce, schedule }) => {
    const confirmed: true = confirmOnce;
    // @ts-expect-error a native occurrence cannot select an email recipient
    void schedule.recipient;
    return confirmed;
  };
  void accept;
}
void contracts;
