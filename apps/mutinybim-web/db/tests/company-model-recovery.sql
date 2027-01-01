-- Run after web migrations in a disposable database as a database operator.
BEGIN;
INSERT INTO public.users(id,email,display_name,email_confirmed_at)
  SELECT u,u||'@studio.example',u,now() FROM unnest(ARRAY['primary','second','third','designer','admin','outsider']) u;
INSERT INTO public.teams(id,name,owner_id,created_at) VALUES
  ('firm','Firm','primary','2026-12-01Z'),('other','Other','outsider','2026-12-01Z');
INSERT INTO public.team_members(team_id,user_id,role,created_at)
  SELECT 'firm',u,'member','2026-12-02Z' FROM unnest(ARRAY['second','third','admin','designer']) u;
INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('firm','admin','admin');
INSERT INTO public.organization_co_owners(team_id,user_id,granted_at) VALUES
  ('firm','second','2027-01-01T03:01Z'),('firm','third','2027-01-01T03:02Z');
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  role_name text;
  reason text := 'I attest that this model belongs to our company.';
  first text := 'aaaaaaaa-0000-4000-a000-000000000001';
  next_id text := 'aaaaaaaa-0000-4000-a000-000000000002';
  third text := 'aaaaaaaa-0000-4000-a000-000000000003';
  x jsonb;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.company_model_recoveries','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.company_recovery_pairs','SELECT');
    ASSERT NOT has_function_privilege(role_name,'public.web_company_recoveries(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_recover_company_model(text,text,text,text,text,text,text,integer,text)','EXECUTE');
  END LOOP;
  ASSERT public.web_company_work_domain('d@STUDIO.example')='studio.example';
  ASSERT public.web_company_work_domain('d@gmail.com') IS NULL;
  ASSERT public.web_company_work_domain('d@wrong-.test') IS NULL;

  PERFORM public.web_reserve_shared_model('designer','create','m','Lab','blank',repeat('a',64),10,'firm','edit');
  PERFORM public.web_finish_model_creation('designer','create','ready');
  UPDATE public.models SET created_at='2027-01-01T03:43:27Z' WHERE id='m';
  UPDATE public.team_shares SET created_at='2027-01-01T03:43:27Z' WHERE model_id='m';
  ASSERT public.web_company_recoveries('primary')='[]'; -- exact cutoff
  UPDATE public.models SET created_at='2026-12-31T22:00Z' WHERE id='m';
  ASSERT public.web_company_recoveries('primary')='[]'; -- shared later
  UPDATE public.team_shares SET created_at='2026-12-31T22:00Z' WHERE model_id='m';
  ASSERT public.web_company_recoveries('primary')->0->>'state'='eligible';
  ASSERT public.web_company_recoveries('second','m')->0->>'canRequest'='true';
  ASSERT public.web_company_recoveries('designer')='[]' AND public.web_company_recoveries('admin')='[]';
  ASSERT public.web_company_recoveries('outsider')='[]';
  UPDATE public.users SET email='designer@another.example' WHERE id='designer';
  UPDATE public.users SET email_confirmed_at=now() WHERE id='designer';
  ASSERT public.web_company_recoveries('primary')='[]';
  UPDATE public.users SET email='designer@studio.example' WHERE id='designer';
  UPDATE public.users SET email_confirmed_at=now() WHERE id='designer';
  UPDATE public.team_members SET created_at='2027-01-01Z' WHERE user_id='designer';
  ASSERT public.web_company_recoveries('primary')='[]';
  UPDATE public.team_members SET created_at='2026-12-02Z' WHERE user_id='designer';
  UPDATE public.users SET email_confirmed_at=NULL WHERE id='primary';
  ASSERT public.web_company_recoveries('second')='[]';
  UPDATE public.users SET email_confirmed_at=now() WHERE id='primary';
  UPDATE public.users SET email_confirmed_at=NULL WHERE id IN ('second','third');
  ASSERT public.web_company_recoveries('primary')='[]'; -- no eligible second owner
  UPDATE public.users SET email_confirmed_at=now() WHERE id IN ('second','third');
  UPDATE public.models SET is_template=true WHERE id='m';
  ASSERT public.web_company_recoveries('primary')='[]';
  UPDATE public.models SET is_template=false WHERE id='m';
  INSERT INTO public.team_shares(model_id,team_id,role) VALUES ('m','other','edit');
  ASSERT public.web_company_recoveries('primary')='[]';
  DELETE FROM public.team_shares WHERE model_id='m' AND team_id='other';

  ASSERT NOT public.web_recover_company_model('admin','m','firm','designer',first,'request',reason,10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request','too short',10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason||chr(10),10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason||chr(8232)||'text',10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',repeat('x',501),10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',' '||reason,10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason,0);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason,10,next_id);
  ASSERT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason,10);
  ASSERT NOT public.web_recover_company_model('second','m','firm','designer',next_id,'request',reason,10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'approve',NULL,10);
  ASSERT NOT public.web_recover_company_model('second','m','firm','designer',first,'cancel',NULL,10);
  ASSERT public.web_recover_company_model('primary','m','firm','designer',first,'cancel',NULL,10);
  ASSERT public.web_company_recoveries('second','m')->0->>'state'='cancelled';
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',first,'request',reason,10,first);
  ASSERT NOT public.web_recover_company_model('second','m','firm','designer',next_id,'request',reason,10,NULL);
  ASSERT public.web_recover_company_model('second','m','firm','designer',next_id,'request',reason,10,first);
  ASSERT NOT public.web_recover_company_model('third','m','firm','designer',next_id,'approve',NULL,10);
  ASSERT public.web_recover_company_model('primary','m','firm','designer',next_id,'decline',NULL,0);
  ASSERT NOT public.web_recover_company_model('second','m','firm','designer',third,'request',reason,10,first);
  ASSERT public.web_recover_company_model('second','m','firm','designer',third,'request',reason,10,next_id);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',next_id,'approve',NULL,10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',third,'approve',NULL,0);
  ASSERT NOT public.web_recover_company_model('primary','m','other','designer',third,'approve',NULL,10);
  ASSERT NOT public.web_recover_company_model('primary','m','firm','admin',third,'approve',NULL,10);
  x := public.web_company_recoveries('primary','m')->0;
  ASSERT x->>'requestedBy'='second' AND x->>'reason'=reason AND x->>'canDecide'='true';
  ASSERT (x->>'expiresAt')::timestamptz-(x->>'requestedAt')::timestamptz=interval '168 hours';
  ASSERT NOT EXISTS (SELECT FROM public.company_models WHERE model_id='m');
