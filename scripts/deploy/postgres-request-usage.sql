-- Optional additive receipt for the existing Admission owner. Install once
-- with the migration owner. No history is reconstructed from diagnostics.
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
CREATE TABLE open_etf_runtime.request_usage (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  request_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('never-sent','reported')),
  protocol text CHECK (protocol IN ('chat-completions','responses','gemini')),
  model_key text CHECK (model_key ~ '^[0-9a-f]{64}$'),
  input_tokens bigint CHECK (input_tokens BETWEEN 0 AND 9007199254740991),
  output_tokens bigint CHECK (output_tokens BETWEEN 0 AND 9007199254740991),
  total_tokens bigint CHECK (total_tokens BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (scope,request_id),
  FOREIGN KEY (scope,request_id) REFERENCES open_etf_runtime.requests(scope,request_id),
  CHECK ((kind = 'never-sent' AND protocol IS NULL AND model_key IS NULL
          AND num_nonnulls(input_tokens,output_tokens,total_tokens) = 0)
      OR (kind = 'reported' AND protocol IS NOT NULL AND model_key IS NOT NULL
          AND num_nonnulls(input_tokens,output_tokens,total_tokens) > 0))
);
ALTER TABLE open_etf_runtime.request_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.request_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.request_usage
  USING (scope = open_etf_runtime.scope_key()) WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.request_usage FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.request_usage TO :"runtime_role";
COMMIT;
