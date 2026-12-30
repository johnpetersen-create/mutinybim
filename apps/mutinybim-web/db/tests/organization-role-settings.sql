-- Apply all hosted migrations to a disposable PostgreSQL database first.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  policy jsonb := '{"admin":["publish"],"manager":["invite","share"],"member":[]}';
  save jsonb := jsonb_build_object('action','roles','team','studio','previous',NULL,'policy',policy);
  invite jsonb := '{"action":"invite","team":"studio","invitations":[{"id":"i","email":"guest@example.test"}]}';
  assignment jsonb;
  extras jsonb;
  delegate jsonb := '{"action":"delegate","team":"studio","model":"plan","id":"d","previous":"view"}';
  manage jsonb := delegate || '{"action":"manageShare","grant":"edit"}';
  bad jsonb;
BEGIN
  ASSERT NOT has_table_privilege('authenticated','public.organization_role_settings','UPDATE');
  ASSERT NOT has_table_privilege('anon','public.organization_role_settings','SELECT');
  ASSERT NOT has_function_privilege('anon','public.valid_organization_policy(jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.valid_organization_policy(jsonb)','EXECUTE');
  ASSERT public.valid_organization_policy(policy), 'prior policies remain valid';
  ASSERT public.valid_organization_policy(policy || '{"admin":["invite","remove","share","publish","covers"]}');
  INSERT INTO public.users(id,email,display_name,email_confirmed_at) VALUES
    ('a','a@example.test','Alex',now()), ('b','b@example.test','Bea',now()), ('c','c@example.test','Cam',now());
  ASSERT public.web_change_organization('a','{"action":"create","name":"Studio","team":"studio"}');
  ASSERT public.web_change_organization('a','{"action":"create","name":"Other","team":"other"}');
  INSERT INTO public.team_members(team_id,user_id,role,added_by) VALUES
    ('studio','b','member','a'),('studio','c','member','a');
  ASSERT public.web_organizations('b',NULL,true)->'groups'->0->'policy' = 'null'::jsonb;

  assignment := jsonb_build_object('action','assignRole','team','studio','person','b','role','admin',
    'previous','member:','policy',NULL,'since',
    (SELECT created_at FROM public.team_members WHERE team_id='studio' AND user_id='b'));
  ASSERT NOT public.web_change_organization('a',assignment || '{"role":"owner"}');
  ASSERT public.web_change_organization('a',assignment);
  ASSERT NOT public.web_change_organization('a',assignment), 'stale target role';
  ASSERT public.web_change_organization('b',invite);
  ASSERT public.web_reserve_shared_model('a','key','plan','Plan','blank',repeat('a',64),5,'studio','view')->>'state' = 'reserved';
  PERFORM public.web_finish_model_creation('a','key','ready');
  ASSERT public.web_change_organization('a',delegate);
  ASSERT public.web_organizations('b',NULL,true)->'delegated'->0->>'id' = 'd';

  ASSERT NOT public.web_change_organization('b',save), 'admin cannot change policy';
  ASSERT NOT public.web_change_organization('c',save), 'member cannot change policy';
  ASSERT NOT public.web_change_organization('b',save || '{"team":"other"}'), 'nonmember';
  ASSERT NOT public.web_change_organization('a',save - 'previous');
  FOREACH bad IN ARRAY ARRAY[policy - 'member',policy || '{"owner":[]}',policy || '{"member":["invite","invite"]}',
    policy || '{"member":["covers","covers"]}',policy || '{"manager":["admin"]}',policy || '{"admin":null}',policy || '{"manager":[null]}','[]'::jsonb] LOOP
    ASSERT NOT public.web_change_organization('a',save || jsonb_build_object('policy',bad));
  END LOOP;
  UPDATE public.users SET email_confirmed_at = NULL WHERE id='a';
  ASSERT NOT public.web_change_organization('a',save), 'owner must be confirmed';
  UPDATE public.users SET email_confirmed_at = now() WHERE id='a';
  ASSERT public.web_change_organization('a',save);
  ASSERT NOT public.web_change_organization('a',save), 'stale policy';
  ASSERT public.web_organizations('c','plan',false)->'groups'->0->'policy' = policy;
  ASSERT public.web_organizations('a',NULL,true)->'groups'->0->'policy' = 'null'::jsonb, 'other team unchanged';
  ASSERT public.web_organizations('a',NULL,true)->'pending' = '[]'::jsonb, 'invite revoked';
  ASSERT NOT public.web_change_organization('b',invite);
  ASSERT public.web_change_organization('a',invite), 'owner keeps invitation rights';
  ASSERT public.web_organizations('b',NULL,true)->'delegated' = '[]'::jsonb;
  ASSERT NOT public.web_change_organization('b',manage), 'delegated shares revoked';
  ASSERT public.web_organization_library('b','studio','{"action":"catalog"}')->>'canPublish' = 'true';
  ASSERT NOT public.web_change_organization('b',assignment || jsonb_build_object(
    'role','manager','previous','member:admin','policy',policy)), 'no self edits';

  assignment := assignment || jsonb_build_object('person','c','since',
    (SELECT created_at FROM public.team_members WHERE team_id='studio' AND user_id='c'));
  ASSERT NOT public.web_change_organization('a',assignment), 'stale policy on assignment';
  assignment := assignment || jsonb_build_object('policy',policy);
  ASSERT NOT public.web_change_organization('b',assignment), 'owner alone can appoint admins';
  ASSERT NOT public.web_change_organization('b',assignment || '{"action":"remove"}'), 'admin remove revoked';
  extras := assignment || '{"action":"permissions","rights":["invite","remove"]}';
  ASSERT NOT public.web_change_organization('a',extras - 'policy'), 'legacy form after customization';
  ASSERT NOT public.web_change_organization('a',extras || '{"rights":["publish"]}');
  ASSERT NOT public.web_change_organization('a',extras || '{"rights":["covers"]}'), 'no individual cover grants';
  ASSERT public.web_change_organization('b',extras);
  ASSERT public.web_organizations('c',NULL,true)->'groups'->0->>'role' = 'member', 'no implicit promotion';
  ASSERT public.web_change_organization('c',invite), 'individual grants are additive';
  assignment := assignment || '{"role":"manager","previous":"member:invite,remove"}';
  ASSERT public.web_change_organization('b',assignment);
  ASSERT public.web_organizations('c',NULL,true)->'groups'->0->>'rights' = '', 'role replaces individual grants';
  ASSERT public.web_organizations('c',NULL,true)->'pending'->0->>'id' = 'i';
  ASSERT public.web_change_organization('c',manage), 'configured manager can manage delegated shares';
  ASSERT public.web_change_organization('a',save || jsonb_build_object('previous',policy,'policy',policy || '{"manager":[]}'));
  ASSERT public.web_organizations('a',NULL,true)->'pending' = '[]'::jsonb;
  ASSERT NOT public.web_change_organization('c',invite);
  ASSERT NOT public.web_change_organization('c',manage || '{"previous":"edit","grant":"view"}');

  save := save || jsonb_build_object('previous',policy || '{"manager":[]}', 'policy',policy || '{"member":["covers"]}');
  ASSERT NOT public.web_change_organization('b',save), 'admin cannot enable cover management';
  ASSERT public.web_change_organization('a',save);
  ASSERT public.web_organizations('c','plan',false)->'groups'->0->'policy' = save->'policy';
  ASSERT NOT public.web_change_organization('a',save), 'stale form cannot replace the cover policy';
  ASSERT public.web_change_organization('a',save || jsonb_build_object('previous',save->'policy','policy',policy));
  ASSERT public.web_organizations('c','plan',false)->'groups'->0->'policy' = policy, 'covers revoked';
END;
$test$;
ROLLBACK;
