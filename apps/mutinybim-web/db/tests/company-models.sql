-- Disposable database after the web migrations.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  h text := repeat('a',64);
  role_name text;
  receipt jsonb;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.company_models','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(role_name,'public.web_company_models(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_adopt_company_model(text,text,text,integer)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_change_company_partner(text,text,text,text,text)','EXECUTE');
  END LOOP;
  INSERT INTO public.users(id,email,display_name,email_confirmed_at)
    SELECT u,u||'@example.invalid',u,now() FROM unnest(ARRAY['owner','designer','partner','outside']) u;
  INSERT INTO public.teams(id,name,owner_id) VALUES ('firm','Firm','owner'),('client','Client','partner');
  INSERT INTO public.team_members(team_id,user_id,role) VALUES ('firm','designer','member'),('client','designer','member');

  ASSERT public.web_company_custodian('outside','firm') IS NULL;
  ASSERT public.web_reserve_company_model('outside','key','x','X','blank',h,1,'firm')='"conflict"';
  receipt := public.web_reserve_company_model('designer','key','m','School','blank',h,1,'firm');
  ASSERT receipt->>'company_custodian'='owner' AND receipt->>'owner_id'='designer';
  ASSERT public.web_account_model_slots('owner')=1 AND public.web_account_model_slots('designer')=0;
  ASSERT public.web_reserve_company_model('designer','key','m2','School','blank',h,1,'firm')=receipt;
  ASSERT public.web_reserve_model_creation('owner','key','m2','School','blank',h,1)='"quota"';
  ASSERT public.web_finish_model_creation('designer','key','ready')->>'state'='ready';
  ASSERT public.web_finish_model_creation('designer','key','ready')->>'state'='ready';
  ASSERT public.web_access_to('designer','m')->>'role'='edit' AND public.web_access_to('owner','m')->>'owner_id'='owner';
  ASSERT public.web_company_models('outside',NULL)='{}';
  ASSERT public.web_company_models('owner','m')->'m'='{"team":"firm","name":"Firm","creatorId":"designer","canManage":true}';
  ASSERT NOT public.web_change_organization('owner','{"action":"share","team":"firm","model":"m","previous":"edit","grant":null}');
  ASSERT NOT public.web_change_company_partner('owner','m','firm','edit','view');
  ASSERT NOT public.web_change_company_partner('designer','m','client',NULL,'view');
  ASSERT NOT public.web_change_company_partner('owner','m','client',NULL,'view');
  INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('firm','designer','share');
  ASSERT NOT public.web_change_company_partner('designer','m','client',NULL,'view');
  UPDATE public.organization_permissions SET permission='admin' WHERE user_id='designer' AND team_id='firm';
  ASSERT public.web_change_company_partner('designer','m','client',NULL,'view');
  ASSERT NOT public.web_change_company_partner('designer','m','client',NULL,'edit');
  ASSERT public.web_company_models('partner','m')->'m'->>'creatorId'='';
  ASSERT jsonb_array_length(public.web_company_partners('partner','m'))=0;
  ASSERT jsonb_array_length(public.web_company_partners('designer','m'))=2;
  ASSERT public.web_change_company_partner('designer','m','client','view','edit');
  DELETE FROM public.team_members WHERE team_id='client' AND user_id='designer';
  ASSERT public.web_change_company_partner('designer','m','client','edit','view');
  ASSERT NOT public.web_change_company_partner('designer','m','client','view','edit');
  ASSERT public.web_change_company_partner('designer','m','client','view',NULL);
  ASSERT public.web_company_models('partner','m')='{}';

  INSERT INTO public.models(id,owner_id,name) VALUES ('old','designer','Lab');
  INSERT INTO public.team_shares(model_id,team_id,role) VALUES ('old','firm','edit');
  ASSERT NOT public.web_adopt_company_model('owner','old','firm',5);
  ASSERT NOT public.web_adopt_company_model('designer','old','firm',1);
  ASSERT public.web_change_model_share('old','designer','partner','edit');
  ASSERT public.web_offer_model_transfer('transfer','old','designer','partner','none')->>'state'='open';
  ASSERT NOT public.web_can_adopt_company_model('designer','old','firm',5);
  ASSERT NOT public.web_adopt_company_model('designer','old','firm',5);
  ASSERT public.web_respond_model_transfer('transfer','designer','cancel',5)->>'state'='cancelled';
  ASSERT public.web_can_adopt_company_model('designer','old','firm',5);
  ASSERT public.web_adopt_company_model('designer','old','firm',5);
  ASSERT public.web_access_to('partner','old')->>'role'='edit';
  ASSERT public.web_offer_model_transfer('new','old','owner','partner','none')='"unavailable"';
  ASSERT NOT public.web_adopt_company_model('owner','old','firm',5);

  ASSERT public.web_change_model_share('m','owner','outside','view');
  ASSERT public.web_save_fork_request('outside','request','ask','m','owner','outside',
    (SELECT grant_id FROM public.model_shares WHERE model_id='m' AND user_id='outside'),1,NULL,NULL);
  ASSERT public.web_company_fork_inbox('designer')->0->>'id'='ask';
  ASSERT public.web_company_fork_inbox('owner')='[]' AND public.web_company_fork_inbox('partner')='[]';
  PERFORM public.web_reserve_company_model('designer','drift','lost','Library','blank',h,5,'firm');
  DELETE FROM public.team_members WHERE user_id='designer';
  ASSERT public.web_company_fork_inbox('designer')='[]';
  ASSERT public.web_access_to('designer','m') IS NULL AND public.web_company_models('designer',NULL)='{}';
  INSERT INTO public.team_members(team_id,user_id,role) VALUES ('firm','designer','member');
  ASSERT public.web_finish_model_creation('designer','drift','ready')->>'state'='abandoned';
  ASSERT NOT EXISTS(SELECT FROM public.models WHERE id='lost');
  ASSERT public.web_account_model_slots('owner')=2;
  DELETE FROM public.models WHERE id='m';
  ASSERT NOT EXISTS(SELECT FROM public.company_models WHERE model_id='m');
END;
$test$;
ROLLBACK;
