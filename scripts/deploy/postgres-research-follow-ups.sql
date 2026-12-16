-- Optional, additive native PostgreSQL owner capability. Apply as migration
-- owner using the existing restricted runtime_role; no legacy import.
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
CREATE TABLE open_etf_runtime.research_follow_up_events (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  id text NOT NULL CHECK(id ~ '^fu-[0-9a-f]{48}$'),
  revision integer NOT NULL CHECK(revision BETWEEN 1 AND 1000),
  operation_id text NOT NULL CHECK(operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK(state IN ('open','closed','revoked')),
  title text NOT NULL CHECK(octet_length(title) BETWEEN 1 AND 256),
  due_at text NOT NULL CHECK(due_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'),
  daily boolean NOT NULL,
  run_id text NOT NULL CHECK(run_id ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$'),
  report_revision text NOT NULL CHECK(report_revision ~ '^revision:sha256:[a-f0-9]{64}$'),
  report_sha256 text NOT NULL CHECK(report_sha256 ~ '^[a-f0-9]{64}$'),
  source_id text NOT NULL CHECK(octet_length(source_id) BETWEEN 1 AND 200),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(scope,id,revision), UNIQUE(scope,operation_id),
  CHECK(state = 'open' OR daily = false)
);
ALTER TABLE open_etf_runtime.research_follow_up_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.research_follow_up_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.research_follow_up_events
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.research_follow_up_events FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.research_follow_up_events TO :"runtime_role";
COMMIT;
