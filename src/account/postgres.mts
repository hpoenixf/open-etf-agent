import pg, { type Pool, type PoolClient } from 'pg';
import {
  accountModules,
  accountSettings,
  fail,
  privateRead,
  readAccountSecret
} from './auth-engine.mts';
import { canonicalAccountOrigin, type AccountAuth } from './site.mts';

export interface PostgresAccountDatabaseOptions {
  origin: string;
  secretFile: string;
  databaseUrlFile: string;
  storeId: string;
}
export interface PostgresProvisionOptions extends PostgresAccountDatabaseOptions {
  name: string;
  email: string;
  passwordFile: string;
}

const schema = 'open_etf_account';
const storeIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const safeCodes = new Set([
  'ACCOUNT_DATABASE_URL_INVALID',
  'ACCOUNT_PG_ROLE_REQUIRED',
  'ACCOUNT_PG_STORE_MISMATCH',
  'ACCOUNT_PG_STORE_ALREADY_EXISTS',
  'ACCOUNT_PG_SUBJECTS_REQUIRED',
  'ACCOUNT_MIGRATION_REQUIRED',
  'ACCOUNT_EMAIL_EXISTS',
  'ACCOUNT_PROVISION_FAILED'
]);

async function connect(options: PostgresAccountDatabaseOptions) {
  if (!storeIdPattern.test(options.storeId)) fail('ACCOUNT_PG_STORE_MISMATCH');
  const dsn = (await privateRead(options.databaseUrlFile, 2048)).trim();
  let client: URL;
  try {
    client = new URL(dsn);
  } catch {
    fail('ACCOUNT_DATABASE_URL_INVALID');
  }
  // No role/options override, service aliases, TLS downgrades or ambient PGHOST.
  const query = [...client.searchParams];
  const host = decodeURIComponent(client.hostname);
  const local = host.startsWith('/') || ['127.0.0.1', '[::1]'].includes(host);
  if (
    !['postgresql:', 'postgres:'].includes(client.protocol) ||
    !client.username ||
    !host ||
    client.pathname.length < 2 ||
    client.hash ||
    (query.length !== 0 &&
      (query.length !== 1 || query[0][0] !== 'sslmode' || query[0][1] !== 'verify-full')) ||
    (!local && query.length === 0)
  )
    fail('ACCOUNT_DATABASE_URL_INVALID');
  const pool = new pg.Pool({
    connectionString: dsn,
    options: '-c search_path=' + schema + ',pg_catalog',
    application_name: 'open-etf-account',
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 8000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 12000
  });
  pool.on('error', () => {}); // Request failures below use sanitized codes.
  return pool;
}

function knownOrUnavailable(e: unknown): never {
  const code = e && typeof e === 'object' && 'code' in e ? e.code : undefined;
  if (typeof code === 'string' && safeCodes.has(code)) throw e;
  fail('ACCOUNT_PG_UNAVAILABLE');
}

async function requireRole(db: Pool | PoolClient, migrate: boolean) {
  const { rows } = await db.query<{
    current_schema: string;
    elevated: boolean;
    owns: boolean;
    member_of_owner: boolean;
    can_create: boolean;
    workspace_access: boolean;
  }>(`
    SELECT pg_catalog.current_schema()::text, (
      r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR
      pg_catalog.has_database_privilege(current_user, current_database(), 'CREATE')
    ) AS elevated, r.oid = n.nspowner AS owns,
    pg_catalog.pg_has_role(r.oid, n.nspowner, 'MEMBER') AS member_of_owner,
    pg_catalog.has_schema_privilege(r.oid, n.oid, 'CREATE') AS can_create,
    EXISTS(SELECT 1 FROM pg_catalog.pg_namespace AS other
      WHERE other.nspname = 'open_etf_runtime' AND
      pg_catalog.has_schema_privilege(r.oid, other.oid, 'USAGE,CREATE')) AS workspace_access
    FROM pg_catalog.pg_roles AS r CROSS JOIN pg_catalog.pg_namespace AS n
    WHERE r.rolname = current_user AND n.nspname = 'open_etf_account'
  `);
  const role = rows[0];
  if (
    !role ||
    role.current_schema !== schema ||
    role.elevated ||
    role.workspace_access ||
    (migrate ? !role.owns || !role.can_create : role.member_of_owner || role.can_create)
  )
    fail('ACCOUNT_PG_ROLE_REQUIRED');
}

