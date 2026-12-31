-- Disposable database with the hosted web migrations applied.
BEGIN;
DO $test$
DECLARE
  actor text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.private_estimates'::regclass) THEN
    RAISE EXCEPTION 'private estimates need row security';
  END IF;
  FOREACH actor IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(actor, 'public.private_estimates', 'SELECT, INSERT, UPDATE, DELETE')
      OR has_function_privilege(actor, 'public.web_read_private_estimate(text,text,text,text)', 'EXECUTE')
      OR has_function_privilege(actor, 'public.web_replace_private_estimate(text,text,text,text,jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'estimate data exposed to %', actor;
    END IF;
  END LOOP;
END
$test$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a text := 'estimate-a'; b text := 'estimate-b'; m text := 'estimate-model';
  book jsonb := '{"rates":[{"amount":123}]}';
  first_write jsonb;
  cleared jsonb;
  absent jsonb := '{"revision":"0","book":null}';
BEGIN
  INSERT INTO public.users(id,email,display_name) VALUES (a,'estimate-a@example.test','A'),(b,'estimate-b@example.test','B');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,a,'Example');
  first_write := public.web_replace_private_estimate(a,m,'main','0',book);
  IF first_write->>'revision' IS NULL
    OR public.web_read_private_estimate(a,m,'main',NULL) IS DISTINCT FROM first_write || jsonb_build_object('book',book)
    OR public.web_read_private_estimate(a,m,'main',first_write->>'revision') IS DISTINCT FROM first_write || '{"book":null}'::jsonb
    OR public.web_read_private_estimate(b,m,'main',NULL) IS DISTINCT FROM absent
    OR public.web_read_private_estimate(a,m,'other',NULL) IS DISTINCT FROM absent
    OR public.web_replace_private_estimate(b,m,'main',first_write->>'revision',book) IS NOT NULL THEN
    RAISE EXCEPTION 'estimate storage or isolation failed';
  END IF;
  cleared := public.web_replace_private_estimate(a,m,'main',first_write->>'revision',NULL);
  IF cleared->>'revision' IS NULL OR cleared = first_write
    OR public.web_replace_private_estimate(a,m,'main','0',book) IS NOT NULL
    OR public.web_replace_private_estimate(a,m,'main',first_write->>'revision',book) IS NOT NULL
    OR public.web_read_private_estimate(a,m,'main',NULL) IS DISTINCT FROM cleared || '{"book":null}'::jsonb THEN
    RAISE EXCEPTION 'stale save after clear';
  END IF;
  DELETE FROM public.models WHERE id = m;
  IF public.web_read_private_estimate(a,m,'main',NULL) IS DISTINCT FROM absent THEN
    RAISE EXCEPTION 'model deletion left private data';
  END IF;
END
$test$;
ROLLBACK;
