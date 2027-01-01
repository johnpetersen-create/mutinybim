-- Apply after the web migrations in a disposable database.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    ASSERT NOT has_table_privilege(role_name,'public.reconciliation_unlinks','SELECT,INSERT,UPDATE,DELETE');
    ASSERT NOT has_function_privilege(role_name,'public.web_relink_reviewed_source()','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_reconciliation_unlinked(text,text)','EXECUTE');
    ASSERT NOT has_function_privilege(role_name,'public.web_unlink_reconciliation_source(text,text,text)','EXECUTE');
  END LOOP;
  INSERT INTO public.users (id,email,display_name,email_confirmed_at)
    SELECT u, u || '@example.invalid', u, now() FROM unnest(ARRAY['editor','owner']) u;
  INSERT INTO public.models (id,owner_id,name)
    VALUES ('source','owner','Architecture'), ('dest','owner','Engineering');

  ASSERT NOT public.web_unlink_reconciliation_source('editor','dest','source');
  ASSERT public.web_change_model_share('dest','owner','editor','edit');
  ASSERT NOT public.web_unlink_reconciliation_source('editor','dest','dest');
  ASSERT NOT public.web_unlink_reconciliation_source('editor','dest','');
  ASSERT public.web_unlink_reconciliation_source('editor','dest','source');
  ASSERT public.web_unlink_reconciliation_source('editor','dest','source');
  ASSERT public.web_unlink_reconciliation_source('editor','dest','deleted');
  ASSERT public.web_reconciliation_unlinked('editor','dest') = '["deleted","source"]'::jsonb;
  ASSERT public.web_reconciliation_unlinked('owner','dest') = '[]'::jsonb;
  ASSERT NOT public.web_save_reconciliation_review('editor','dest','source',10,2);
  ASSERT public.web_change_model_share('source','owner','editor','edit');
  ASSERT public.web_save_reconciliation_review('editor','dest','source',10,2);
  ASSERT public.web_reconciliation_unlinked('editor','dest') = '["deleted"]'::jsonb;
  ASSERT public.web_save_reconciliation_review('owner','dest','source',8,2);
  ASSERT public.web_change_model_share('source','owner','editor',NULL);
  ASSERT public.web_unlink_reconciliation_source('editor','dest','source');
  ASSERT public.web_access_to('editor','source') IS NULL;
  ASSERT NOT public.web_save_reconciliation_review('editor','dest','source',11,2);
  ASSERT public.web_change_model_share('source','owner','editor','edit');
  ASSERT public.web_reconciliation_reviews('editor','dest') = '[]'::jsonb;
  ASSERT public.web_reconciliation_reviews('owner','dest') =
    '[{"source":"source","revision":8,"destinationRevision":2}]'::jsonb;
  ASSERT NOT public.web_save_reconciliation_review('editor','dest','source',9,2);
  ASSERT public.web_reconciliation_unlinked('editor','dest') = '["deleted","source"]'::jsonb;
  ASSERT public.web_save_reconciliation_review('editor','dest','source',10,2);
  ASSERT public.web_reconciliation_unlinked('editor','dest') = '["deleted"]'::jsonb;
  ASSERT public.web_reconciliation_reviews('editor','dest') =
    '[{"source":"source","revision":10,"destinationRevision":2}]'::jsonb;
  ASSERT public.web_change_model_share('dest','owner','editor',NULL);
  ASSERT public.web_change_model_share('dest','owner','editor','view');
  ASSERT public.web_reconciliation_unlinked('editor','dest') = '[]'::jsonb;
  ASSERT NOT public.web_unlink_reconciliation_source('editor','dest','source');
  DELETE FROM public.models WHERE id='dest';
  ASSERT NOT EXISTS (SELECT FROM public.reconciliation_unlinks WHERE user_id='editor');
END;
$test$;
ROLLBACK;
