-- Disposable database, after the hosted migrations.
BEGIN;
INSERT INTO public.users(id,email,display_name,email_confirmed_at)
  SELECT u,u||'@studio.example',u,now() FROM unnest(ARRAY['custodian','second','designer','admin','outside','visitor']) u;
INSERT INTO public.teams(id,name,owner_id,created_at) VALUES
  ('studio','Studio','custodian','2026-12-01Z'),('other','Other','outside','2026-12-01Z');
INSERT INTO public.team_members(team_id,user_id,role,created_at)
  SELECT 'studio',u,'member','2026-12-02Z' FROM unnest(ARRAY['second','admin','designer']) u;
INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('studio','admin','admin');
INSERT INTO public.organization_co_owners(team_id,user_id) VALUES ('studio','second');
INSERT INTO public.organization_invitations(id,team_id,email,invited_by,expires_at)
  VALUES ('i','studio','visitor@studio.example','custodian',now()+interval '1 day');
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  org jsonb := public.web_organizations('second',null,false)->'groups'->0;
  previous text := '00000000-0000-4000-8000-000000000000';
  role_name text;
  model text;
BEGIN
  ASSERT org->>'settingsVersion' IS NOT DISTINCT FROM previous;
  ASSERT org->>'primaryOwnerId'='custodian' AND org->>'ownerRecoveryAvailable'='false';
  ASSERT org->>'ownerRecovery'='false' AND jsonb_array_length(org->'owners')=2;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_function_privilege(role_name,'public.web_set_owner_settings(text,text,text,boolean,text)','execute');
    ASSERT NOT has_function_privilege(role_name,'public.web_recover_by_owner(text,text,text,text,text,text,integer,text,text)','execute');
    ASSERT NOT has_table_privilege(role_name,'public.organization_owner_settings','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.organization_owner_events','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.company_owner_recoveries','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.organization_owner_recovery_access','SELECT,INSERT,UPDATE,DELETE');
  END LOOP;
  ASSERT NOT has_table_privilege('service_role','public.organization_owner_recovery_access','INSERT,UPDATE,DELETE');
  ASSERT NOT public.web_set_owner_settings(NULL,'studio','second',false,previous);
  ASSERT NOT public.web_set_owner_settings('admin','studio','second',false,previous);
  ASSERT NOT public.web_set_owner_settings('outside','studio','second',false,previous);
  ASSERT NOT public.web_set_owner_settings('second','studio','admin',false,previous);
  ASSERT NOT public.web_set_owner_settings('second','studio','second',true,previous);
  ASSERT public.web_set_owner_settings('second','studio','second',false,previous);
  ASSERT NOT public.web_set_owner_settings('custodian','studio','custodian',false,previous);
  ASSERT public.web_organizations('visitor',null,false)->'inbox'->0->>'owner'='second';
  ASSERT public.web_organizations('admin',null,false)->'groups'->0 @> '{"owners":[],"settingsVersion":null,"primaryOwner":"second"}';
  FOREACH model IN ARRAY ARRAY['a','b','c','d','e'] LOOP
    PERFORM public.web_reserve_shared_model('designer',model,model,model,'blank',repeat('a',64),10,'studio','edit');
    PERFORM public.web_finish_model_creation('designer',model,'ready');
    UPDATE public.models SET created_at='2026-12-31T22:00Z' WHERE id=model;
    UPDATE public.team_shares SET created_at='2026-12-31T22:00Z' WHERE model_id=model;
  END LOOP;
  ASSERT public.web_recover_company_model('second','a','studio','designer','aaaaaaaa-0000-4000-a000-000000000001',
    'request','Received company instructions.',10);
  ASSERT public.web_company_recoveries('second','a')->0->>'canRecover'='false';
END;
$test$;
RESET ROLE;
INSERT INTO public.organization_owner_recovery_access(team_id) VALUES ('studio');
DO $test$
DECLARE
  rev text := public.web_organizations('custodian',null,false)->'groups'->0->>'settingsVersion';
BEGIN
  ASSERT public.web_set_owner_settings(NULL,'studio','second',true,rev);
  ASSERT (SELECT owner_id='custodian' FROM public.teams WHERE id='studio');
  ASSERT (SELECT count(*)=2 FROM public.organization_roster WHERE team_id='studio' AND role='owner');
  ASSERT (SELECT count(*)=2 AND count(*) FILTER (WHERE actor_id IS NULL)=1 FROM public.organization_owner_events WHERE team_id='studio');
  ASSERT public.web_company_recoveries('second','a')->0->>'state'='pending';
END;
$test$;
-- Simulate a failure after cancelling a pending request and writing the
-- receipt. Every part, including model custody, must roll back together.
CREATE FUNCTION pg_temp.block_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'forced binding failure';
END;
$$;
CREATE TRIGGER block_binding BEFORE INSERT ON public.company_models
  FOR EACH ROW EXECUTE FUNCTION pg_temp.block_binding();
DO $test$
DECLARE
  rev text := public.web_organizations('custodian',null,false)->'groups'->0->>'settingsVersion';
BEGIN
  BEGIN
    PERFORM public.web_recover_by_owner('second','a','studio','designer',gen_random_uuid()::text,
      'Received company instructions.',10,'aaaaaaaa-0000-4000-a000-000000000001',rev);
    ASSERT false;
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM='forced binding failure';
  END;
  ASSERT (SELECT state='pending' FROM public.company_model_recoveries WHERE model_id='a');
  ASSERT NOT EXISTS (SELECT FROM public.company_owner_recoveries WHERE model_id='a');
  ASSERT (SELECT owner_id='designer' FROM public.models WHERE id='a');
