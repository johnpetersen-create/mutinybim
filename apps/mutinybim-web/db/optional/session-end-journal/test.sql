-- With the optional journal installed on a fresh disposable database.
BEGIN;
DO $test$
DECLARE
  app_role text;
  columns text[];
BEGIN
  FOREACH app_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_schema_privilege(app_role, 'web_session_events', 'USAGE')
       OR has_function_privilege(app_role, 'web_session_events.record_end()', 'EXECUTE')
       OR has_table_privilege(app_role, 'web_session_events.ended_sessions', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    THEN RAISE EXCEPTION 'Unexpected journal privileges for %', app_role; END IF;
  END LOOP;
  SELECT array_agg(attname::text ORDER BY attnum) INTO columns FROM pg_attribute
    WHERE attrelid = 'web_session_events.ended_sessions'::regclass AND attnum > 0 AND NOT attisdropped;
  IF columns IS DISTINCT FROM ARRAY['event_id', 'session_id', 'user_id', 'ended_at'] THEN
    RAISE EXCEPTION 'Unexpected journal fields';
  END IF;
END;
$test$;

SET LOCAL ROLE service_role;
INSERT INTO public.users (id, email, display_name) VALUES
  ('web-journal-a', 'one@example.test', 'One'), ('web-journal-b', 'two@example.test', 'Two');
INSERT INTO public.sessions (id, user_id, token_hash, expires_at) VALUES
  ('one', 'web-journal-a', 'sample-one', now() + interval '1 hour'),
  ('keep', 'web-journal-a', 'sample-keep', now() + interval '1 hour'),
  ('tablet', 'web-journal-a', 'sample-tablet', now() + interval '1 hour'),
  ('phone', 'web-journal-b', 'sample-phone', now() + interval '1 hour'),
  ('laptop', 'web-journal-b', 'sample-laptop', now() + interval '1 hour');

-- A journal storage failure must reject the deletion, not silently lose it.
RESET ROLE;
ALTER TABLE web_session_events.ended_sessions
  ADD CONSTRAINT test_journal_unavailable CHECK (false) NOT VALID;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  BEGIN
    DELETE FROM public.sessions WHERE id = 'one';
    RAISE EXCEPTION 'Deletion succeeded while the journal rejected its event';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END;
$test$;
RESET ROLE;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT FROM public.sessions WHERE id = 'one')
     OR EXISTS (SELECT FROM web_session_events.ended_sessions)
  THEN RAISE EXCEPTION 'Journal failure did not preserve the login'; END IF;
END;
$test$;
ALTER TABLE web_session_events.ended_sessions DROP CONSTRAINT test_journal_unavailable;
SET LOCAL ROLE service_role;

SAVEPOINT before_logout;
DELETE FROM public.sessions WHERE id = 'one' AND user_id = 'web-journal-a';
ROLLBACK TO before_logout;
RESET ROLE;
DO $test$
BEGIN
  IF EXISTS (SELECT FROM web_session_events.ended_sessions)
     OR NOT EXISTS (SELECT FROM public.sessions WHERE id = 'one')
  THEN RAISE EXCEPTION 'Logout and event did not roll back together'; END IF;
END;
$test$;

SET LOCAL ROLE service_role;
DELETE FROM public.sessions WHERE id = 'one' AND user_id = 'web-journal-a';
DELETE FROM public.sessions WHERE id = 'one' AND user_id = 'web-journal-a';
RESET ROLE;
DO $test$
BEGIN
  IF (SELECT count(*) FROM web_session_events.ended_sessions) <> 1
     OR NOT EXISTS (SELECT FROM web_session_events.ended_sessions WHERE session_id = 'one' AND user_id = 'web-journal-a')
     OR (SELECT count(*) FROM public.sessions) <> 4
  THEN RAISE EXCEPTION 'An explicit logout must end exactly one login once'; END IF;
END;
$test$;

SET LOCAL ROLE service_role;
SELECT public.web_revoke_account_credentials('web-journal-a', 'sample-keep');
INSERT INTO public.password_resets (token_hash, user_id, expires_at)
  VALUES ('sample-reset', 'web-journal-b', now() + interval '1 hour');
SELECT public.web_redeem_password_reset('sample-reset', 'test-password');
RESET ROLE;
DO $test$
BEGIN
  IF (SELECT array_agg(id) FROM public.sessions) IS DISTINCT FROM ARRAY['keep']
     OR (SELECT array_agg(user_id || '/' || session_id ORDER BY user_id, session_id)
         FROM web_session_events.ended_sessions) IS DISTINCT FROM
         ARRAY['web-journal-a/one','web-journal-a/tablet','web-journal-b/laptop','web-journal-b/phone']
  THEN RAISE EXCEPTION 'Bulk revocation or reset changed the wrong sessions'; END IF;
END;
$test$;

SET LOCAL ROLE service_role;
DELETE FROM public.users WHERE id = 'web-journal-a';
RESET ROLE;
DO $test$
BEGIN
  IF (SELECT count(*) FROM web_session_events.ended_sessions) <> 5
     OR NOT EXISTS (SELECT FROM web_session_events.ended_sessions WHERE session_id='keep' AND user_id='web-journal-a')
  THEN RAISE EXCEPTION 'Account removal lost a session end'; END IF;
END;
$test$;
ROLLBACK;
