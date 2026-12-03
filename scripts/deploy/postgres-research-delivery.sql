-- Optional ordered-delivery capability for an existing .18 schema v1.
-- Apply once as the migration owner; Runtime cannot perform DDL.
-- psql -X -v ON_ERROR_STOP=1 -v runtime_role=... -f postgres-research-delivery.sql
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

CREATE TABLE open_etf_runtime.research_delivery_parts (
  run_id text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 32),
  part_id text NOT NULL,
  call_id text NOT NULL,
  fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  PRIMARY KEY (scope, run_id, ordinal),
  UNIQUE (scope, run_id, part_id),
  UNIQUE (scope, run_id, call_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
ALTER TABLE open_etf_runtime.research_delivery_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.research_delivery_parts FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.research_delivery_parts
  USING (scope = open_etf_runtime.scope_key())
  WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.research_delivery_parts FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.research_delivery_parts TO :"runtime_role";
REVOKE UPDATE, DELETE, TRUNCATE ON open_etf_runtime.research_delivery_parts FROM :"runtime_role";
COMMIT;
