-- Apply once to a new, dedicated database as a migration owner.
-- psql -X -v ON_ERROR_STOP=1 -v runtime_role=... -f scripts/deploy/postgres-runtime.sql
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA open_etf_runtime;
SET LOCAL search_path = pg_catalog, open_etf_runtime;

CREATE FUNCTION open_etf_runtime.scope_key() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE
RETURN NULLIF(current_setting('open_etf_runtime.scope', true), '');

CREATE TABLE open_etf_runtime.schema_version (
  version integer PRIMARY KEY CHECK (version = 1)
);
INSERT INTO open_etf_runtime.schema_version VALUES (1);

CREATE TABLE open_etf_runtime.owner_bindings (
  kind text NOT NULL CHECK (kind IN ('session', 'admission')),
  profile_version integer NOT NULL,
  scope text PRIMARY KEY DEFAULT open_etf_runtime.scope_key()
);
CREATE TABLE open_etf_runtime.roots (
  root_id text NOT NULL, grant_id text NOT NULL,
  model_limit integer NOT NULL, tool_limit integer NOT NULL,
  model_used integer NOT NULL DEFAULT 0, tool_used integer NOT NULL DEFAULT 0,
  deadline_at bigint NOT NULL, status text NOT NULL DEFAULT 'active',
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key() REFERENCES open_etf_runtime.owner_bindings(scope),
  PRIMARY KEY (scope, root_id)
);
CREATE TABLE open_etf_runtime.runs (
  run_id text NOT NULL, root_id text NOT NULL, parent_run_id text, directory text NOT NULL,
  definition text NOT NULL, snapshot text NOT NULL, status text NOT NULL DEFAULT 'active',
  owner text, fence integer NOT NULL DEFAULT 0, lease_until bigint NOT NULL DEFAULT 0,
  created_at bigint NOT NULL, scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  PRIMARY KEY (scope, run_id),
  FOREIGN KEY (scope, root_id) REFERENCES open_etf_runtime.roots(scope, root_id),
  FOREIGN KEY (scope, parent_run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.publication_versions (
  run_id text NOT NULL, root_id text NOT NULL, revision integer NOT NULL CHECK (revision BETWEEN 1 AND 3),
  body text NOT NULL, payload_hash text NOT NULL, binding text NOT NULL, binding_hash text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id, revision),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id),
  FOREIGN KEY (scope, root_id) REFERENCES open_etf_runtime.roots(scope, root_id)
);
CREATE TABLE open_etf_runtime.publication_events (
  run_id text NOT NULL, event text NOT NULL, scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  PRIMARY KEY (scope, run_id), FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.session_control_facts (
  run_id text NOT NULL, control_id text NOT NULL, target_run_id text, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  PRIMARY KEY (scope, run_id), UNIQUE (scope, control_id), UNIQUE (scope, target_run_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.child_operation_receipts (
  parent_run_id text NOT NULL, call_id text NOT NULL, child_run_id text NOT NULL, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, parent_run_id, call_id),
  FOREIGN KEY (scope, parent_run_id) REFERENCES open_etf_runtime.runs(scope, run_id),
  FOREIGN KEY (scope, child_run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.ordinary_responses (
  run_id text NOT NULL, question_id text NOT NULL, response_id text, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id),
  UNIQUE (scope, question_id), UNIQUE (scope, response_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.human_interactions (
  run_id text NOT NULL, ordinal integer NOT NULL, question_id text NOT NULL, response_id text, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id, ordinal),
  UNIQUE (scope, question_id), UNIQUE (scope, response_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.document_authority (
  singleton integer NOT NULL CHECK (singleton = 1), fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, singleton),
  FOREIGN KEY (scope) REFERENCES open_etf_runtime.owner_bindings(scope)
);
CREATE TABLE open_etf_runtime.document_grants (
  document_id text NOT NULL, manifest text NOT NULL, manifest_hash text NOT NULL, auth_revision integer NOT NULL, status text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, document_id),
  FOREIGN KEY (scope) REFERENCES open_etf_runtime.owner_bindings(scope)
);
CREATE TABLE open_etf_runtime.protected_dependencies (
  run_id text NOT NULL, result_ref text NOT NULL, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id, result_ref),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.protected_outputs (
  run_id text NOT NULL, fact text NOT NULL CHECK ((fact::jsonb ->> 'schemaVersion') IS NOT DISTINCT FROM 'protected-output@2'),
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.protected_query_facts (
  run_id text NOT NULL, call_id text NOT NULL, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id, call_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.knowledge_query_usage (
  run_id text NOT NULL, reserved integer NOT NULL CHECK (reserved >= 0),
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.knowledge_query_effects (
  run_id text NOT NULL, call_id text NOT NULL, tool_ordinal integer NOT NULL, fact text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, run_id, call_id),
  UNIQUE (scope, run_id, tool_ordinal), FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);

-- These two tables hold the Session owner's immutable schedule materialization
-- facts. The external scheduler, watch/digest and email delivery own separate state.
CREATE TABLE open_etf_runtime.schedule_definitions (
  schedule_id text NOT NULL, envelope text NOT NULL, confirmation_hash text NOT NULL, confirmed_at bigint NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, schedule_id),
  FOREIGN KEY (scope) REFERENCES open_etf_runtime.owner_bindings(scope)
);
CREATE TABLE open_etf_runtime.schedule_occurrences (
  schedule_id text NOT NULL, state text NOT NULL, run_id text, decided_at bigint, materialized_at bigint,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, schedule_id), UNIQUE (scope, run_id),
  FOREIGN KEY (scope, schedule_id) REFERENCES open_etf_runtime.schedule_definitions(scope, schedule_id),
  FOREIGN KEY (scope, run_id) REFERENCES open_etf_runtime.runs(scope, run_id)
);
CREATE TABLE open_etf_runtime.capacity (
  id integer NOT NULL CHECK (id = 1), route_id text NOT NULL, max_queue integer NOT NULL,
  capacity_limit integer CHECK (capacity_limit IN (1,5)),
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, id),
  FOREIGN KEY (scope) REFERENCES open_etf_runtime.owner_bindings(scope)
);
CREATE TABLE open_etf_runtime.requests (
  sequence bigint GENERATED ALWAYS AS IDENTITY, request_id text NOT NULL, reservation_id text NOT NULL,
  root_id text NOT NULL, run_id text NOT NULL, model_ordinal integer NOT NULL, round integer NOT NULL,
  input_hash text NOT NULL, owner text NOT NULL, fence integer NOT NULL, deadline_at bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','admitted','dispatched','completed','cancelled','unknown')),
  created_at bigint NOT NULL, updated_at bigint NOT NULL, scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  PRIMARY KEY (scope, request_id), UNIQUE (scope, reservation_id), UNIQUE (scope, sequence),
  FOREIGN KEY (scope) REFERENCES open_etf_runtime.owner_bindings(scope)
);
CREATE INDEX requests_scope_state_sequence ON open_etf_runtime.requests(scope, state, sequence);
CREATE TABLE open_etf_runtime.fallback_routes (
  request_id text NOT NULL, model text NOT NULL CHECK (model IN ('mimo-v2.6-flash','gpt-6.1-terra')),
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, request_id),
  FOREIGN KEY (scope, request_id) REFERENCES open_etf_runtime.requests(scope, request_id)
);
CREATE TABLE open_etf_runtime.expiry_stops (
  ticket_id text NOT NULL, event_hash text NOT NULL, event text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, ticket_id),
  FOREIGN KEY (scope, ticket_id) REFERENCES open_etf_runtime.requests(scope, request_id)
);
CREATE TABLE open_etf_runtime.local_releases (
  ticket_id text NOT NULL, operation_id text NOT NULL, intent_hash text NOT NULL, event text NOT NULL,
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(), PRIMARY KEY (scope, ticket_id), UNIQUE (scope, operation_id),
  FOREIGN KEY (scope, ticket_id) REFERENCES open_etf_runtime.requests(scope, request_id)
);

DO $migration$
DECLARE target regclass;
BEGIN
  FOR target IN SELECT c.oid FROM pg_class c JOIN pg_namespace s ON c.relnamespace = s.oid
    WHERE s.nspname = 'open_etf_runtime' AND c.relkind = 'r' AND c.relname <> 'schema_version'
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('CREATE POLICY owner_scope ON %s USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key())', target);
  END LOOP;
END;
$migration$;
REVOKE ALL ON SCHEMA open_etf_runtime FROM PUBLIC;
GRANT USAGE ON SCHEMA open_etf_runtime TO :"runtime_role";
GRANT SELECT ON ALL TABLES IN SCHEMA open_etf_runtime TO :"runtime_role";
GRANT INSERT ON ALL TABLES IN SCHEMA open_etf_runtime TO :"runtime_role";
REVOKE INSERT ON open_etf_runtime.schema_version FROM :"runtime_role";
GRANT UPDATE ON
  open_etf_runtime.roots, open_etf_runtime.runs, open_etf_runtime.publication_events,
  open_etf_runtime.ordinary_responses, open_etf_runtime.human_interactions, open_etf_runtime.document_grants,
  open_etf_runtime.knowledge_query_usage, open_etf_runtime.knowledge_query_effects,
  open_etf_runtime.schedule_occurrences, open_etf_runtime.capacity, open_etf_runtime.requests
TO :"runtime_role";
GRANT USAGE ON ALL SEQUENCES IN SCHEMA open_etf_runtime TO :"runtime_role";
COMMIT;