async function requireAccess(db: Pool, provision: boolean) {
  const {
    rows: [access]
  } = await db.query<{
    enroll: boolean;
    sessions: boolean;
    limit: boolean;
    writes_identity: boolean;
    writes_login: boolean;
  }>(`
    SELECT
      (has_table_privilege('open_etf_account."user"', 'INSERT') AND
       has_table_privilege('open_etf_account.account', 'INSERT')) AS enroll,
      (has_table_privilege('open_etf_account.session', 'SELECT') AND
       has_table_privilege('open_etf_account.session', 'INSERT') AND
       has_table_privilege('open_etf_account.session', 'DELETE')) AS sessions,
      (has_table_privilege('open_etf_account."rateLimit"', 'SELECT') AND
       has_table_privilege('open_etf_account."rateLimit"', 'INSERT') AND
       has_table_privilege('open_etf_account."rateLimit"', 'UPDATE')) AS limit,
      (has_table_privilege('open_etf_account."user"', 'INSERT,UPDATE,DELETE,TRUNCATE') OR
       has_table_privilege('open_etf_account.account', 'INSERT,UPDATE,DELETE,TRUNCATE')) AS writes_identity,
      (has_table_privilege('open_etf_account.session', 'INSERT,UPDATE,DELETE,TRUNCATE') OR
       has_table_privilege('open_etf_account."rateLimit"', 'INSERT,UPDATE,DELETE,TRUNCATE')) AS writes_login
  `);
  if (
    !access ||
    (provision
      ? !access.enroll || access.writes_login
      : !access.sessions || !access.limit || access.writes_identity)
  )
    fail('ACCOUNT_PG_ROLE_REQUIRED');
}

async function requireStore(db: Pool, storeId: string) {
  const metadata = await db.query<{
    store_id: string;
    schema_version: number;
    read_only: boolean;
  }>(`
    SELECT store_id::text, schema_version,
      NOT pg_catalog.has_table_privilege(current_user,
        'open_etf_account.account_store', 'INSERT,UPDATE,DELETE,TRUNCATE') AS read_only
    FROM open_etf_account.account_store
  `);
  if (
    metadata.rows.length !== 1 ||
    metadata.rows[0].store_id !== storeId ||
    metadata.rows[0].schema_version !== 1 ||
    !metadata.rows[0].read_only
  )
    fail('ACCOUNT_PG_STORE_MISMATCH');
}

// Explicit fresh bootstrapping only. Requires a dedicated, already-created,
// empty auth schema owned by a separate migration role. Never copies old rows.
export async function preparePostgresAccountDatabase(options: PostgresAccountDatabaseOptions) {
  const canonical = canonicalAccountOrigin(options.origin);
  const secret = await readAccountSecret(options.secretFile);
  const { getMigrations } = await accountModules();
  let db: Pool | undefined, tx: PoolClient | undefined;
  try {
    db = await connect(options);
    tx = await db.connect();
    await tx.query('BEGIN');
    await requireRole(tx, true);
    await tx.query('SELECT pg_catalog.pg_advisory_xact_lock(1742224137, 1)');
    const { rowCount } = await tx.query(`
      SELECT 1 FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n
        ON n.oid = c.relnamespace WHERE n.nspname = 'open_etf_account' LIMIT 1
    `);
    if (rowCount !== 0) fail('ACCOUNT_PG_STORE_ALREADY_EXISTS');
    const migration = await getMigrations(accountSettings(canonical, secret, db, false));
    if (
      migration.toBeCreated.length === 0 ||
      migration.toBeAdded.length ||
      migration.unsafeChanges?.length ||
      migration.schemaProblems?.length
    )
      fail('ACCOUNT_MIGRATION_REQUIRED');
    // Pinned Better Auth schema, never caller-supplied SQL. Its default runner
    // executes statements separately; compile once and apply inside this transaction.
    const sql = await migration.compileMigrations();
    await tx.query(sql);
    await tx.query(`
      CREATE TABLE open_etf_account.account_store (
        singleton boolean PRIMARY KEY CHECK (singleton),
        store_id uuid NOT NULL,
        schema_version integer NOT NULL CHECK (schema_version = 1)
      )
    `);
    await tx.query('INSERT INTO open_etf_account.account_store VALUES (true, $1, 1)', [
      options.storeId
    ]);
    await tx.query('COMMIT');
  } catch (e) {
    // No retry or rollback query on a connection with unknown COMMIT outcome.
    knownOrUnavailable(e);
  } finally {
    tx?.release(true);
    await db?.end().catch(() => {});
  }
}

