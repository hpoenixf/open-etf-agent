import { createScheduleManagementReader } from '../../src/schedule-management-read.mjs';
import { scheduleManagementView } from '../../src/schedule-management-view.mjs';
import { previewScheduleDraft } from '../../src/schedule-draft.mjs';
import { confirmScheduledTask, runDueScheduledTasks } from '../../src/scheduled-tasks.mjs';

async function contracts(
  input: unknown,
  request: Request,
  task: Omit<Parameters<typeof confirmScheduledTask>[0], 'confirmOnce'>
) {
  const preview = previewScheduleDraft(input, { nowMs: 1, timeZone: 'UTC' });
  const off: false = preview.emailEnabled;
  if (preview.kind === 'once') {
    const timestamp: string = preview.scheduledAt;
    // @ts-expect-error a one-shot schedule is not a recurring local time
    void preview.localTime;
    void timestamp;
  }
  const reader = createScheduleManagementReader({
    resolveSession: () => ({ role: 'owner', workspaceId: 'sample' }),
    listOnce: async () => ({ items: [] }),
    listWatch: () => null
  });
  const result: Response | null = await reader(request);
  const view = scheduleManagementView({ once: { items: [] } });
  for (const item of view.items) {
    if (item.kind === 'once') {
      const cancellable: boolean = item.capabilities.cancel;
      // @ts-expect-error editing a pending or materialized occurrence is never advertised
      void item.capabilities.edit;
      void cancellable;
    }
    // @ts-expect-error source prompts are never part of a management response
    void item.question;
  }
  // @ts-expect-error scheduling requires a separate explicit true confirmation
  await confirmScheduledTask({ ...task, confirmOnce: false });
  // @ts-expect-error sweep limits are numbers, not flags
  await runDueScheduledTasks({ projectDir: 'local', limit: '16' });
  void [off, result];
}
void contracts;
