-- Opt-in additive capability. Install using the migration owner, not the runtime role.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;

-- The separately provisioned exporter identity cannot be updated by the runtime role.
CREATE TABLE open_etf_runtime.jaeger_receipt_owner (
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key(),
  identity text NOT NULL CHECK (identity ~ '^[a-f0-9]{64}$')
);
ALTER TABLE open_etf_runtime.jaeger_receipt_owner ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_receipt_owner FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.jaeger_receipt_owner
USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.jaeger_receipt_owner FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.jaeger_receipt_owner TO :"runtime_role";

CREATE TABLE open_etf_runtime.jaeger_receipt_clock (
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key(),
  started bigint NOT NULL CHECK (started > 0),
  high bigint NOT NULL CHECK (high >= started),
  swept bigint NOT NULL CHECK (swept BETWEEN 0 AND high),
  allocated integer NOT NULL CHECK (allocated BETWEEN 0 AND 50000)
);

-- Retention clears the pseudonymous ID, timestamp, and state together; the slot
-- can be reused. No runtime DELETE rights, extension, or cleanup role required.
CREATE TABLE open_etf_runtime.jaeger_receipt_slots (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key()
    REFERENCES open_etf_runtime.jaeger_receipt_clock(scope),
  slot integer NOT NULL CHECK (slot BETWEEN 1 AND 50000),
  trace_id text, recorded bigint, state text,
  PRIMARY KEY(scope, slot),
  UNIQUE(scope, trace_id),
  CHECK (
    (trace_id IS NULL AND recorded IS NULL AND state IS NULL)
    OR (trace_id IS NOT NULL AND trace_id ~ '^[a-f0-9]{32}$'
      AND recorded IS NOT NULL AND recorded > 0 AND state IS NOT NULL
      AND state IN ('unknown', 'transport-accepted', 'rejected', 'partial'))
  )
);
CREATE INDEX jaeger_receipt_age ON open_etf_runtime.jaeger_receipt_slots(scope, recorded)
WHERE recorded IS NOT NULL;
CREATE INDEX jaeger_receipt_free ON open_etf_runtime.jaeger_receipt_slots(scope, slot)
WHERE trace_id IS NULL;

ALTER TABLE open_etf_runtime.jaeger_receipt_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_receipt_clock FORCE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_receipt_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.jaeger_receipt_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.jaeger_receipt_clock
USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
CREATE POLICY owner_scope ON open_etf_runtime.jaeger_receipt_slots
USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.jaeger_receipt_clock, open_etf_runtime.jaeger_receipt_slots FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON open_etf_runtime.jaeger_receipt_clock,
  open_etf_runtime.jaeger_receipt_slots TO :"runtime_role";
COMMIT;

