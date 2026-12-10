-- Add once as the migration owner after postgres-runtime.sql. Both GUI roles
-- require the same four scoped tables. The application cannot install them.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
CREATE TABLE open_etf_runtime.watch (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  rowid bigint GENERATED ALWAYS AS IDENTITY,
  id text NOT NULL, question text NOT NULL, local_time text NOT NULL,
  enabled int NOT NULL CHECK(enabled IN (0,1)), after_ms bigint NOT NULL,
  email_enabled int NOT NULL CHECK(email_enabled IN (0,1)), email_version text,
  config_version text, question_revision int NOT NULL DEFAULT 1,
  email_confirmed_at_ms bigint, digest_version text,
  PRIMARY KEY (scope,id)
);
CREATE TABLE open_etf_runtime.occurrence (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  watch_id text NOT NULL, day text NOT NULL, instant bigint NOT NULL, question text NOT NULL,
  conversation_id text NOT NULL, message_id text NOT NULL, run_id text, status text NOT NULL,
  email_state text NOT NULL, email_version text, question_revision int, baseline text,
  PRIMARY KEY (scope,watch_id,day),
  FOREIGN KEY (scope,watch_id) REFERENCES open_etf_runtime.watch(scope,id)
);
CREATE TABLE open_etf_runtime.digest_config (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  id int NOT NULL CHECK(id=1), local_time text NOT NULL, enabled int NOT NULL CHECK(enabled IN (0,1)),
  after_ms bigint NOT NULL, recipient_version text, PRIMARY KEY (scope,id)
);
CREATE TABLE open_etf_runtime.digest_day (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  day text NOT NULL, instant bigint NOT NULL, status text NOT NULL,
  recipient_version text NOT NULL, rows_json text NOT NULL, PRIMARY KEY (scope,day)
);
DO $migration$
DECLARE target regclass;
BEGIN
  FOREACH target IN ARRAY ARRAY['open_etf_runtime.watch'::regclass,
    'open_etf_runtime.occurrence'::regclass,'open_etf_runtime.digest_config'::regclass,
    'open_etf_runtime.digest_day'::regclass]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('CREATE POLICY owner_scope ON %s USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key())', target);
  END LOOP;
END;
$migration$;
GRANT SELECT, INSERT, UPDATE ON open_etf_runtime.watch, open_etf_runtime.occurrence,
  open_etf_runtime.digest_config, open_etf_runtime.digest_day TO :"runtime_role";
COMMIT;
