CREATE EXTENSION pg_stat_statements SCHEMA public;
CREATE SCHEMA fixture_probe;
GRANT USAGE ON SCHEMA fixture_probe TO :"app_role";
CREATE TABLE fixture_probe.admission_clock (ticket_id text PRIMARY KEY, elapsed_ms float8 NOT NULL);
GRANT INSERT, SELECT ON fixture_probe.admission_clock TO :"app_role";
CREATE FUNCTION fixture_probe.admitted_clock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO fixture_probe.admission_clock VALUES (
    NEW.request_id, EXTRACT(EPOCH FROM clock_timestamp() - transaction_timestamp()) * 1000
  );
  RETURN NULL;
END;
$$;
CREATE TRIGGER capture_history_clock AFTER UPDATE OF state ON open_etf_runtime.requests
FOR EACH ROW WHEN (OLD.state = 'queued' AND NEW.state = 'admitted' AND NEW.run_id LIKE 'sample-history-%')
EXECUTE FUNCTION fixture_probe.admitted_clock();

-- This helper is confined to this disposable fixture. The runtime never gets UPDATE on receipt columns.
CREATE TABLE fixture_probe.saved_hash (
  scope text NOT NULL, ticket_id text NOT NULL, kind text NOT NULL, original text NOT NULL,
  PRIMARY KEY (scope, ticket_id, kind)
);
CREATE FUNCTION fixture_probe.set_receipt_fault(p_scope text, p_ticket text, p_kind text, p_fault boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  current_hash text;
  replacement text;
  zeros constant text := repeat('0', 64);
BEGIN
  IF p_scope IS NULL OR p_scope IS DISTINCT FROM current_setting('open_etf_runtime.scope', true)
     OR p_ticket IS NULL OR p_kind IS NULL OR p_kind NOT IN ('stop', 'release') OR p_fault IS NULL THEN
    RAISE EXCEPTION 'Invalid history fixture target';
  END IF;
  SELECT CASE p_kind WHEN 'stop' THEN s.event_hash ELSE r.intent_hash END INTO STRICT current_hash
  FROM open_etf_runtime.requests t
  JOIN open_etf_runtime.capacity c ON c.scope = t.scope AND c.route_id = 'history-fixture'
  JOIN open_etf_runtime.expiry_stops s ON (s.scope, s.ticket_id) = (t.scope, t.request_id)
  JOIN open_etf_runtime.local_releases r ON (r.scope, r.ticket_id) = (t.scope, t.request_id)
  WHERE t.scope = p_scope AND t.request_id = p_ticket AND t.run_id = 'historical-1' AND t.state = 'unknown'
    AND EXISTS (SELECT 1 FROM fixture_probe.admission_clock a
      JOIN open_etf_runtime.requests sample ON sample.scope = t.scope AND sample.request_id = a.ticket_id
      WHERE sample.run_id = 'sample-history-100' AND sample.state = 'completed');
  IF p_fault THEN
    IF current_hash !~ '^[0-9a-f]{64}$' OR current_hash = zeros THEN RAISE EXCEPTION 'Invalid initial hash'; END IF;
    INSERT INTO fixture_probe.saved_hash VALUES (p_scope, p_ticket, p_kind, current_hash);
    replacement := zeros;
  ELSE
    IF current_hash <> zeros THEN RAISE EXCEPTION 'Expected synthetic fault'; END IF;
    DELETE FROM fixture_probe.saved_hash WHERE scope = p_scope AND ticket_id = p_ticket AND kind = p_kind
    RETURNING original INTO STRICT replacement;
  END IF;
  IF p_kind = 'stop' THEN
    UPDATE open_etf_runtime.expiry_stops SET event_hash = replacement
    WHERE scope = p_scope AND ticket_id = p_ticket AND event_hash = current_hash;
  ELSE
    UPDATE open_etf_runtime.local_releases SET intent_hash = replacement
    WHERE scope = p_scope AND ticket_id = p_ticket AND intent_hash = current_hash;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent fixture mutation'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION fixture_probe.set_receipt_fault(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fixture_probe.set_receipt_fault(text, text, text, boolean) TO :"app_role";
