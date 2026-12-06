// This preload runs only in the disposable qualification process and its PG driver.
const fs = require('node:fs');
const { basename } = require('node:path');
const { fileURLToPath } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');
const threads = require('node:worker_threads');

if (threads.isMainThread) {
  const Worker = threads.Worker;
  threads.Worker = class extends Worker {
    constructor(file, options) {
      const isDriver =
        file instanceof URL && basename(fileURLToPath(file)) === 'postgres-client-worker.mjs';
      super(file, isDriver ? { ...options, execArgv: ['--require', __filename] } : options);
    }
  };
  syncBuiltinESMExports();
} else {
  const { Client } = require('pg');
  const query = Client.prototype.query;
  Client.prototype.query = async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    if (/^INSERT INTO publication_events\b/i.test(sql)) this.pendingPublicationCommit = true;
    if (sql === 'ROLLBACK') this.pendingPublicationCommit = false;
    if (sql === 'COMMIT' && this.pendingPublicationCommit) {
      this.pendingPublicationCommit = false;
      // The server completed COMMIT. Drop this client's acknowledgement before
      // the application's driver bridge receives it. A new connection supplies proof.
      fs.writeFileSync(process.env.OPEN_ETF_TEST_ACK_MARKER, 'committed', { flag: 'wx' });
      await this.end();
      throw Object.assign(new Error('Synthetic lost COMMIT acknowledgement'), { code: '08006' });
    }
    return result;
  };
}
