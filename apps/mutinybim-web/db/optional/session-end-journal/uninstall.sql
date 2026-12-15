-- Stop new events without discarding pending records.
BEGIN;
DROP TRIGGER web_session_ended ON public.sessions;
DROP FUNCTION web_session_events.record_end();
COMMIT;
