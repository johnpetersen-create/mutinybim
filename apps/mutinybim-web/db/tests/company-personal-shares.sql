-- Run after the web migrations on a disposable database.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  g text;
  self_grant text;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.web_manage_personal_share(text,text,text,text,text,text)',
    'public.web_cancel_company_invitation(text,text,text)',
    'public.web_manage_company_fork(text,text,text,text,text,text,bigint,boolean,text,text)'
  ] LOOP
    ASSERT NOT has_function_privilege('anon', fn, 'EXECUTE');
    ASSERT NOT has_function_privilege('authenticated', fn, 'EXECUTE');
  END LOOP;
  INSERT INTO public.users(id,email,display_name,email_confirmed_at)
    SELECT u, u || '@example.invalid', u, now() FROM unnest(ARRAY['admin','owner','guest','member']) u;
  ASSERT public.web_change_organization('owner','{"action":"create","name":"Studio","team":"studio"}');
  INSERT INTO public.team_members(team_id,user_id,role,added_by)
    VALUES ('studio','admin','member','owner'),('studio','member','member','owner');
  INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('studio','admin','admin');
  INSERT INTO public.models(id,owner_id,name) VALUES ('plan','owner','Plan');
  ASSERT public.web_change_organization('owner',
    '{"action":"share","model":"plan","team":"studio","grant":"edit","previous":null}');
  ASSERT public.web_change_model_share('plan','owner','guest','view');
  SELECT grant_id INTO STRICT g FROM public.model_shares WHERE model_id='plan' AND user_id='guest';

  -- An organization share alone confers no authority over personal grants.
  ASSERT NOT public.web_manage_personal_share('admin','plan','guest',g,'view','edit');
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','owner','guest',g,7,true,NULL,NULL);
  ASSERT public.web_create_model_invitation('old','plan','owner','candidate@example.test','edit','old',now()+interval '1 day');
  ASSERT NOT public.web_cancel_company_invitation('admin','plan','old');
  ASSERT public.web_cancel_model_invitation('old','plan','owner');
  ASSERT public.web_adopt_company_model('owner','plan','studio',10);
  ASSERT public.web_create_model_invitation('new','plan','owner','candidate@example.test','edit','new',now()+interval '1 day');
  ASSERT NOT public.web_cancel_company_invitation('member','plan','new');
  ASSERT NOT public.web_cancel_company_invitation('admin','plan','old');
  ASSERT public.web_change_model_share('plan','owner','admin','view');
  SELECT grant_id INTO STRICT self_grant FROM public.model_shares WHERE model_id='plan' AND user_id='admin';
  ASSERT NOT public.web_manage_personal_share('admin','plan','admin',self_grant,'view','edit');
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','owner','admin',self_grant,7,true,NULL,NULL);
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','admin','guest',g,7,true,NULL,NULL);
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','owner','guest',self_grant,7,true,NULL,NULL);
  ASSERT NOT public.web_manage_personal_share('member','plan','guest',g,'view','edit');
  ASSERT public.web_manage_personal_share('admin','plan','guest',g,'view','edit');
  ASSERT NOT public.web_manage_personal_share('admin','plan','guest',g,'view',NULL);
  ASSERT (SELECT actor_user_id='admin' AND target_user_id='guest' AND event_kind='role_changed'
    FROM public.web_model_share_events('plan','owner',1));

  ASSERT public.web_manage_company_fork('admin','copy','plan','owner','guest',g,7,true,NULL,NULL);
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','owner','guest',g,8,false,NULL,NULL);
  ASSERT public.web_manage_company_fork('admin','copy','plan','owner','guest',g,7,false,NULL,NULL);
  ASSERT NOT public.web_manage_company_fork('admin','copy','plan','owner','guest',g,7,true,NULL,NULL);
  ASSERT public.web_manage_company_fork('admin','next','plan','owner','guest',g,7,true,'copy',NULL);

  ASSERT public.web_save_fork_request('guest','request','ask','plan','owner','guest',g,8,NULL,NULL);
  ASSERT NOT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,7,true,NULL,'ask');
  ASSERT public.web_manage_company_fork('admin',NULL,'plan','owner','guest',g,8,false,NULL,'ask');
  ASSERT NOT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,8,true,NULL,'ask');
  ASSERT (SELECT id='next' AND revision=7 FROM public.web_fork_permissions('guest'));
  ASSERT public.web_save_fork_request('guest','request','again','plan','owner','guest',g,8,'ask',NULL);
  ASSERT NOT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,8,true,NULL,'ask');
  ASSERT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,8,true,NULL,'again');
  ASSERT (SELECT id='again' AND state='approved' FROM public.web_fork_requests('guest'));
  ASSERT (SELECT id='approved' AND revision=8 FROM public.web_fork_permissions('guest'));

  DELETE FROM public.organization_permissions WHERE team_id='studio' AND user_id='admin';
  ASSERT NOT public.web_manage_personal_share('admin','plan','guest',g,'edit',NULL);
  ASSERT NOT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,8,false,NULL,NULL);
  INSERT INTO public.organization_permissions(team_id,user_id,permission) VALUES ('studio','admin','share');
  ASSERT NOT public.web_manage_personal_share('admin','plan','guest',g,'edit',NULL);
  ASSERT NOT public.web_manage_company_fork('admin','approved','plan','owner','guest',g,8,false,NULL,NULL);
  ASSERT NOT public.web_cancel_company_invitation('admin','plan','new');
  UPDATE public.organization_permissions SET permission='admin' WHERE team_id='studio' AND user_id='admin';
  ASSERT public.web_cancel_company_invitation('admin','plan','new');
  ASSERT NOT public.web_cancel_company_invitation('admin','plan','new');
  ASSERT (SELECT state='cancelled' AND answered_at IS NOT NULL FROM public.model_invitations WHERE id='new');
  ASSERT public.web_manage_personal_share('admin','plan','guest',g,'edit',NULL);
  ASSERT (SELECT actor_user_id='admin' AND event_kind='removed' FROM public.web_model_share_events('plan','owner',1));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('guest'));
  ASSERT public.web_change_model_share('plan','owner','guest','edit');
  ASSERT NOT public.web_manage_personal_share('admin','plan','guest',g,'edit',NULL);
  ASSERT NOT public.web_manage_company_fork('admin','revive','plan','owner','guest',g,8,true,NULL,NULL);
END;
$test$;
ROLLBACK;
