// Agenda metadata only. No title, report, evidence text or calls cross this contract.
export const FOLLOW_UP_ID = /^fu-[a-f0-9]{48}$/;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function shape(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'dueAt,id,revision'
  );
}
export function followUpInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return false;
  const date = new Date(value);
  return !Number.isNaN(+date) && date.toISOString() === value;
}
export type DueFollowUp = { id: string; revision: number; dueAt: string };
export function validateDueFollowUps(value: unknown): DueFollowUp[] {
  if (!Array.isArray(value) || value.length > 8) return fail('FOLLOW_UP_DAILY_INVALID');
  const seen = new Set<string>();
  return value.map((row: unknown) => {
    if (
      !shape(row) ||
      typeof row.id !== 'string' ||
      row.id.length !== 51 ||
      !FOLLOW_UP_ID.test(row.id) ||
      typeof row.revision !== 'number' ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 1 ||
      row.revision > 1000 ||
      !followUpInstant(row.dueAt) ||
      seen.has(row.id)
    )
      return fail('FOLLOW_UP_DAILY_INVALID');
    seen.add(row.id);
    return { id: row.id, revision: row.revision, dueAt: row.dueAt };
  });
}
