-- Run after the hosted migrations as a database operator.
BEGIN;
INSERT INTO public.users(id,email,display_name,email_confirmed_at) VALUES
  ('a','a@example.test','Alex',now()), ('b','b@example.test','Bea',now()), ('c','c@example.test','Cam',now());
INSERT INTO public.teams(id,name,owner_id) VALUES ('one','Office','a'),('two','Studio','a');
INSERT INTO public.team_members(team_id,user_id,role) VALUES
  ('one','b','manager'),('one','c','member'),('two','b','member');
INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('one','b','admin');
INSERT INTO public.organization_co_owners(team_id,user_id) VALUES ('one','b');
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  change jsonb := '{"action":"roles","team":"one","previous":null,"policy":{"admin":[],"manager":[],"member":[]}}';
  page jsonb := public.web_organizations('b',NULL,true);
BEGIN
  ASSERT NOT has_table_privilege('anon','public.organization_co_owners','SELECT');
  ASSERT NOT has_table_privilege('authenticated','public.organization_co_owners','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_table_privilege('service_role','public.organization_co_owners','INSERT,UPDATE,DELETE');
  ASSERT (SELECT count(*)=3 AND count(*) FILTER (WHERE role='owner')=2 FROM public.organization_roster WHERE team_id='one');
  ASSERT page->'groups' @> '[{"id":"one","role":"owner","size":3,"owner":"Alex"},{"id":"two","role":"member"}]';
  ASSERT NOT public.web_change_organization('c',change);
  ASSERT NOT public.web_change_organization('b',change || '{"team":"two"}');
  ASSERT public.web_change_organization('b',change);
  ASSERT NOT public.web_change_organization('a',change), 'stale settings';
  ASSERT public.web_change_organization('a',change || jsonb_build_object('previous',change->'policy'));
  ASSERT NOT public.web_change_organization('a',jsonb_build_object('team','one','action','remove','person','b',
    'since',(SELECT created_at FROM public.team_members WHERE team_id='one' AND user_id='b')));
  ASSERT NOT public.web_change_organization('b',jsonb_build_object('team','one','action','remove','person','a',
    'since',(SELECT created_at FROM public.teams WHERE id='one')));
END;
$test$;
RESET ROLE;
DELETE FROM public.organization_co_owners WHERE team_id='one' AND user_id='b';
DO $test$
BEGIN
  ASSERT (SELECT role='manager' AND rights='admin' FROM public.organization_authority WHERE team_id='one' AND user_id='b');
  ASSERT NOT public.web_change_organization('b','{"action":"roles","team":"one","previous":{"admin":[],"manager":[],"member":[]},"policy":{"admin":[],"manager":[],"member":[]}}');
  INSERT INTO public.organization_co_owners(team_id,user_id) VALUES ('one','b');
  DELETE FROM public.team_members WHERE team_id='one' AND user_id='b';
  INSERT INTO public.team_members(team_id,user_id,role) VALUES ('one','b','member');
  ASSERT (SELECT role='member' FROM public.organization_roster WHERE team_id='one' AND user_id='b');
END;
$test$;
ROLLBACK;
