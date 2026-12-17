-- Optional, append-only ratings on existing Session publications. Apply once
-- as the migration owner with the same restricted runtime_role as the base.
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
CREATE TABLE open_etf_runtime.answer_feedback_events (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  run_id text NOT NULL,
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 3),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000),
  rating integer CHECK (rating IN (1,3,5)),
  PRIMARY KEY (scope,run_id,revision,version),
  FOREIGN KEY (scope,run_id,revision)
    REFERENCES open_etf_runtime.publication_versions(scope,run_id,revision)
);
ALTER TABLE open_etf_runtime.answer_feedback_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.answer_feedback_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.answer_feedback_events
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.answer_feedback_events FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.answer_feedback_events TO :"runtime_role";
COMMIT;