END;
$test$;
DROP TRIGGER block_binding ON public.company_models;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  rev text := public.web_organizations('custodian',null,false)->'groups'->0->>'settingsVersion';
  pending text := 'aaaaaaaa-0000-4000-a000-000000000001';
  direct text := 'aaaaaaaa-0000-4000-a000-000000000002';
  reason text := 'Received company instructions.';
  x jsonb;
BEGIN
  ASSERT public.web_company_recoveries('custodian','a')->0->>'canRecover'='false';
  ASSERT public.web_company_recoveries('second','a')->0->>'canRecover'='true';
  ASSERT public.web_company_recoveries('admin')='[]';
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,reason,1,NULL,rev);
  ASSERT NOT public.web_recover_by_owner('custodian','a','studio','designer',direct,reason,1,pending,rev);
  ASSERT NOT public.web_recover_by_owner('admin','b','studio','designer',direct,reason,1,NULL,rev);
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,reason,0,pending,rev);
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,reason||chr(9),1,pending,rev);
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,reason,1,pending,direct);
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,repeat('😀',250)||'A',1,pending,rev);
  ASSERT public.web_company_recoveries('second','a')->0->>'state'='pending';
  ASSERT public.web_recover_by_owner('second','a','studio','designer',direct,reason,1,pending,rev);
  ASSERT NOT public.web_recover_by_owner('second','a','studio','designer',direct,reason,1,pending,rev);
  ASSERT (SELECT owner_id='custodian' FROM public.models WHERE id='a');
  ASSERT (SELECT created_by='designer' AND team_id='studio' FROM public.company_models WHERE model_id='a');
  ASSERT (SELECT state='cancelled' AND decided_by='second' FROM public.company_model_recoveries WHERE id=pending::uuid);
  x:=public.web_company_recoveries('custodian','a')->0;
  ASSERT x @> '{"state":"recovered","direct":true,"requestedBy":"second","decidedBy":null,"canRecover":false}';
  ASSERT x->>'requestId'=direct AND x->>'reason'=reason;
  ASSERT NOT public.web_recover_company_model('custodian','a','studio','designer',pending,'approve',NULL,10);
  ASSERT NOT public.web_recover_by_owner('custodian','b','studio','designer',direct,reason,10,NULL,rev);
  ASSERT NOT public.web_recover_company_model('custodian','b','studio','designer',direct,'request',reason,10);
  ASSERT public.web_recover_company_model('second','c','studio','designer','aaaaaaaa-0000-4000-a000-000000000003','request',reason,10);
  ASSERT public.web_recover_company_model('custodian','c','studio','designer','aaaaaaaa-0000-4000-a000-000000000003','decline',NULL,0);
  ASSERT public.web_company_recoveries('second','c')->0->>'canRecover'='false';
  UPDATE public.users SET email='second@another.example' WHERE id='second';
  UPDATE public.users SET email_confirmed_at=now() WHERE id='second';
  ASSERT NOT public.web_recover_by_owner('second','b','studio','designer',gen_random_uuid()::text,reason,10,NULL,rev);
  UPDATE public.users SET email='second@studio.example' WHERE id='second';
  UPDATE public.users SET email_confirmed_at=now() WHERE id='second';
  ASSERT public.web_set_owner_settings('custodian','studio','second',false,rev);
  ASSERT NOT public.web_recover_by_owner('custodian','b','studio','designer',gen_random_uuid()::text,reason,10,NULL,rev);
END;
$test$;
RESET ROLE;
DELETE FROM public.organization_co_owners WHERE team_id='studio' AND user_id='second';
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  org jsonb := public.web_organizations('custodian',null,false)->'groups'->0;
  rev text;
BEGIN
  ASSERT org @> '{"primaryOwnerId":"custodian","ownerRecovery":false}';
  ASSERT public.web_set_owner_settings('custodian','studio','custodian',true,org->>'settingsVersion');
  SELECT version::text INTO rev FROM public.organization_owner_settings WHERE team_id='studio';
  ASSERT public.web_company_recoveries('second','b')='[]';
  ASSERT public.web_company_recoveries('custodian','b')->0 @> '{"canRecover":true,"canRequest":false}';
  ASSERT public.web_recover_by_owner('custodian','b','studio','designer',gen_random_uuid()::text,
    'Received company instructions.',10,NULL,rev);
  UPDATE public.team_shares SET created_at=now() WHERE model_id='d';
  ASSERT public.web_company_recoveries('custodian','d')='[]';
END;
$test$;
RESET ROLE;
INSERT INTO public.organization_co_owners(team_id,user_id) VALUES ('studio','designer');
DO $test$
BEGIN
  ASSERT public.web_company_recoveries('custodian','e')='[]';
END;
$test$;
DELETE FROM public.organization_co_owners WHERE team_id='studio' AND user_id='designer';
UPDATE public.organization_owner_settings SET owner_recovery=true WHERE team_id='studio';
DELETE FROM public.organization_owner_recovery_access WHERE team_id='studio';
INSERT INTO public.organization_owner_recovery_access(team_id) VALUES ('studio');
DO $test$
BEGIN
  ASSERT (SELECT NOT owner_recovery FROM public.organization_owner_settings WHERE team_id='studio');
  ASSERT public.web_company_recoveries('custodian','e')='[]';
END;
$test$;
-- Revocation before the first edit must also invalidate baseline previews.
INSERT INTO public.organization_owner_recovery_access(team_id) VALUES ('other');
DELETE FROM public.organization_owner_recovery_access WHERE team_id='other';
DO $test$
BEGIN
  ASSERT public.web_organizations('outside',null,false)->'groups'->0->>'settingsVersion'<>'00000000-0000-4000-8000-000000000000';
END;
$test$;
ROLLBACK;
