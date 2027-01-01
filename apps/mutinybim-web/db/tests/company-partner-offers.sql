-- Run against a disposable database with web migrations.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  g text;
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.company_partner_offers','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.live_company_offers','SELECT');
    ASSERT NOT has_function_privilege(role_name,'public.web_offer_company_partner(text,text,text,text,boolean)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_company_partner_offers(text,text)','EXECUTE');
  END LOOP;
  INSERT INTO public.users(id,email,display_name,email_confirmed_at)
    SELECT u,u||'@example.invalid',u,now() FROM unnest(ARRAY['owner','agent','guest','outside']) u;
  INSERT INTO public.teams(id,name,owner_id) VALUES ('firm','Firm','owner'),('target','Target','guest');
  INSERT INTO public.team_members(team_id,user_id,role) VALUES ('target','agent','member'),('target','outside','member');
  INSERT INTO public.models(id,owner_id,name) VALUES ('lab','owner','Lab');
  INSERT INTO public.team_shares(model_id,team_id,role) VALUES ('lab','firm','edit');
  ASSERT public.web_change_model_share('lab','owner','agent','view');
  SELECT grant_id INTO STRICT g FROM public.model_shares WHERE model_id='lab' AND user_id='agent';
  INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('target','agent','admin');
  ASSERT NOT public.web_offer_company_partner('agent','lab','target',g,true); -- personal model
  ASSERT public.web_adopt_company_model('owner','lab','firm',5);
  ASSERT NOT public.web_offer_company_partner('guest','lab','target',g,true);
  ASSERT NOT public.web_change_company_partner('owner','lab','target',NULL,'view');
  ASSERT public.web_offer_company_partner('agent','lab','target',g,true);
  ASSERT NOT public.web_offer_company_partner('agent','lab','target',g,true);
  ASSERT public.web_company_partner_offers('owner','lab')=jsonb_build_array(jsonb_build_object(
    'team','target','name','Target','grantId',g,'offeredBy','agent'));
  ASSERT public.web_company_partner_offers('agent','lab')=public.web_company_partner_offers('owner','lab');
  ASSERT public.web_company_partner_offers('guest','lab')='[]';
  ASSERT public.web_access_to('outside','lab') IS NULL;
  ASSERT public.web_change_company_partner('owner','lab','target',NULL,'view');
  ASSERT public.web_offer_company_partner('agent','lab','target',g,false);
  ASSERT NOT public.web_change_company_partner('owner','lab','target','view','edit');
  ASSERT public.web_offer_company_partner('agent','lab','target',g,true);
  DELETE FROM public.organization_permissions WHERE user_id='agent';
  INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('target','agent','admin');
  ASSERT public.web_company_partner_offers('owner','lab')='[]';
  ASSERT public.web_offer_company_partner('agent','lab','target',g,true);
  ASSERT public.web_change_company_partner('owner','lab','target','view','edit');
  ASSERT public.web_change_model_share('lab','owner','agent',NULL);
  ASSERT public.web_company_partner_offers('owner','lab')='[]';
  ASSERT public.web_access_to('outside','lab')->>'role'='edit';
  ASSERT NOT public.web_offer_company_partner('agent','lab','target',g,true);
END;
$test$;
ROLLBACK;
