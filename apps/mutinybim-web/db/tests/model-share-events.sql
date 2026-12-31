-- On a disposable database with the hosted web migrations applied, run with psql -X -v ON_ERROR_STOP=1.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  fn text;
  grant_id_bea text;
  events text[];
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.web_record_model_share_event(text,text,text,text,text,text)',
    'public.web_model_share_events(text,text,integer)'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% must be server-only', fn;
    END IF;
  END LOOP;

  INSERT INTO public.users (id, email, display_name, email_confirmed_at) VALUES
    ('sh-alex', 'alex-sh@example.test', 'Alex', now()),
    ('sh-bea', 'bea-sh@example.test', 'Bea', now()),
    ('sh-cam', 'cam-sh@example.test', 'Cam', now());
  INSERT INTO public.models (id, owner_id, name) VALUES ('sh-plant', 'sh-alex', 'Plant room');

  -- Grant via invitation, change role, repeat same role (no-op), remove, repeat remove (no-op).
  PERFORM public.web_create_model_invitation('sh-inv-1', 'sh-plant', 'sh-alex', 'bea-sh@example.test', 'view', 'sh-h1', now() + interval '7 days');
  IF public.web_respond_model_invitation('sh-inv-1', 'sh-bea', 'accept') <> 'accepted' THEN
    RAISE EXCEPTION 'Bea could not accept invitation';
  END IF;
  SELECT grant_id INTO STRICT grant_id_bea FROM public.model_shares WHERE model_id = 'sh-plant' AND user_id = 'sh-bea';
  IF NOT public.web_update_model_share_role('sh-plant', 'sh-bea', 'sh-alex', grant_id_bea, 'edit') THEN
    RAISE EXCEPTION 'Role change failed';
  END IF;
  IF NOT public.web_update_model_share_role('sh-plant', 'sh-bea', 'sh-alex', grant_id_bea, 'edit') THEN
    RAISE EXCEPTION 'No-op role change failed';
  END IF;
  IF NOT public.web_change_model_share('sh-plant', 'sh-alex', 'sh-bea', NULL) THEN
    RAISE EXCEPTION 'Remove share failed';
  END IF;
  IF NOT public.web_change_model_share('sh-plant', 'sh-alex', 'sh-bea', NULL) THEN
    RAISE EXCEPTION 'Repeat remove failed';
  END IF;

  -- Owner sees exactly 3 events newest first; non-owner sees none.
  SELECT array_agg(event_kind || ':' || coalesce(previous_role, '-') || '->' || coalesce(role, '-') ORDER BY recorded_at DESC, id DESC)
    INTO events
    FROM public.web_model_share_events('sh-plant', 'sh-alex', 20);
  IF events <> ARRAY['removed:edit->-', 'role_changed:view->edit', 'granted:-->view'] THEN
    RAISE EXCEPTION 'Unexpected share history: %', events;
  END IF;
  IF EXISTS (SELECT 1 FROM public.web_model_share_events('sh-plant', 'sh-bea', 20))
     OR EXISTS (SELECT 1 FROM public.web_model_share_events('sh-plant', 'sh-cam', 20)) THEN
    RAISE EXCEPTION 'Non-owner could read share history';
  END IF;
END
$test$;
ROLLBACK;
