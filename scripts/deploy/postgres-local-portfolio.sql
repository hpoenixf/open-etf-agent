-- Fresh, standalone POSIX CLI ledger, one trusted operator per runtime role.
-- psql -X -v ON_ERROR_STOP=1 -v portfolio_role=ROLE -f postgres-local-portfolio.sql
BEGIN;
CREATE SCHEMA open_etf_local_portfolio;
REVOKE ALL ON SCHEMA open_etf_local_portfolio FROM PUBLIC;
SET LOCAL search_path TO open_etf_local_portfolio, pg_catalog;
CREATE TABLE bindings (
  scope text PRIMARY KEY DEFAULT current_setting('open_etf_runtime.scope') CHECK(scope ~ '^[0-9a-f]{64}$'),
  owner_id text NOT NULL, workspace_id text NOT NULL
);
CREATE TABLE drafts (
  scope text NOT NULL DEFAULT current_setting('open_etf_runtime.scope') REFERENCES bindings(scope),
  id text NOT NULL, input_sha text NOT NULL, input_json text NOT NULL, anomalies_json text NOT NULL,
  created_at bigint NOT NULL, expires_at bigint NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','reviewed','confirmed','cancelled','expired')),
  review_sha text, acknowledgements_json text, version_id text, PRIMARY KEY(scope,id)
);
CREATE TABLE versions (
  scope text NOT NULL DEFAULT current_setting('open_etf_runtime.scope') REFERENCES bindings(scope),
  id text NOT NULL, input_sha text NOT NULL, as_of text NOT NULL, revision integer NOT NULL,
  input_json text NOT NULL, imported_at bigint NOT NULL, draft_id text NOT NULL, review_sha text NOT NULL,
  PRIMARY KEY(scope,id), UNIQUE(scope,input_sha), UNIQUE(scope,as_of,revision),
  FOREIGN KEY(scope,draft_id) REFERENCES drafts(scope,id)
);
CREATE TABLE audit (
  scope text NOT NULL DEFAULT current_setting('open_etf_runtime.scope') REFERENCES bindings(scope),
  sequence bigint GENERATED ALWAYS AS IDENTITY, kind text NOT NULL, draft_id text,
  version_id text, at bigint NOT NULL, detail_json text NOT NULL, PRIMARY KEY(scope,sequence)
);
DO $ddl$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['bindings','drafts','versions','audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY active_scope ON %I USING (scope=current_setting(''open_etf_runtime.scope'',true)) WITH CHECK (scope=current_setting(''open_etf_runtime.scope'',true))',t);
  END LOOP;
END $ddl$;
GRANT USAGE ON SCHEMA open_etf_local_portfolio TO :"portfolio_role";
GRANT SELECT,INSERT ON bindings, drafts, versions, audit TO :"portfolio_role";
GRANT UPDATE(status,review_sha,acknowledgements_json,version_id) ON drafts TO :"portfolio_role";
COMMIT;
