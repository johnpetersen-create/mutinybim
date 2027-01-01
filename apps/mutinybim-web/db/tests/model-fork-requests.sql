-- Run after the web migrations on a disposable database.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  g text;
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.model_fork_requests','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(role_name,'public.web_fork_requests(text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,
      'public.web_save_fork_request(text,text,text,text,text,text,text,bigint,text,text)','EXECUTE');
  END LOOP;
  INSERT INTO public.users (id,email,display_name,email_confirmed_at)
    SELECT u, u || '@example.invalid', u, now() FROM unnest(ARRAY['owner','reader','other']) u;
  INSERT INTO public.models (id,owner_id,name) VALUES ('source','owner','School');
  ASSERT public.web_change_model_share('source','owner','reader','view');
  SELECT grant_id INTO STRICT g FROM public.model_shares WHERE model_id='source' AND user_id='reader';
  ASSERT NOT public.web_save_fork_request('other','request','a','source','owner','reader',g,1,NULL,NULL);
  ASSERT NOT public.web_save_fork_request('reader','request','a','source','owner','reader','gone',1,NULL,NULL);
  ASSERT public.web_save_fork_request('reader','request','a','source','owner','reader',g,1,NULL,NULL);
  ASSERT NOT public.web_save_fork_request('reader','request','b','source','owner','reader',g,1,'a',NULL);
  ASSERT (SELECT state='pending' AND id='a' AND revision=1 AND "grantId"=g FROM public.web_fork_requests('owner'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_requests('other'));
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));
  ASSERT NOT public.web_save_fork_request('reader','approve','a','source','owner','reader',g,1,NULL,'pin1');
  ASSERT NOT public.web_save_fork_request('owner','approve','a','source','owner','reader',g,2,NULL,'pin1');
  ASSERT public.web_save_fork_request('reader','cancel','a','source','owner','reader',g,1,NULL,NULL);
  ASSERT NOT public.web_save_fork_request('owner','approve','a','source','owner','reader',g,1,NULL,'pin1');
  ASSERT NOT public.web_save_fork_request('reader','request','b','source','owner','reader',g,1,NULL,NULL);
  ASSERT public.web_save_fork_request('reader','request','b','source','owner','reader',g,1,'a',NULL);
  ASSERT public.web_save_fork_request('owner','decline','b','source','owner','reader',g,1,NULL,NULL);
  ASSERT (SELECT state='declined' FROM public.web_fork_requests('reader'));

  ASSERT public.web_save_fork_request('reader','request','c','source','owner','reader',g,1,'b',NULL);
  ASSERT public.web_save_fork_request('reader','request','d','source','owner','reader',g,2,'c',NULL);
  ASSERT NOT public.web_save_fork_request('owner','approve','c','source','owner','reader',g,1,NULL,'pin1');
  ASSERT public.web_save_fork_request('owner','approve','d','source','owner','reader',g,2,NULL,'pin2');
  ASSERT (SELECT state='approved' FROM public.web_fork_requests('reader'));
  ASSERT (SELECT id='pin2' AND revision=2 FROM public.web_fork_permissions('reader'));
  ASSERT NOT public.web_save_fork_request('reader','request','e','source','owner','reader',g,2,'d',NULL);
  ASSERT public.web_save_fork_request('reader','request','e','source','owner','reader',g,3,'d',NULL);
  ASSERT public.web_save_fork_request('owner','approve','e','source','owner','reader',g,3,NULL,'pin3');
  ASSERT (SELECT id='pin3' AND revision=3 FROM public.web_fork_permissions('reader'));
  ASSERT public.web_set_fork_permission('pin3','source','owner','reader',g,3,false,NULL);
  ASSERT NOT public.web_save_fork_request('owner','approve','e','source','owner','reader',g,3,NULL,'replay');

  -- A direct grant closes the pending request even when the owner later stops permission.
  ASSERT public.web_save_fork_request('reader','request','f','source','owner','reader',g,3,'e',NULL);
  ASSERT public.web_set_fork_permission('direct','source','owner','reader',g,3,true,'pin3');
  ASSERT public.web_set_fork_permission('direct','source','owner','reader',g,3,false,NULL);
  ASSERT NOT public.web_save_fork_request('owner','approve','f','source','owner','reader',g,3,NULL,'late');
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_permissions('reader'));

  ASSERT public.web_save_fork_request('reader','request','g','source','owner','reader',g,4,'f',NULL);
  ASSERT public.web_change_model_share('source','owner','reader',NULL);
  ASSERT public.web_change_model_share('source','owner','reader','edit');
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_requests('owner'));
  ASSERT NOT public.web_save_fork_request('owner','approve','g','source','owner','reader',g,4,NULL,'late');
  SELECT grant_id INTO STRICT g FROM public.model_shares WHERE model_id='source' AND user_id='reader';
  ASSERT public.web_save_fork_request('reader','request','h','source','owner','reader',g,4,NULL,NULL);
  UPDATE public.models SET owner_id='other' WHERE id='source';
  UPDATE public.models SET owner_id='owner' WHERE id='source';
  ASSERT NOT EXISTS (SELECT FROM public.web_fork_requests('reader'));
  ASSERT NOT public.web_save_fork_request('owner','approve','h','source','owner','reader',g,4,NULL,'late');
END;
$test$;
ROLLBACK;
