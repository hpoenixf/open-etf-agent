import { createScheduleConfirmHandler } from '../../src/schedule/confirm-http.mts';
import { createOnceScheduleConfirmer } from '../../src/schedule/draft-confirm.mts';
import { createNativeOnceSchedulePort } from '../../src/schedule/once-native.mts';
import { previewScheduleDraft } from '../../src/schedule/draft.mts';
import { openOnceScheduleActions } from '../../src/actions/schedule-confirmation.mts';

async function contracts(request: Request, directory: string) {
  const session = { workspaceId: 'example', role: 'owner' };
  const confirmOnce = createNativeOnceSchedulePort({
    resolveProject: ({ workspaceId, draftId, conversationId, schedule }) => {
      const identity: string = [workspaceId, conversationId, draftId, schedule.scheduleId].join(
        ':'
      );
      void identity;
      return { projectDir: directory, sourceManifestSha256: 'sample' };
    }
  });
  const maxLatenessMs = 1000;
  const confirm = createOnceScheduleConfirmer({
    confirmOnce,
    maxLatenessMs,
    readDraft: async () => null
  });
  const handler = createScheduleConfirmHandler({
    trustedOrigin: 'https://example.test',
    resolveSession: () => session,
    confirm
  });
  const response: Response | null = await handler(request);
  const actions = openOnceScheduleActions({
    directory,
    session,
    conversationId: 'sample',
    timeZone: 'UTC',
    maxLatenessMs,
    previewScheduleDraft,
    createOnceScheduleConfirmer,
    confirmOnce
  });
  type Intent = Parameters<typeof confirmOnce>[0];
  function check(intent: Intent) {
    // @ts-expect-error a native port must be called with explicit confirmation
    void confirmOnce({ ...intent, confirmOnce: false });
    // @ts-expect-error confirmation cannot set a delivery address
    void confirmOnce({ ...intent, recipient: 'not-an-option' });
  }
  void [response, actions, check];
}
void contracts;
