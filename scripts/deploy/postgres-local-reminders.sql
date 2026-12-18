-- Fresh optional schema only. No file paths, SQLite reads, or data migration.
-- An administrator runs this against the intended database with a dedicated
-- non-owner runtime role: psql -X -v ON_ERROR_STOP=1 -v reminder_role=ROLE -f FILE
BEGIN;
CREATE SCHEMA open_etf_local_reminders;
REVOKE ALL ON SCHEMA open_etf_local_reminders FROM PUBLIC;
CREATE TABLE open_etf_local_reminders.reminders (
  scope text NOT NULL CHECK (scope ~ '^[0-9a-f]{64}$'),
  id uuid NOT NULL,
  text text NOT NULL,
  reference text,
  due text NOT NULL,
  occurrence bigint NOT NULL CHECK (occurrence BETWEEN 1 AND 9007199254740991),
  state text NOT NULL CHECK (state IN ('pending','displayed','acknowledged')),
  PRIMARY KEY (scope,id)
);
CREATE TABLE open_etf_local_reminders.confirmations (
  scope text NOT NULL CHECK (scope ~ '^[0-9a-f]{64}$'),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{64}$'),
  request text NOT NULL,
  result text NOT NULL,
  PRIMARY KEY (scope,revision)
);
ALTER TABLE open_etf_local_reminders.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_local_reminders.reminders FORCE ROW LEVEL SECURITY;
ALTER TABLE open_etf_local_reminders.confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_local_reminders.confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY reminder_scope ON open_etf_local_reminders.reminders TO :"reminder_role"
  USING (scope=current_setting('open_etf_runtime.scope',true))
  WITH CHECK (scope=current_setting('open_etf_runtime.scope',true));
CREATE POLICY confirmation_scope ON open_etf_local_reminders.confirmations TO :"reminder_role"
  USING (scope=current_setting('open_etf_runtime.scope',true))
  WITH CHECK (scope=current_setting('open_etf_runtime.scope',true));
REVOKE ALL ON ALL TABLES IN SCHEMA open_etf_local_reminders FROM PUBLIC;
GRANT USAGE ON SCHEMA open_etf_local_reminders TO :"reminder_role";
GRANT SELECT,INSERT,UPDATE ON open_etf_local_reminders.reminders TO :"reminder_role";
GRANT SELECT,INSERT ON open_etf_local_reminders.confirmations TO :"reminder_role";
COMMIT;
