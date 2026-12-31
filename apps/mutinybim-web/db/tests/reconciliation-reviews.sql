-- Apply after the web migrations in a disposable database.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  role_name text;
  direct_grant text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.reconciliation_reviews','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(role_name,'public.web_reconciliation_reviews(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,
      'public.web_save_reconciliation_review(text,text,text,bigint,bigint)','EXECUTE');
  END LOOP;
  INSERT INTO public.users (id,email,display_name,email_confirmed_at)
    SELECT u, u || '@example.invalid', u, now() FROM unnest(ARRAY['engineer','architect']) u;
  INSERT INTO public.models (id,owner_id,name)
    VALUES ('a','architect','Architecture'), ('b','engineer','Engineering');

  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',0,0);
  ASSERT public.web_change_model_share('a','architect','engineer','view');
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',0,0);
  SELECT grant_id INTO STRICT direct_grant FROM public.model_shares WHERE model_id='a' AND user_id='engineer';
  ASSERT public.web_update_model_share_role('a','engineer','architect',direct_grant,'edit');
  ASSERT public.web_save_reconciliation_review('engineer','b','a',0,0);
  ASSERT public.web_save_reconciliation_review('engineer','b','a',12,2);
  ASSERT public.web_save_reconciliation_review('engineer','b','a',12,2);
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',11,3);
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',13,1);
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','b',1,1);
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',9007199254740992,2);
  ASSERT public.web_reconciliation_reviews('engineer','b') =
    '[{"source":"a","revision":12,"destinationRevision":2}]'::jsonb;
  ASSERT public.web_reconciliation_reviews('engineer','a') = '[]'::jsonb;
  ASSERT public.web_save_reconciliation_review('engineer','a','b',2,12);
  ASSERT public.web_change_model_share('b','engineer','architect','edit');
  ASSERT public.web_reconciliation_reviews('architect','b') = '[]'::jsonb;

  ASSERT public.web_change_model_share('a','architect','engineer',NULL);
  ASSERT public.web_reconciliation_reviews('engineer','b') = '[]'::jsonb;
  ASSERT public.web_reconciliation_reviews('engineer','a') = '[]'::jsonb;
  ASSERT NOT public.web_save_reconciliation_review('engineer','b','a',14,3);
  ASSERT NOT public.web_save_reconciliation_review('engineer','a','b',3,14);
  ASSERT public.web_access_to('engineer','a') IS NULL;
  DELETE FROM public.models WHERE id='a';
  ASSERT NOT EXISTS (SELECT FROM public.reconciliation_reviews WHERE user_id='engineer');
END;
$test$;
ROLLBACK;
