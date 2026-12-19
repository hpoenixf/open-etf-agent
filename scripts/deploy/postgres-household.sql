-- Optional private household journal. Run once as the migration owner.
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
CREATE TABLE open_etf_runtime.household_events (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  sequence integer NOT NULL CHECK (sequence>0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  PRIMARY KEY (scope,sequence)
);
ALTER TABLE open_etf_runtime.household_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.household_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.household_events
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.household_events FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.household_events TO :"runtime_role";
COMMIT;
