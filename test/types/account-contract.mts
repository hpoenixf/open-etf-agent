import type {
  AccountAuth,
  AccountSiteOptions,
  AccountWorkspace,
  startAccountSite
} from '../../src/account/site.mts';
import type {
  PostgresAccountDatabaseOptions,
  openPostgresBetterAuth,
  provisionPostgresOfflineAccount
} from '../../src/account/postgres.mts';

declare const session: Awaited<ReturnType<typeof openPostgresBetterAuth>>;
declare const paths: PostgresAccountDatabaseOptions;
declare const serve: typeof startAccountSite;
declare const provision: typeof provisionPostgresOfflineAccount;
const adapter: AccountAuth = session;
declare const preparedWorkspaces: ReadonlyMap<string, AccountWorkspace>;
const site: AccountSiteOptions = { origin: paths.origin, auth: adapter, preparedWorkspaces };
void serve(site);
void session.close();
// @ts-expect-error The live listener cannot enable offline account provisioning.
void serve({ ...site, allowOfflineSignup: true });
// @ts-expect-error A server cannot bind without an authentication boundary.
void serve({ origin: paths.origin, preparedWorkspaces });
// @ts-expect-error Missing prepared Workspace bindings cannot cause local creation.
void serve({ origin: paths.origin, auth: adapter });
// @ts-expect-error Account persistence has no SQLite state-directory option.
const legacy: PostgresAccountDatabaseOptions = { ...paths, stateDir: 'legacy' };
void legacy;
// @ts-expect-error The provisioning path takes a private file, not a password string.
void provision({ ...paths, name: 'fixture', email: 'fixture@example.test', password: 'synthetic' });
const invalidAuth: AccountAuth = {
  handler: adapter.handler,
  // @ts-expect-error A session identity is a string subject, not a number.
  getSession: async () => ({ user: { id: 1 } })
};
void invalidAuth;
