-- Additive capability for PostgreSQL-backed owner Workspaces. Run as the migration
-- owner, not the runtime login. No SQL from legacy SQLite files is executed.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
DO $migration$
BEGIN
  IF (SELECT count(*) FROM open_etf_runtime.schema_version) <> 1 OR
     (SELECT min(version) FROM open_etf_runtime.schema_version) <> 1 THEN
    RAISE EXCEPTION 'Unsupported runtime schema';
  END IF;
END;
$migration$;

-- An absent receipt is not permission to treat an existing project as empty.
CREATE TABLE open_etf_runtime.daily_binding (
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key(),
  origin text NOT NULL CHECK (origin IN ('fresh','verified-empty') OR origin ~ '^[0-9a-f]{64}$')
);
CREATE TABLE open_etf_runtime.daily_watch (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key() REFERENCES open_etf_runtime.daily_binding(scope),
  id text NOT NULL CHECK(id ~ '^w[0-9a-f]{24}$'),
  position bigint NOT NULL CHECK(position > 0),
  question text NOT NULL CHECK(octet_length(question) BETWEEN 1 AND 12000),
  local_time text NOT NULL CHECK(local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  enabled integer NOT NULL CHECK(enabled IN (0,1)),
  after_ms bigint NOT NULL, email_enabled integer NOT NULL CHECK(email_enabled IN (0,1)),
  email_version text, config_version text, question_revision integer NOT NULL CHECK(question_revision > 0),
  email_confirmed_at_ms bigint, digest_version text,
  PRIMARY KEY(scope,id), UNIQUE(scope,position)
);
CREATE TABLE open_etf_runtime.daily_occurrence (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  watch_id text NOT NULL, day text NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  instant bigint NOT NULL, question text NOT NULL, conversation_id text NOT NULL, message_id text NOT NULL,
  run_id text, question_revision integer, baseline text,
  status text NOT NULL CHECK(status IN ('claimed','submitted','completed','failed','cancelled','unknown')),
  email_state text NOT NULL CHECK(email_state IN ('off','pending','accepted','not-dispatched','unknown','unavailable')),
  email_version text, imported boolean NOT NULL DEFAULT false, PRIMARY KEY(scope,watch_id,day),
  FOREIGN KEY(scope,watch_id) REFERENCES open_etf_runtime.daily_watch(scope,id)
);
CREATE TABLE open_etf_runtime.daily_digest_config (
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key() REFERENCES open_etf_runtime.daily_binding(scope),
  id integer NOT NULL CHECK(id=1), local_time text NOT NULL CHECK(local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  enabled integer NOT NULL CHECK(enabled IN (0,1)), after_ms bigint NOT NULL, recipient_version text
);
CREATE TABLE open_etf_runtime.daily_digest_day (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key() REFERENCES open_etf_runtime.daily_binding(scope),
  day text NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'), instant bigint NOT NULL,
  status text NOT NULL CHECK(status IN ('claimed','accepted','not-dispatched','unknown','unavailable','empty')),
  recipient_version text NOT NULL, rows_json text NOT NULL, imported boolean NOT NULL DEFAULT false, PRIMARY KEY(scope,day)
);
DO $migration$
DECLARE target regclass;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'open_etf_runtime.daily_binding'::regclass, 'open_etf_runtime.daily_watch'::regclass,
    'open_etf_runtime.daily_occurrence'::regclass, 'open_etf_runtime.daily_digest_config'::regclass,
    'open_etf_runtime.daily_digest_day'::regclass
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('CREATE POLICY owner_scope ON %s USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key())', target);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC',target);
  END LOOP;
END;
$migration$;
GRANT SELECT, INSERT ON open_etf_runtime.daily_binding TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE ON open_etf_runtime.daily_watch, open_etf_runtime.daily_occurrence,
  open_etf_runtime.daily_digest_config, open_etf_runtime.daily_digest_day TO :"runtime_role";
COMMIT;
