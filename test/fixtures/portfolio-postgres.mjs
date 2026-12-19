// Disposable loopback-only native PostgreSQL; never reuse a developer's database URL.
import { before, after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import pg from 'pg';

export function portfolioPostgresFixture() {
  let root, bin, started, admin;
  const key = 'OPEN_ETF_AGENT_PORTFOLIO_DATABASE_URL';
  const original = process.env[key];
  const command = (name, args) =>
    execFileSync(join(bin, name), args, {
      encoding: 'utf8',
      timeout: 20000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  before(async () => {
    bin =
      process.env.OPEN_ETF_TEST_PG_BIN ||
      execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim();
    if (!isAbsolute(bin))
      throw Error('Set OPEN_ETF_TEST_PG_BIN to native PostgreSQL server binaries');
    root = await mkdtemp(join(tmpdir(), 'fundlix-portfolio-pg-'));
    const reserve = createServer();
    reserve.listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const port = reserve.address().port;
    await new Promise((done) => reserve.close(done));
    const adminPassword = randomBytes(24).toString('hex'),
      runtimePassword = randomBytes(24).toString('hex');
    const cluster = join(root, 'cluster'),
      pw = join(root, 'initial-password');
    await writeFile(pw, adminPassword + '\n', { mode: 0o600 });
    command('initdb', [
      '-D',
      cluster,
      '--auth-local=reject',
      '--auth-host=scram-sha-256',
      '--pwfile=' + pw,
      '-U',
      'synthetic_admin',
      '--no-locale',
      '--encoding=UTF8'
    ]);
    command('pg_ctl', [
      '-D',
      cluster,
      '-l',
      join(root, 'postgres.log'),
      '-o',
      "-h 127.0.0.1 -k '' -p " + port,
      '-w',
      'start'
    ]);
    started = true;
    admin = new pg.Client({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'synthetic_admin',
      password: adminPassword
    });
    await admin.connect();
    await admin.query(
      "CREATE ROLE portfolio_test_runtime LOGIN PASSWORD '" + runtimePassword + "'"
    );
    const schema = await readFile(
      new URL('../../scripts/deploy/postgres-local-portfolio.sql', import.meta.url),
      'utf8'
    );
    await admin.query(schema.replaceAll(':"portfolio_role"', '"portfolio_test_runtime"'));
    process.env[key] =
      'postgresql://portfolio_test_runtime:' + runtimePassword + '@127.0.0.1:' + port + '/postgres';
  });
  after(async () => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
    try {
      await admin?.end();
    } finally {
      try {
        if (started)
          command('pg_ctl', ['-D', join(root, 'cluster'), '-m', 'immediate', '-w', 'stop']);
      } finally {
        if (root) await rm(root, { recursive: true, force: true });
      }
    }
  });
  return () => admin;
}
