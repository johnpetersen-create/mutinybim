-- Apply the hosted migrations to a disposable PostgreSQL database first.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  fn text;
  member_since text;
  roster jsonb;
  assignment jsonb;
  consent jsonb := '{"action":"delegate","team":"org-test","model":"org-plan","id":"permission-id","previous":"view"}';
  manage jsonb := consent || '{"action":"manageShare","grant":"edit"}';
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
  assignment := jsonb_build_object('action','permissions','team','org-test','person','org-b',
    'since',member_since,'previous','member:','rights',ARRAY['admin']);
  ASSERT NOT public.web_change_organization('org-b',assignment);
  ASSERT NOT public.web_change_organization('org-a',assignment || '{"rights":["owner"]}');
  ASSERT public.web_change_organization('org-a',assignment), 'owner can appoint an admin';
  ASSERT NOT has_table_privilege('authenticated','public.organization_permissions','INSERT');
  ASSERT NOT has_table_privilege('anon','public.organization_delegations','SELECT');
  ASSERT NOT public.web_change_organization('org-a',assignment);
  ASSERT public.web_organizations('org-b',NULL,true)->'pending'->0->>'id' = 'org-j';
  ASSERT public.web_change_organization('org-c','{"action":"accept","id":"org-j"}');
  assignment := assignment || jsonb_build_object('person','org-c','since',
    public.web_organizations('org-b',NULL,true)->'members'->2->>'since');
  ASSERT NOT public.web_change_organization('org-b',assignment);
  ASSERT public.web_change_organization('org-a',assignment);
  ASSERT NOT public.web_change_organization('org-b',assignment || '{"previous":"member:admin","rights":[]}');
  ASSERT NOT public.web_change_organization('org-b',assignment || '{"action":"remove"}');
  ASSERT public.web_change_organization('org-a',assignment || '{"previous":"member:admin","rights":["invite","remove"]}');
  ASSERT public.web_organizations('org-c',NULL,true)->'groups'->0->>'role' = 'manager';
  ASSERT public.web_change_organization('org-c','{"action":"invite","team":"org-test","invitations":[{"id":"org-k","email":"guest@example.test"}]}');
  ASSERT public.web_change_organization('org-b',assignment || '{"previous":"manager:","rights":["remove"]}');
  ASSERT public.web_organizations('org-b',NULL,true)->'pending' = '[]'::jsonb;
  ASSERT NOT public.web_change_organization('org-c',jsonb_build_object('action','remove','team','org-test','person','org-b','since',member_since));
  ASSERT NOT public.web_change_organization('org-b',manage);
  ASSERT NOT public.web_change_organization('org-b',consent);
  ASSERT public.web_change_organization('org-a',consent);
  ASSERT public.web_organizations('org-b',NULL,true)->'delegated'->0->>'id' = 'permission-id';
  ASSERT public.web_organizations('org-c',NULL,true)->'delegated' = '[]'::jsonb;
  ASSERT NOT public.web_change_organization('org-c',manage);
  ASSERT public.web_change_organization('org-b',assignment || '{"previous":"member:remove","rights":["share"]}');
  ASSERT NOT public.web_change_organization('org-c',manage || '{"team":"other"}');
  ASSERT public.web_change_organization('org-c',manage);
  ASSERT public.web_access_to('org-b','org-plan')->>'role' = 'edit';
  ASSERT NOT public.web_change_organization('org-b',manage);
  ASSERT public.web_change_organization('org-a',consent || '{"action":"revoke","previous":"edit"}');
  ASSERT NOT public.web_change_organization('org-b',manage || '{"previous":"edit","grant":"view"}');
  ASSERT public.web_change_organization('org-a','{"action":"share","team":"org-test","model":"org-plan","grant":"view","previous":"edit"}');
  ASSERT public.web_change_organization('org-a',consent);
  ASSERT public.web_change_organization('org-a',jsonb_build_object('action','remove','team','org-test','person','org-b','since',member_since));
  ASSERT public.web_access_to('org-b','org-plan') IS NULL;
  ASSERT NOT EXISTS (SELECT 1 FROM public.organization_permissions WHERE user_id='org-b');
  UPDATE public.models SET owner_id = 'org-c' WHERE id = 'org-plan';
  UPDATE public.models SET owner_id = 'org-a' WHERE id = 'org-plan';
  ASSERT NOT public.web_change_organization('org-c',manage);
  ASSERT public.web_change_organization('org-a',consent);
  ASSERT public.web_change_organization('org-a','{"action":"share","team":"org-test","model":"org-plan","grant":null,"previous":"view"}');
  ASSERT NOT EXISTS (SELECT 1 FROM public.organization_delegations WHERE model_id='org-plan');
  PERFORM public.web_finish_model_creation('org-a','key','ready');
  ASSERT NOT EXISTS (SELECT 1 FROM public.team_shares WHERE model_id = 'org-plan');
END;
$test$;
ROLLBACK;
