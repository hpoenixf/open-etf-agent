type HookFailure = {
  phase: 'after' | 'failure';
  code: 'HOOK_OBSERVATION_FAILED';
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function diagnosticToolIdentity(value: unknown): { name: string } | undefined {
  if (record(value) && typeof value.name === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value.name))
    return { name: value.name };
}

export function diagnosticHookFailures(value: unknown): HookFailure[] {
  if (!Array.isArray(value)) return [];
  const stages = new Set<HookFailure['phase']>();
  for (const item of value) {
    if (record(item) && (item.phase === 'after' || item.phase === 'failure'))
      stages.add(item.phase);
    if (stages.size === 2) break;
  }
  return [...stages].map((phase) => ({ phase, code: 'HOOK_OBSERVATION_FAILED' }));
}
