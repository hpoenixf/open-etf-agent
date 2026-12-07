// Read model for an already-authorized management surface. Its callers must
// enforce ownership before loading any of the three backing sources.
export function scheduleManagementView({ once, watch }) {
  const items = once.items.map(({ definition, schedule }) => ({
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
          : watch.autorun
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
  if (digest?.localTime != null) {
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
  return { schemaVersion: 'schedule-management-view@1', items };
}

function recent(history) {
  const latest = history?.[0];
  return latest ? { date: latest.date, state: latest.status } : null;
}
