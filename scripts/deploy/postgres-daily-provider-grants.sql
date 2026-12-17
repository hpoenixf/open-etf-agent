-- Optional #208 migration. Run as schema admin after postgres-daily-watch.sql.
-- Existing RLS and role grants remain unchanged. NULL retains the original Go route.
BEGIN;
ALTER TABLE open_etf_runtime.daily_watch
  ADD COLUMN IF NOT EXISTS provider_revision bigint NOT NULL DEFAULT 1 CHECK (provider_revision > 0),
  ADD COLUMN IF NOT EXISTS provider_approval text CHECK (octet_length(provider_approval) <= 2048);
ALTER TABLE open_etf_runtime.daily_occurrence
  ADD COLUMN IF NOT EXISTS provider_binding text CHECK (octet_length(provider_binding) <= 2048);
-- A previous binary does not know provider_approval. Its unchanged insert
-- must not claim this Watch using the old default; rowCount=0 means no claim.
-- This security-invoker trigger sees only the scoped Watch through existing RLS.
CREATE OR REPLACE FUNCTION open_etf_runtime.require_daily_provider_binding()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, open_etf_runtime
AS $$
BEGIN
  IF NOT NEW.imported AND NEW.provider_binding IS NULL AND EXISTS (
    SELECT 1 FROM open_etf_runtime.daily_watch
    WHERE scope = NEW.scope AND id = NEW.watch_id AND provider_approval IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER require_daily_provider_binding
  BEFORE INSERT ON open_etf_runtime.daily_occurrence
  FOR EACH ROW EXECUTE FUNCTION open_etf_runtime.require_daily_provider_binding();
COMMIT;
