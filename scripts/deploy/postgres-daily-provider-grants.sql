-- Optional #208 migration. Run as schema admin after postgres-daily-watch.sql.
-- Existing RLS and role grants remain unchanged. NULL retains the original Go route.
BEGIN;
ALTER TABLE open_etf_runtime.daily_watch
  ADD COLUMN IF NOT EXISTS provider_revision bigint NOT NULL DEFAULT 1 CHECK (provider_revision > 0),
  ADD COLUMN IF NOT EXISTS provider_approval text CHECK (octet_length(provider_approval) <= 2048);
ALTER TABLE open_etf_runtime.daily_occurrence
  ADD COLUMN IF NOT EXISTS provider_binding text CHECK (octet_length(provider_binding) <= 2048);
COMMIT;
