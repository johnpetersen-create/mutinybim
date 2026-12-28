-- Disposable database, all web migrations applied. Run with psql -X -v ON_ERROR_STOP=1.
-- A person's "reviewed up to here" marker: one row per person and model, private to the service role.
BEGIN;
DO $test$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.main_review_markers'::regclass) THEN
    RAISE EXCEPTION 'row-level security is off';
  END IF;
  IF has_table_privilege('anon','public.main_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.main_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.main_review_markers','INSERT')
    OR has_table_privilege('authenticated','public.main_review_markers','UPDATE') THEN
    RAISE EXCEPTION 'review markers exposed to clients';
  END IF;
  IF NOT has_table_privilege('service_role','public.main_review_markers','INSERT') THEN
    RAISE EXCEPTION 'the service role cannot write markers';
  END IF;
END
$test$;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a text := 'marker-a'; b text := 'marker-b'; m text := 'marker-model';
BEGIN
  INSERT INTO public.users(id,email,display_name) VALUES (a,'ma@example.test','A'),(b,'mb@example.test','B');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,a,'Marked');
  INSERT INTO public.main_review_markers(user_id,model_id,version_id,revision) VALUES (a,m,'v1',1),(b,m,'v2',2);
  -- One marker per person and model: a second write replaces the first.
  INSERT INTO public.main_review_markers(user_id,model_id,version_id,revision) VALUES (a,m,'v3',3)
    ON CONFLICT (user_id,model_id) DO UPDATE SET version_id = excluded.version_id, revision = excluded.revision;
  IF (SELECT count(*) FROM public.main_review_markers WHERE model_id = m) <> 2
    OR (SELECT version_id FROM public.main_review_markers WHERE user_id = a AND model_id = m) <> 'v3'
    OR (SELECT version_id FROM public.main_review_markers WHERE user_id = b AND model_id = m) <> 'v2' THEN
    RAISE EXCEPTION 'markers mixed between people';
  END IF;
  BEGIN
    INSERT INTO public.main_review_markers(user_id,model_id,version_id,revision) VALUES (b,m,'',4)
      ON CONFLICT (user_id,model_id) DO UPDATE SET version_id = excluded.version_id;
    RAISE EXCEPTION 'an empty version id was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.main_review_markers(user_id,model_id,version_id,revision) VALUES (b,m,'v5',-1)
      ON CONFLICT (user_id,model_id) DO UPDATE SET revision = excluded.revision;
    RAISE EXCEPTION 'a negative revision was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- Deleting the person or the model removes their markers.
  DELETE FROM public.users WHERE id = b;
  IF EXISTS (SELECT FROM public.main_review_markers WHERE user_id = b) THEN RAISE EXCEPTION 'marker outlived its person'; END IF;
  DELETE FROM public.models WHERE id = m;
  IF EXISTS (SELECT FROM public.main_review_markers WHERE model_id = m) THEN RAISE EXCEPTION 'marker outlived its model'; END IF;
END
$test$;
ROLLBACK;
