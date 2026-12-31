-- Apply after the web migrations in a disposable database.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  share_id text;
  first_pin text := gen_random_uuid()::text;
  next_pin text := gen_random_uuid()::text;
  next_share text;
  digest text := repeat('a', 64);
  receipt jsonb;
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.model_fork_permissions','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_table_privilege(role_name,'public.model_fork_origins','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(role_name,'public.web_fork_permissions(text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_fork_origins(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_previous_fork_permissions(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,
      'public.web_set_fork_permission(text,text,text,text,text,bigint,boolean,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,
      'public.web_reserve_model_fork(text,text,text,text,text,text,integer,text,text,text,text,text,bigint)','EXECUTE');
  END LOOP;

  INSERT INTO public.users (id,email,display_name,email_confirmed_at)
    SELECT u, u || '@example.invalid', u, now() FROM unnest(ARRAY['owner','reader','other']) u;
  INSERT INTO public.models (id,owner_id,name) VALUES ('source','owner','School');
  ASSERT public.web_change_model_share('source','owner','reader','view');
  SELECT grant_id INTO STRICT share_id FROM public.model_shares WHERE model_id='source' AND user_id='reader';
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,1,
    first_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','other','reader',share_id,7,true,NULL);
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','other',share_id,7,true,NULL);
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','reader','expired',7,true,NULL);

  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,true,'expired');
  ASSERT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,true,NULL);
  ASSERT NOT EXISTS (SELECT FROM public.web_previous_fork_permissions('owner','source'));
  ASSERT NOT public.web_set_fork_permission('overwrite','source','owner','reader',share_id,8,true,NULL);
  ASSERT public.web_update_model_share_role('source','reader','owner',share_id,'edit');
  ASSERT (SELECT id=first_pin AND "grantId"=share_id AND "ownerId"='owner' AND "modelId"='source'
      AND "recipientId"='reader' AND revision=7 FROM public.web_fork_permissions('reader'));
  ASSERT EXISTS (SELECT FROM public.web_fork_permissions('owner'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('other'));
  ASSERT NOT public.web_set_fork_permission('stale','source','owner','reader',share_id,7,false,NULL);
  ASSERT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,false,NULL);
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,false,NULL);
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('owner'));
  ASSERT NOT EXISTS (SELECT FROM public.web_previous_fork_permissions('reader','source'));
  ASSERT NOT EXISTS (SELECT FROM public.web_previous_fork_permissions('owner','other'));
  ASSERT (SELECT "grantId"=share_id AND "permissionId"=first_pin
    FROM public.web_previous_fork_permissions('owner','source'));
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,1,
    first_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT NOT public.web_set_fork_permission(next_pin,'source','owner','reader',share_id,7,true,NULL);
  ASSERT NOT public.web_set_fork_permission(next_pin,'source','owner','reader',share_id,7,true,'expired');
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,true,first_pin);
  ASSERT public.web_set_fork_permission(next_pin,'source','owner','reader',share_id,7,true,first_pin);
  ASSERT NOT EXISTS (SELECT FROM public.web_previous_fork_permissions('owner','source'));
  ASSERT NOT public.web_set_fork_permission(first_pin,'source','owner','reader',share_id,7,false,NULL);
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,1,
    first_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,1,
    next_pin,'source','owner','reader',share_id,8) = '"conflict"'::jsonb;
  ASSERT public.web_reserve_model_fork('other','key','copy','School B','blank',digest,1,
    next_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','sample',digest,1,
    next_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,0,
    next_pin,'source','owner','reader',share_id,7) = '"quota"'::jsonb;
  ASSERT NOT EXISTS (SELECT FROM public.model_creations WHERE owner_id='reader');
  ASSERT NOT EXISTS (SELECT FROM public.model_fork_origins WHERE recipient_id='reader');

  receipt := public.web_reserve_model_fork('reader','key','copy','School B','blank',digest,1,
    next_pin,'source','owner','reader',share_id,7);
  ASSERT receipt->>'state'='reserved' AND receipt->>'model_id'='copy';
  ASSERT public.web_reserve_model_fork('reader','key','retry','School B','blank',digest,1,
    next_pin,'source','owner','reader',share_id,7) = receipt;
  PERFORM public.web_finish_model_creation('reader','key','ready');
  ASSERT (SELECT "copyId"='copy' AND "modelId"='source' AND revision=7 AND name='School'
    FROM public.web_fork_origins('reader',NULL));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_origins('owner','copy'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_origins('reader','plain'));
  PERFORM public.web_reserve_model_creation('reader','ordinary','plain','School B','blank',digest,2);
  ASSERT public.web_reserve_model_fork('reader','ordinary','othercopy','School B','blank',digest,3,
    next_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT NOT EXISTS (SELECT FROM public.model_fork_origins WHERE copy_id='plain');

  ASSERT public.web_set_fork_permission(next_pin,'source','owner','reader',share_id,7,false,NULL);
  ASSERT NOT public.web_set_fork_permission('old','source','owner','reader',share_id,8,true,first_pin);
  ASSERT (SELECT "permissionId"=next_pin FROM public.web_previous_fork_permissions('owner','source'));
  ASSERT EXISTS (SELECT FROM public.web_fork_origins('reader','copy'));
  ASSERT public.web_change_model_share('source','owner','reader',NULL);
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_origins('reader','copy'));
  ASSERT NOT EXISTS (SELECT FROM public.web_previous_fork_permissions('owner','source'));
  ASSERT public.web_change_model_share('source','owner','reader','edit');
  SELECT grant_id INTO STRICT next_share FROM public.model_shares WHERE model_id='source' AND user_id='reader';
  ASSERT next_share <> share_id;
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_origins('reader','copy'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));
  ASSERT public.web_reserve_model_fork('reader','late','late','School C','blank',digest,3,
    next_pin,'source','owner','reader',share_id,7) = '"conflict"'::jsonb;
  ASSERT public.web_set_fork_permission('again','source','owner','reader',next_share,7,true,NULL);
  UPDATE public.models SET owner_id='other' WHERE id='source';
  UPDATE public.models SET owner_id='owner' WHERE id='source';
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));
  DELETE FROM public.models WHERE id='source';
  ASSERT EXISTS (SELECT FROM public.models WHERE id='copy' AND owner_id='reader');
  ASSERT EXISTS (SELECT FROM public.model_fork_origins WHERE copy_id='copy' AND permission_id=next_pin
    AND grant_id=share_id AND model_id='source' AND owner_id='owner' AND recipient_id='reader' AND revision=7);
END;
$test$;
ROLLBACK;
