import {
  actionReminder,
  inspectReminderExecution,
  previewReminderWrite
} from './action-reminders.mjs';

// These domain rejections occur before the native transaction commits an effect.
// SQLite errors or interrupted dispatches have indeterminate outcomes.
const declined = new Set([
  'REMINDER_NOT_FOUND',
  'REMINDER_STALE_OCCURRENCE',
  'REMINDER_ALREADY_ACKNOWLEDGED',
  'REMINDER_NOT_DUE',
  'REMINDER_DUE_NOT_LATER',
  'REMINDER_UNSAFE_STORE',
  'REMINDER_CONFIRMATION_CONFLICT'
]);

export function reminderConfirmationAdapter(store) {
  return {
    id: 'reminder-write@1',
    preview({ command, options }) {
      return { operation: command, parameters: previewReminderWrite(command, options) };
    },
    execute({ revision, card: { operation, parameters } }) {
      return actionReminder({
        store,
        command: operation,
        options: parameters,
        confirmationRevision: revision
      });
    },
    lookup({ revision, card: { operation, parameters } }) {
      return inspectReminderExecution({ store, revision, command: operation, options: parameters });
    },
    rejectionCode(error) {
      return declined.has(error?.code) ? error.code : null;
    }
  };
}
