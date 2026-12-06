// Runtime SQL uses numbered, bound parameters. The SQLite offline owner keeps
// its own file recovery, schema checks and transaction boundaries.
export function localRows(database) {
  const values = (params) =>
    params.length
      ? [Object.fromEntries(params.map((value, index) => ['$' + (index + 1), value]))]
      : [];
  return {
    dialect: 'local',
    get profileVersion() {
      return database.prepare('PRAGMA user_version').get().user_version;
    },
    row(sql, ...params) {
      return database.prepare(sql).get(...values(params));
    },
    rows(sql, ...params) {
      return database.prepare(sql).all(...values(params));
    },
    scan(sql, ...params) {
      return database.prepare(sql).iterate(...values(params));
    },
    change(sql, ...params) {
      return database.prepare(sql).run(...values(params)).changes;
    },
    hasTable(name) {
      return Boolean(
        database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
      );
    },
    exec(sql) {
      return database.exec(sql);
    },
    close() {
      database.close();
    }
  };
}
