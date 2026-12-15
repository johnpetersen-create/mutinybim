-- Optional, one-time installation by the database owner after the web
-- migrations. Fail before installing if the native login IDs are absent.
BEGIN;
SELECT id, user_id FROM public.sessions LIMIT 0;

CREATE SCHEMA web_session_events;
REVOKE ALL ON SCHEMA web_session_events FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE web_session_events.ended_sessions (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  user_id text NOT NULL,
  ended_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON TABLE web_session_events.ended_sessions FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX ended_sessions_by_time ON web_session_events.ended_sessions (ended_at, event_id);

-- Session deletion runs with ordinary app privileges. Only this narrow
-- insert needs access to the separate, owner-controlled journal.
CREATE FUNCTION web_session_events.record_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_RELID <> 'public.sessions'::regclass THEN
    RAISE EXCEPTION 'Unexpected session event source';
  END IF;
  INSERT INTO web_session_events.ended_sessions (session_id, user_id)
    VALUES (OLD.id, OLD.user_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION web_session_events.record_end() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER web_session_ended AFTER DELETE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION web_session_events.record_end();
COMMIT;
