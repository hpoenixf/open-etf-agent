import { join } from 'node:path';
import { z } from 'zod';
import { readPrivatePortfolioJson } from './statement.mts';
import { interests, identity, researchScope, type FundKey } from './interests.mts';
import { reviewBoard } from './review-board.mts';
import { readGrant } from './workspace-query.mts';

const publication = z.strictObject({
  projectId: z.uuid(),
  expiresAt: z.int(),
  allowed: z.array(z.string()),
  sources: z.record(z.string(), z.unknown()),
  boards: z.array(z.object({ version: z.string(), asOf: z.iso.date() }).passthrough())
});
const view = z.strictObject({ action: z.literal('view'), version: z.string().optional() });
export async function workspacePanel(
  projectDir: string,
  projectId: string,
  input: unknown,
  now = Date.now()
) {
  const list = interests(join(projectDir, 'portfolio-interests'), projectId);
  const request = view.safeParse(input);
  if (!request.success) list.change(input);
  let holdings: FundKey[] = [];
  let unresolved: number | null = null;
  try {
    const data = await readGrant(projectDir, projectId, now);
    const codes = new Set(
      data.versions[0]?.input.accounts.flatMap((a) => a.positions.map((p) => p.fundCode)) ?? []
    );
    const keys = data.identities.map((f) => identity.parse(f));
    holdings = keys.filter(
      (f) => codes.has(f.code) && keys.filter((k) => k.code === f.code).length === 1
    );
    unresolved = codes.size - holdings.length;
  } catch {
    /* No grant never implies a zero portfolio. */
  }
  const scope = researchScope(holdings, list.list());
  const base = { scope, unresolved };
  try {
    const data = publication.parse(
      await readPrivatePortfolioJson(join(projectDir, '..', 'review-' + projectId + '.json'))
    );
    if (data.projectId !== projectId || data.expiresAt <= now) return base;
    const allowed = new Set(data.allowed);
    const host = {
      authorize: (id: string) => allowed.has(id) && Object.hasOwn(data.sources, id),
      read: (id: string) => data.sources[id]
    };
    const boards = data.boards
      .filter((b) => allowed.has(b.version) && reviewBoard(b, host).total > 0)
      .sort((a, b) => b.asOf.localeCompare(a.asOf));
    const selected =
      request.success && request.data.version
        ? boards.find((b) => b.version === request.data.version)
        : boards[0];
    if (!selected) return base;
    const board = reviewBoard(selected, host);
    if (!board.total) return base;
    return { ...base, board, versions: boards.map((b) => ({ version: b.version, asOf: b.asOf })) };
  } catch {
    return base;
  }
}
