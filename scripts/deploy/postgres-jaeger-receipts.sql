-- Optional Jaeger export receipts for schema v1. Install as the migration owner
-- before enabling the exporter on a hosted project. Stop old exporters first.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
DO $migration$
BEGIN
  IF (SELECT count(*) FROM open_etf_runtime.schema_version WHERE version=1) <> 1 THEN
    RAISE EXCEPTION 'Unsupported runtime schema';
  END IF;
END;
$migration$;

CREATE TABLE open_etf_runtime.jaeger_clock (
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key(),
  id integer NOT NULL CHECK (id = 1),
  started bigint NOT NULL CHECK (started > 0),
  high bigint NOT NULL CHECK (high >= started),
  swept bigint NOT NULL CHECK (swept BETWEEN 0 AND high)
);
CREATE TABLE open_etf_runtime.jaeger_receipt (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key() REFERENCES open_etf_runtime.jaeger_clock(scope),
  trace_id text NOT NULL CHECK (trace_id ~ '^[0-9a-f]{32}$'),
  recorded bigint NOT NULL CHECK (recorded > 0),
  state text NOT NULL CHECK (state IN ('unknown','transport-accepted','partial','rejected')),
  PRIMARY KEY (scope, trace_id)
);
CREATE INDEX jaeger_receipt_age ON open_etf_runtime.jaeger_receipt(scope, recorded);

ALTER TABLE open_etf_runtime.jaeger_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_clock FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.jaeger_clock
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
ALTER TABLE open_etf_runtime.jaeger_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_receipt FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.jaeger_receipt
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
-- The runtime can only purge receipts beyond its persisted seven-day window.
CREATE POLICY purge_expired ON open_etf_runtime.jaeger_receipt AS RESTRICTIVE FOR DELETE
  USING (recorded <= (SELECT high FROM open_etf_runtime.jaeger_clock WHERE id=1) - 604800000);
REVOKE ALL ON open_etf_runtime.jaeger_clock, open_etf_runtime.jaeger_receipt FROM PUBLIC, :"runtime_role";
GRANT SELECT, INSERT, UPDATE(high,swept) ON open_etf_runtime.jaeger_clock TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE(state), DELETE ON open_etf_runtime.jaeger_receipt TO :"runtime_role";
COMMIT;