END;
$test$;
RESET ROLE;
DELETE FROM public.organization_co_owners WHERE team_id='firm' AND user_id='second';
INSERT INTO public.organization_co_owners(team_id,user_id) VALUES ('firm','second');
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  reason text := 'I attest that this model belongs to our company.';
  old_id text := 'aaaaaaaa-0000-4000-a000-000000000003';
  fresh text := 'aaaaaaaa-0000-4000-a000-000000000004';
  x jsonb;
BEGIN
  ASSERT NOT public.web_recover_company_model('primary','m','firm','designer',old_id,'approve',NULL,10);
  ASSERT public.web_company_recoveries('primary','m')->0->>'state'='expired';
  ASSERT public.web_recover_company_model('primary','m','firm','designer',fresh,'request',reason,10,old_id);
  ASSERT public.web_recover_company_model('second','m','firm','designer',fresh,'approve',NULL,10);
  ASSERT NOT public.web_recover_company_model('second','m','firm','designer',fresh,'approve',NULL,10);
  ASSERT (SELECT owner_id='primary' FROM public.models WHERE id='m');
  ASSERT (SELECT owner_id='designer' FROM public.model_creations WHERE model_id='m');
  ASSERT (SELECT team_id='firm' AND created_by='designer' FROM public.company_models WHERE model_id='m');
  x := public.web_company_recoveries('primary','m')->0;
  ASSERT x->>'state'='recovered' AND x->>'decidedBy'='second' AND x->>'requestedBy'='primary';
  ASSERT public.web_company_recoveries('admin')='[]';
  DELETE FROM public.models WHERE id='m';
  ASSERT (SELECT count(*)=4 FROM public.company_model_recoveries WHERE model_id='m');
END;
$test$;
-- Each test below starts with a distinct model and a genuine original receipt.
DO $test$
DECLARE
  model text;
  reason text := 'Confirmed by our company records.';
  offer text := 'aaaaaaaa-0000-4000-a000-000000000005';
  pin text;
BEGIN
  FOREACH model IN ARRAY ARRAY['regrant','prior_transfer','fork','aged'] LOOP
    PERFORM public.web_reserve_shared_model('designer',model,model,model,'blank',repeat('a',64),10,'firm','edit');
    PERFORM public.web_finish_model_creation('designer',model,'ready');
    UPDATE public.models SET created_at='2026-12-31T22:00Z' WHERE id=model;
    UPDATE public.team_shares SET created_at='2026-12-31T22:00Z' WHERE model_id=model;
    ASSERT public.web_company_recoveries('primary',model)->0->>'state'='eligible';
  END LOOP;
  ASSERT public.web_recover_company_model('primary','regrant','firm','designer',offer,'request',reason,10);
  ASSERT public.web_company_recoveries('second')->0->>'modelId'='regrant'; -- pending before eligible
  DELETE FROM public.team_shares WHERE model_id='regrant';
  ASSERT public.web_company_recoveries('primary','regrant')='[]';
  INSERT INTO public.team_shares(model_id,team_id,role,shared_by) VALUES ('regrant','firm','edit','designer');
  ASSERT NOT public.web_recover_company_model('second','regrant','firm','designer',offer,'approve',NULL,10);
  ASSERT public.web_company_recoveries('primary','regrant')->0->>'canRequest'='false';

  ASSERT public.web_change_model_share('prior_transfer','designer','outsider','view');
  ASSERT public.web_offer_model_transfer('transfer','prior_transfer','designer','outsider','none')->>'state'='open';
  ASSERT public.web_respond_model_transfer('transfer','designer','cancel',10)->>'state'='cancelled';
  ASSERT public.web_company_recoveries('primary','prior_transfer')='[]';
  ASSERT public.web_change_model_share('fork','designer','outsider','view');
  SELECT grant_id INTO STRICT pin FROM public.model_shares WHERE model_id='fork';
  ASSERT public.web_save_fork_request('outsider','request','ask','fork','designer','outsider',pin,1,NULL,NULL);
  ASSERT public.web_company_recoveries('primary','fork')='[]';

  INSERT INTO public.company_model_recoveries
    (id,model_id,team_id,creator_id,custodian_id,requested_by,reason,requested_at,expires_at)
    VALUES ('aaaaaaaa-0000-4000-a000-000000000006','aged','firm','designer','primary','primary',reason,
      now()-interval '169 hours',now()-interval '1 hour');
  ASSERT public.web_company_recoveries('primary','aged')->0->>'state'='expired';
  ASSERT NOT public.web_recover_company_model('second','aged','firm','designer',
    'aaaaaaaa-0000-4000-a000-000000000006','approve',NULL,10);
END;
$test$;
ROLLBACK;
