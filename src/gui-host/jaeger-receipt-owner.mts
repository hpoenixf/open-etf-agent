import { createHmac } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectResearchProject, readProjectJson } from '../research-project/project.mts';
import { projectPostgres } from '../research-project/persistence.mts';
import { verifyPostgresRuntime } from '../postgres/async-transaction.mts';
import { jaegerReceiptTables } from '../postgres/schema.mts';
import { publishImmutable, safeDirectory } from '../storage/files.mts';
import { createPostgresJaegerReceipts } from './jaeger-receipts-postgres.mts';
import type { TraceSettlement } from './jaeger-receipt-contract.mts';

const marker = 'jaeger-postgres-selected.json';
const legacy = 'jaeger-export';
const failure = (code: string) => Object.assign(new Error(code), { code });
const errorCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? e.code : undefined);
const exists = (p: string) =>
  lstat(p).then(
    () => true,
    (e: unknown) => {
      if (errorCode(e) === 'ENOENT') return false;
      throw e;
    }
  );
type Identity = { salt: string; environment?: string };
type Owner = Awaited<ReturnType<typeof inspectResearchProject>>;
const selector = (owner: Owner) => ({
  schemaVersion: 'jaeger-postgres-selected@1',
  projectId: owner.projectId
});
const identityOf = (settings: Identity) => {
  if (
    !/^trace-[A-Za-z0-9_-]{32,194}$/.test(settings.salt) ||
    (settings.environment !== undefined && !['stage', 'production'].includes(settings.environment))
  )
    throw failure('JAEGER_RECEIPT_IDENTITY_CONFIG');
  return createHmac('sha256', settings.salt)
    .update(JSON.stringify(['jaeger-receipt-identity@1', settings.environment ?? null]))
    .digest('hex');
};
async function project(dir: string) {
  dir = await safeDirectory(dir);
  // Not even an empty/symlinked legacy receipt directory proves a safe cutover.
  // Never inspect the contents and never silently choose it on a PG target.
  if (await exists(join(dir, legacy))) throw failure('JAEGER_RECEIPT_LEGACY_HELD');
  const owner = await inspectResearchProject({ projectDir: dir });
  const db = projectPostgres(owner);
  if (!db) throw failure('JAEGER_RECEIPT_POSTGRES_PROJECT_REQUIRED');
  return { dir, owner, db };
}
async function checkMarker(dir: string, owner: Owner) {
  const read: unknown = await readProjectJson(join(dir, marker), 512);
  if (
    !read ||
    typeof read !== 'object' ||
    Object.keys(read).length !== 2 ||
    !('schemaVersion' in read) ||
    read.schemaVersion !== selector(owner).schemaVersion ||
    !('projectId' in read) ||
    read.projectId !== owner.projectId
  )
    throw failure('JAEGER_RECEIPT_SELECTION_REQUIRED');
}

// Trusted offline setup port, before any Workspace or Worker is started. The
// selection marker contains no trace state and binds the prepared PG receipt
// owner to this project. Runtime never initializes an empty ledger.
export async function provisionFreshPostgresJaeger(
  projectDir: string,
  settings: Identity,
  now: () => number = Date.now
) {
  const identity = identityOf(settings);
  const { dir, owner, db } = await project(projectDir);
  const allowed = new Set([
    '.gitignore',
    'project-init.json',
    'project.json',
    'admission-owners',
    'tasks',
    marker
  ]);
  if (
    (await readdir(dir)).some((name) => !allowed.has(name)) ||
    (await readdir(await safeDirectory(join(dir, 'tasks')))).length
  )
    throw failure('JAEGER_RECEIPT_FRESH_PROJECT_REQUIRED');
  await verifyPostgresRuntime(db.connectionString, jaegerReceiptTables);
  try {
    await publishImmutable(dir, marker, Buffer.from(JSON.stringify(selector(owner)) + '\n'));
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
  await checkMarker(dir, owner);
  await createPostgresJaegerReceipts({ ...db, identity }, now).initializeFresh();
}

export function createJaegerReceiptOwner(settings: Identity, now: () => number) {
  const identity = identityOf(settings);
  const selected = async (dir: string) => {
    const { dir: root, owner, db } = await project(dir);
    await checkMarker(root, owner);
    return createPostgresJaegerReceipts({ ...db, identity }, now);
  };
  return {
    async begin(dir: string, traceId: string, admittedAt: number) {
      return (await selected(dir)).begin(traceId, admittedAt);
    },
    async settle(dir: string, traceId: string, state: TraceSettlement) {
      await (await selected(dir)).settle(traceId, state);
    },
    async sweep(dir: string) {
      await (await selected(dir)).sweep();
    }
  };
}
