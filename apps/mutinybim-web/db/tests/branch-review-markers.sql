-- Disposable database, all web migrations applied. Run with psql -X -v ON_ERROR_STOP=1.
-- A person's "reviewed up to here" marker on a branch or named copy: one row per person, model and branch, private to the service role.
BEGIN;
DO $test$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.branch_review_markers'::regclass) THEN
    RAISE EXCEPTION 'row-level security is off';
  END IF;
  IF has_table_privilege('anon','public.branch_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.branch_review_markers','SELECT')
    OR has_table_privilege('authenticated','public.branch_review_markers','INSERT')
    OR has_table_privilege('authenticated','public.branch_review_markers','UPDATE')
    OR has_table_privilege('authenticated','public.branch_review_markers','DELETE') THEN
    RAISE EXCEPTION 'branch review markers exposed to clients';
  END IF;
  IF NOT has_table_privilege('service_role','public.branch_review_markers','INSERT') THEN
    RAISE EXCEPTION 'the service role cannot write branch markers';
  END IF;
END
$test$;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a text := 'branch-marker-a'; b text := 'branch-marker-b'; m text := 'branch-marker-model';
BEGIN
  INSERT INTO public.users(id,email,display_name) VALUES (a,'bma@example.test','A'),(b,'bmb@example.test','B');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,a,'Marked');
  INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision)
    VALUES (a,m,'branch-1','v1',1),(a,m,'copy-2','v2',2),(b,m,'branch-1','v3',3);
  -- One marker per person, model and branch: updating one branch leaves other branches and people alone.
  INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision) VALUES (a,m,'branch-1','v4',4)
    ON CONFLICT (user_id,model_id,branch_id) DO UPDATE SET version_id = excluded.version_id, revision = excluded.revision;
  IF (SELECT count(*) FROM public.branch_review_markers WHERE model_id = m) <> 3
    OR (SELECT version_id FROM public.branch_review_markers WHERE user_id = a AND model_id = m AND branch_id = 'branch-1') <> 'v4'
    OR (SELECT version_id FROM public.branch_review_markers WHERE user_id = a AND model_id = m AND branch_id = 'copy-2') <> 'v2'
    OR (SELECT version_id FROM public.branch_review_markers WHERE user_id = b AND model_id = m AND branch_id = 'branch-1') <> 'v3' THEN
    RAISE EXCEPTION 'branch markers mixed between people or branches';
  END IF;
  BEGIN
    INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision) VALUES (b,m,'','v5',4);
    RAISE EXCEPTION 'an empty branch id was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision) VALUES (b,m,'bad~branch','v5',4);
    RAISE EXCEPTION 'an invalid branch id was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision) VALUES (b,m,'branch-1','',4)
      ON CONFLICT (user_id,model_id,branch_id) DO UPDATE SET version_id = excluded.version_id;
    RAISE EXCEPTION 'an empty version id was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.branch_review_markers(user_id,model_id,branch_id,version_id,revision) VALUES (b,m,'branch-1','v5',-1)
      ON CONFLICT (user_id,model_id,branch_id) DO UPDATE SET revision = excluded.revision;
    RAISE EXCEPTION 'a negative revision was kept';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- Deleting the person or the model removes their branch markers.
  DELETE FROM public.users WHERE id = b;
  IF EXISTS (SELECT FROM public.branch_review_markers WHERE user_id = b) THEN RAISE EXCEPTION 'branch marker outlived its person'; END IF;
  DELETE FROM public.models WHERE id = m;
  IF EXISTS (SELECT FROM public.branch_review_markers WHERE model_id = m) THEN RAISE EXCEPTION 'branch marker outlived its model'; END IF;
END
$test$;
ROLLBACK;
