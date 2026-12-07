import { createHash } from 'node:crypto';
import pg from 'pg';

function failure(code) {
  return Object.assign(new Error(code), { code });
}

// This connection is dedicated to a single consumer and must not be routed
// through a transaction pool. No schema changes or new DB grants are required.
export async function acquirePostgresScheduledWorker({ connectionString, workspace }) {
  const key = createHash('sha256')
    .update('open-etf:daily-scheduler:v1:' + workspace)
    .digest();
  const ids = [key.readInt32BE(0), key.readInt32BE(4)];
  const client = new pg.Client({
    connectionString,
    application_name: 'open-etf-daily-fence',
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
    keepAlive: true
  });
  let active = true;
  const { promise: leadershipLost, resolve: signalLoss } = Promise.withResolvers();
  const lost = () => {
    if (!active) return;
    active = false;
    signalLoss();
  };
  client.on('error', lost);
  client.on('end', lost);
  let backend;
  let closing;
  const close = () => {
    active = false;
    return (closing ??= client.end().catch(() => {}));
  };
  const held = async () => {
    if (!active) return false;
    try {
      const { rows } = await client.query(
        `SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_locks
        WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
          AND pid = $3::integer AND objsubid = 2
          AND classid = (($1::bigint & 4294967295)::oid)
          AND objid = (($2::bigint & 4294967295)::oid)
        ) AS held`,
        [...ids, backend]
      );
      if (rows[0]?.held === true && active) return true;
    } catch {
      /* An uncertain session is no longer allowed to consume. */
    }
    lost();
    await close();
    return false;
  };
  try {
    await client.connect();
    const { rows } = await client.query(
      'SELECT pg_backend_pid() AS backend, pg_try_advisory_lock($1::integer,$2::integer) AS acquired',
      ids
    );
    if (rows[0]?.acquired !== true) throw failure('SCHEDULED_WORKER_ALREADY_RUNNING');
    backend = rows[0].backend;
    if (!(await held())) throw failure('SCHEDULED_WORKER_FENCE_UNAVAILABLE');
    return { held, close, leadershipLost };
  } catch (error) {
    await close();
    throw failure(
      error?.code === 'SCHEDULED_WORKER_ALREADY_RUNNING'
        ? error.code
        : 'SCHEDULED_WORKER_FENCE_UNAVAILABLE'
    );
  }
}
