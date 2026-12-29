-- Apply the hosted migrations to a disposable PostgreSQL database first.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  fn text;
  member_since text;
  roster jsonb;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.web_organizations(text,text,boolean)',
    'public.web_change_organization(text,jsonb)',
    'public.web_reserve_shared_model(text,text,text,text,text,text,integer,text,text)'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE') OR has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% must be server-only', fn;
    END IF;
  END LOOP;
  INSERT INTO public.users(id,email,display_name,email_confirmed_at) VALUES
    ('org-a','org-a@example.test','Alex',now()), ('org-b','org-b@example.test','Bea',now()),
    ('org-c','org-c@example.test','Cam',now());
  ASSERT public.web_change_organization('org-a','{"action":"create","team":"org-test","name":"Test studio"}');
  ASSERT public.web_change_organization('org-a','{"action":"invite","team":"org-test","invitations":[
    {"id":"org-i","email":"org-b@example.test"},{"id":"org-j","email":"org-c@example.test"}]}');
  ASSERT NOT public.web_change_organization('org-c','{"action":"accept","id":"org-i"}');
  ASSERT public.web_change_organization('org-b','{"action":"accept","id":"org-i"}');
  roster := public.web_organizations('org-b',NULL,true);
  ASSERT roster->'pending' = '[]'::jsonb;
  ASSERT roster->'groups'->0->>'size' = '2';
  member_since := roster->'members'->1->>'since';
  ASSERT public.web_reserve_shared_model('org-a','key','org-plan','Plan','blank',repeat('a',64),5,'org-test','edit')->>'state' = 'reserved';
  PERFORM public.web_finish_model_creation('org-a','key','ready');
  ASSERT public.web_access_to('org-b','org-plan')->>'role' = 'edit';
  ASSERT public.web_access_to('org-c','org-plan') IS NULL;
  ASSERT NOT public.web_change_organization('org-b','{"action":"share","team":"org-test","model":"org-plan","grant":"view","previous":"edit"}');
  ASSERT public.web_change_organization('org-a','{"action":"share","team":"org-test","model":"org-plan","grant":"view","previous":"edit"}');
  ASSERT public.web_access_to('org-b','org-plan')->>'role' = 'view';
  ASSERT public.web_change_organization('org-a',jsonb_build_object('action','remove','team','org-test','person','org-b','since',member_since));
  ASSERT public.web_access_to('org-b','org-plan') IS NULL;
  ASSERT public.web_change_organization('org-a','{"action":"share","team":"org-test","model":"org-plan","grant":null,"previous":"view"}');
  PERFORM public.web_finish_model_creation('org-a','key','ready');
  ASSERT NOT EXISTS (SELECT 1 FROM public.team_shares WHERE model_id = 'org-plan');
END;
$test$;
ROLLBACK;