async function open(options: PostgresAccountDatabaseOptions, provision: boolean) {
  const canonical = canonicalAccountOrigin(options.origin);
  const secret = await readAccountSecret(options.secretFile);
  const { betterAuth, getMigrations } = await accountModules();
  let db: Pool | undefined;
  try {
    db = await connect(options);
    await requireRole(db, false);
    await requireStore(db, options.storeId);
    await requireAccess(db, provision);
    const settings = accountSettings(canonical, secret, db, provision);
    const migration = await getMigrations(settings);
    if (
      migration.toBeCreated.length ||
      migration.toBeAdded.length ||
      migration.toBeAddedIndexes.length ||
      migration.unsafeChanges?.length ||
      migration.schemaProblems?.length
    )
      fail('ACCOUNT_MIGRATION_REQUIRED');
    return { db, auth: betterAuth(settings), canonical };
  } catch (e) {
    await db?.end().catch(() => {});
    knownOrUnavailable(e);
  }
}

export async function openPostgresBetterAuth(
  options: PostgresAccountDatabaseOptions,
  expectedSubjects?: readonly string[]
): Promise<AccountAuth & { close(): Promise<void> }> {
  const { db, auth } = await open(options, false);
  try {
    if (expectedSubjects !== undefined) {
      if (
        !Array.isArray(expectedSubjects) ||
        expectedSubjects.length < 1 ||
        expectedSubjects.length > 16 ||
        expectedSubjects.some((s) => typeof s !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(s)) ||
        new Set(expectedSubjects).size !== expectedSubjects.length
      )
        fail('ACCOUNT_PG_SUBJECTS_REQUIRED');
      const { rows } = await db.query<{ id: string }>(
        `SELECT u.id FROM open_etf_account."user" u WHERE u.id = ANY($1::text[]) AND EXISTS (
           SELECT 1 FROM open_etf_account.account a WHERE a."userId" = u.id
             AND a."providerId" = 'credential' AND a.password IS NOT NULL
         )`,
        [expectedSubjects]
      );
      if (rows.length !== expectedSubjects.length) fail('ACCOUNT_PG_SUBJECTS_REQUIRED');
    }
  } catch (e) {
    await db.end().catch(() => {});
    knownOrUnavailable(e);
  }
  return {
    handler: (request) => auth.handler(request),
    getSession: (headers) => auth.api.getSession({ headers }),
    close: () => db.end()
  };
}

// Operator-only, no listener or automatic sign-up. Persistence is independently
// read back: disabled auto sign-in may intentionally mask duplicate addresses.
export async function provisionPostgresOfflineAccount(options: PostgresProvisionOptions) {
  const { name, email, passwordFile } = options;
  const password = (await privateRead(passwordFile, 512)).replace(/\r?\n$/, '');
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 128 ||
    typeof email !== 'string' ||
    !email.trim() ||
    email.length > 254 ||
    password.length < 14 ||
    password.length > 128
  )
    fail('ACCOUNT_PROVISION_INVALID');
  const { db, auth, canonical } = await open(options, true);
  try {
    const normalized = email.trim().toLowerCase();
    const lookup = () =>
      db.query<{ id: string }>('SELECT id FROM open_etf_account."user" WHERE email = $1', [
        normalized
      ]);
    if ((await lookup()).rows.length !== 0) fail('ACCOUNT_EMAIL_EXISTS');
    const result = await auth.api.signUpEmail({
      body: { name, email: normalized, password },
      headers: new Headers({ origin: canonical.origin })
    });
    const persisted = (await lookup()).rows;
    if (!result?.user?.id || persisted.length !== 1 || persisted[0].id !== result.user.id)
      fail('ACCOUNT_PROVISION_FAILED');
    return { subject: persisted[0].id };
  } catch (e) {
    knownOrUnavailable(e);
  } finally {
    await db.end().catch(() => {});
  }
}
