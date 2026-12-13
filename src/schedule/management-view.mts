// Read model for an already-authorized management surface. Its callers must
// enforce ownership before loading any of the three backing sources.
type Once = Readonly<{
  definition: { runId: string; schedule: { timeZone: string; scheduledInstant: string } };
  schedule: { state: string };
}>;
type History = readonly { date: string; status: string }[];
type Watch = Readonly<{
  id: string;
  enabled: boolean;
  localTime: string;
  timeZone: string;
  requiresReview?: boolean;
  digestEnabled?: boolean;
  digestConfirmed?: boolean;
  emailEnabled?: boolean;
  emailConfirmed?: boolean;
  history?: History;
}>;
type Digest = Readonly<{
  enabled: boolean;
  available: boolean;
  requiresConfirmation?: boolean;
  localTime?: string | null;
  history?: History;
}>;
export type ManagementSources = Readonly<{
  once: { items: readonly Once[] };
  watch?: { items?: readonly Watch[]; autorun?: boolean; timeZone: string; digest?: Digest } | null;
}>;
type Item = { id: string; timeZone: string } & (
  | {
      kind: 'once';
      state: string;
      scheduledAt: string;
      email: 'not-configured';
      capabilities: { cancel: boolean };
    }
  | ({ localTime: string; capabilities: { edit: boolean }; latest: ReturnType<typeof recent> } & (
      | {
          kind: 'daily-watch';
          state: 'paused' | 'needs-review' | 'enabled' | 'autorun-off';
          email: 'in-digest' | 'needs-confirmation' | 'off' | 'enabled';
        }
      | {
          kind: 'daily-digest';
          state: 'paused' | 'needs-review' | 'enabled' | 'delivery-unavailable';
          email: 'digest' | 'off';
        }
    ))
);

export function scheduleManagementView({ once, watch }: ManagementSources) {
  const items = once.items.map<Item>(({ definition, schedule }) => ({
    kind: 'once',
    id: definition.runId,
    state: schedule.state,
    timeZone: definition.schedule.timeZone,
    scheduledAt: definition.schedule.scheduledInstant,
    email: 'not-configured',
    capabilities: { cancel: schedule.state === 'confirmed' }
  }));
  for (const item of watch?.items ?? []) {
    items.push({
      kind: 'daily-watch',
      id: item.id,
      state: !item.enabled
        ? 'paused'
        : item.requiresReview
          ? 'needs-review'
          : watch?.autorun
            ? 'enabled'
            : 'autorun-off',
      localTime: item.localTime,
      timeZone: item.timeZone,
      email: item.digestEnabled
        ? item.digestConfirmed
          ? 'in-digest'
          : 'needs-confirmation'
        : !item.emailEnabled
          ? 'off'
          : item.emailConfirmed
            ? 'enabled'
            : 'needs-confirmation',
      capabilities: { edit: true },
      latest: recent(item.history)
    });
  }
  const digest = watch?.digest;
  if (watch && digest?.localTime != null) {
    items.push({
      kind: 'daily-digest',
      id: 'daily-digest',
      state: !digest.enabled
        ? 'paused'
        : digest.requiresConfirmation
          ? 'needs-review'
          : digest.available
            ? 'enabled'
            : 'delivery-unavailable',
      localTime: digest.localTime,
      timeZone: watch.timeZone,
      email: digest.enabled ? 'digest' : 'off',
      capabilities: { edit: digest.available === true },
      latest: recent(digest.history)
    });
  }
  return { schemaVersion: 'schedule-management-view@1' as const, items };
}

function recent(history: History | undefined) {
  const latest = history?.[0];
  return latest ? { date: latest.date, state: latest.status } : null;
}
