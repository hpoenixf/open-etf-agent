import { actionReminder, inspectReminderExecution, previewReminderWrite } from './reminders.mts';

// These domain rejections occur before the native transaction commits an effect.
// Connection errors or interrupted dispatches have indeterminate outcomes.
const declined = new Set([
  'REMINDER_NOT_FOUND',
  'REMINDER_STALE_OCCURRENCE',
  'REMINDER_ALREADY_ACKNOWLEDGED',
  'REMINDER_NOT_DUE',
  'REMINDER_DUE_NOT_LATER',
  'REMINDER_UNSAFE_STORE',
  'REMINDER_POSTGRES_REQUIRED',
  'REMINDER_POSTGRES_SCOPE',
  'REMINDER_LEGACY_STORE_UNSUPPORTED',
  'REMINDER_CONFIRMATION_CONFLICT'
]);

type Intent = { command: string; options: Parameters<typeof previewReminderWrite>[1] };
type Draft = {
  revision: string;
  card: { operation: string; parameters: ReturnType<typeof previewReminderWrite> };
};
export function reminderConfirmationAdapter(store: string) {
  return {
    id: 'reminder-write@2',
    preview({ command, options }: Intent) {
      return { operation: command, parameters: previewReminderWrite(command, options) };
    },
    execute({ revision, card: { operation, parameters } }: Draft) {
      return actionReminder({
        store,
        command: operation,
        options: parameters,
        confirmationRevision: revision
      });
    },
    lookup({ revision, card: { operation, parameters } }: Draft) {
      return inspectReminderExecution({ store, revision, command: operation, options: parameters });
    },
    rejectionCode(error: unknown) {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'string' && declined.has(code) ? code : null;
    }
  };
}
