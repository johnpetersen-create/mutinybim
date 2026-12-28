-- Disposable database, all web migrations applied. Run with psql -X -v ON_ERROR_STOP=1.
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  d uuid := gen_random_uuid();
  d1 text := 'sha384:' || repeat('a', 96);
  d2 text := 'sha384:' || repeat('b', 96);
  d3 text := 'sha384:' || repeat('c', 96);
  own text := 'mesh-owner'; ed text := 'mesh-editor'; vw text := 'mesh-viewer'; heir text := 'mesh-heir';
  m text := 'mesh-model'; other text := 'mesh-other';
BEGIN
  IF has_function_privilege('anon','public.web_reserve_model_content(uuid,text,text,text,text,bigint)','EXECUTE')
    OR has_function_privilege('authenticated','public.web_commit_model_content(text,text,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'functions exposed'; END IF;
  INSERT INTO public.users(id,email,display_name) VALUES (own,'mo@example.test','O'),(ed,'me@example.test','E'),(vw,'mv@example.test','V'),(heir,'mh@example.test','H');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,own,'One'),(other,heir,'Two');
  INSERT INTO public.model_shares(model_id,user_id,role,invited_by) VALUES (m,ed,'edit',own),(m,vw,'view',own);

  IF public.web_reserve_model_content(a,vw,m,'included',d1,6) <> 'denied' THEN RAISE EXCEPTION 'a viewer stored a file'; END IF;
  IF public.web_reserve_model_content(a,heir,m,'included',d1,6) <> 'denied' THEN RAISE EXCEPTION 'a stranger stored a file'; END IF;
  IF public.web_reserve_model_content(a,own,'no-model','included',d1,6) <> 'denied' THEN RAISE EXCEPTION 'no model'; END IF;

  -- An editor brings it, the owner is charged.
  IF public.web_reserve_model_content(a,ed,m,'included',d1,6) <> 'reserved' THEN RAISE EXCEPTION 'reserve'; END IF;
  IF public.web_reserve_model_content(b,own,m,'included',d1,6) <> 'busy' THEN RAISE EXCEPTION 'the same file twice at once'; END IF;
  IF public.web_commit_model_content(vw,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d1))) OR public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d2))) OR public.web_commit_model_content(heir,other,jsonb_build_array(jsonb_build_object('id',a,'digest',d1))) THEN RAISE EXCEPTION 'mismatch accepted'; END IF;
  IF NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d1))) OR NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d1))) THEN RAISE EXCEPTION 'commit'; END IF;
  IF public.web_upload_usage(own)->>'used' <> '6' OR public.web_upload_usage(own)->>'reserved' <> '0' OR public.web_upload_usage(ed)->>'used' <> '0' THEN RAISE EXCEPTION 'charged to the wrong person'; END IF;
  IF public.web_reserve_model_content(b,ed,m,'included',d1,6) <> 'owned' THEN RAISE EXCEPTION 'stored twice'; END IF;
  -- Both files are written. The second digest is wrong: even the first must stay unpublished.
  IF public.web_reserve_model_content(c,ed,m,'included',d2,4) <> 'reserved'
    OR public.web_reserve_model_content(d,ed,m,'included',d3,5) <> 'reserved' THEN RAISE EXCEPTION 'pair'; END IF;
  IF public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',c,'digest',d2),jsonb_build_object('id',d,'digest',d1)))
    OR public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',c,'digest',d2),jsonb_build_object('id',c,'digest',d2)))
    OR EXISTS (SELECT FROM public.storage_uploads WHERE id IN (c,d) AND committed)
    OR public.web_upload_usage(own)->>'used' <> '6' THEN RAISE EXCEPTION 'partial charge'; END IF;
  -- The app releases only pending rows on refusal. The original stays on retry.
  DELETE FROM public.storage_uploads WHERE id IN (a,c,d) AND NOT committed;
  c := gen_random_uuid(); d := gen_random_uuid();
  IF public.web_upload_usage(own)->>'reserved' <> '0'
    OR public.web_reserve_model_content(c,ed,m,'included',d2,4) <> 'reserved'
    OR public.web_reserve_model_content(d,ed,m,'included',d3,5) <> 'reserved' THEN RAISE EXCEPTION 'retry'; END IF;
  FOR attempt IN 1..2 LOOP
    IF NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d1),
        jsonb_build_object('id',c,'digest',d2),jsonb_build_object('id',d,'digest',d3)))
      THEN RAISE EXCEPTION 'retry refused'; END IF;
    IF public.web_upload_usage(own)->>'used' <> '15' OR public.web_upload_usage(own)->>'reserved' <> '0'
      THEN RAISE EXCEPTION 'retry failed or charged twice'; END IF;
  END LOOP;
  DELETE FROM public.storage_uploads WHERE id IN (c,d);
  c := gen_random_uuid(); d := gen_random_uuid();
  -- The same content in another model is that model's own file, charged again.
  IF public.web_reserve_model_content(b,heir,other,'included',d1,6) <> 'reserved' OR NOT public.web_commit_model_content(heir,other,jsonb_build_array(jsonb_build_object('id',b,'digest',d1))) THEN RAISE EXCEPTION 'another model'; END IF;

  UPDATE public.storage_accounts SET quota_bytes = 10 WHERE user_id IN (own, heir);
  IF public.web_reserve_model_content(c,own,m,'included',d2,5) <> 'full' THEN RAISE EXCEPTION 'overspent'; END IF;
  -- An access that ends while the file is on its way.
  IF public.web_reserve_model_content(c,ed,m,'included',d2,4) <> 'reserved' THEN RAISE EXCEPTION 'reserve again'; END IF;
  DELETE FROM public.model_shares WHERE model_id = m AND user_id = ed;
  IF public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',c,'digest',d2))) THEN RAISE EXCEPTION 'published without access'; END IF;

  -- A handover takes them all along, also past the new owner's limit, and that account can then store nothing more.
  UPDATE public.models SET owner_id = heir WHERE id = m;
  IF public.web_upload_usage(own)->>'used' <> '0' OR public.web_upload_usage(own)->>'reserved' <> '0' THEN RAISE EXCEPTION 'the old owner still pays'; END IF;
  IF public.web_upload_usage(heir)->>'used' <> '12' OR public.web_upload_usage(heir)->>'reserved' <> '4' THEN RAISE EXCEPTION 'the new owner is not charged'; END IF;
  IF public.web_reserve_model_content(d,heir,m,'included',d3,1) <> 'full' OR public.web_reserve_upload(d,heir,m,'included','a.pdf','drawing',1,NULL) <> 'full' THEN RAISE EXCEPTION 'over the limit and still storing'; END IF;
  IF NOT public.web_commit_model_content(heir,m,jsonb_build_array(jsonb_build_object('id',c,'digest',d2))) THEN RAISE EXCEPTION 'what was on its way'; END IF;
  IF public.web_upload_usage(heir)->>'used' <> '16' OR public.web_upload_usage(heir)->>'reserved' <> '0' THEN RAISE EXCEPTION 'what was on its way is charged once'; END IF;

  -- One that never finished is forgotten, and can be stored again.
  UPDATE public.storage_accounts SET quota_bytes = 100 WHERE user_id = heir;
  IF public.web_reserve_model_content(d,heir,m,'included',d3,1) <> 'reserved' THEN RAISE EXCEPTION 'room again'; END IF;
  UPDATE public.storage_uploads SET expires_at = now() - interval '2 hours' WHERE id = d;
  IF public.web_commit_model_content(heir,m,jsonb_build_array(jsonb_build_object('id',d,'digest',d3))) THEN RAISE EXCEPTION 'expired'; END IF;
  IF public.web_reserve_model_content(gen_random_uuid(),heir,m,'included',d3,1) <> 'reserved' THEN RAISE EXCEPTION 'an old try blocks a new one'; END IF;
  IF public.web_upload_usage(heir)->>'reserved' <> '1' THEN RAISE EXCEPTION 'an old try blocks a new one'; END IF;

  DELETE FROM public.models WHERE id = m;
  IF public.web_upload_usage(heir)->>'used' <> '6' OR public.web_upload_usage(heir)->>'reserved' <> '0' THEN RAISE EXCEPTION 'deleting the model frees its files'; END IF;
  IF (SELECT count(*) FROM public.storage_cleanup WHERE id IN (a,c,d)) <> 3 THEN RAISE EXCEPTION 'the stored bytes are not cleaned up'; END IF;
END $test$;

-- An owner with their own bucket.
DO $test$
DECLARE
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  d uuid := gen_random_uuid();
  mine uuid := gen_random_uuid();
  hers uuid := gen_random_uuid();
  pm text := 'personal-' || mine; ph text := 'personal-' || hers;
  d1 text := 'sha384:' || repeat('1', 96);
  d2 text := 'sha384:' || repeat('2', 96);
  d3 text := 'sha384:' || repeat('3', 96);
  own text := 'own-owner'; ed text := 'own-editor'; heir text := 'own-heir'; m text := 'own-model';
BEGIN
  INSERT INTO public.users(id,email,display_name) VALUES (own,'oo@example.test','O'),(ed,'oe@example.test','E'),(heir,'oh@example.test','H');
  INSERT INTO public.models(id,owner_id,name) VALUES (m,own,'One');
  INSERT INTO public.model_shares(model_id,user_id,role,invited_by) VALUES (m,ed,'edit',own);
  PERFORM public.web_select_bucket(ed, hers, 'theirs', 'sealed');
  -- The editor's bucket is never the model's, whoever asks. Nor is one that doesn't exist.
  IF public.web_reserve_model_content(a,ed,m,ph,d1,6) <> 'moved' OR public.web_reserve_model_content(a,own,m,ph,d1,6) <> 'moved'
    OR public.web_reserve_model_content(a,own,m,pm,d1,6) <> 'moved' THEN RAISE EXCEPTION 'not the owner''s bucket'; END IF;
  PERFORM public.web_select_bucket(own, mine, 'mine', 'sealed');
  IF public.web_reserve_model_content(a,heir,m,pm,d1,6) <> 'denied' THEN RAISE EXCEPTION 'a stranger stored a file'; END IF;

  -- One in the included store, then two in the owner's bucket, which count against nobody and need no room.
  IF public.web_reserve_model_content(a,ed,m,'included',d1,6) <> 'reserved' OR NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',a,'digest',d1))) THEN RAISE EXCEPTION 'included'; END IF;
  UPDATE public.storage_accounts SET quota_bytes = 6 WHERE user_id = own;
  IF public.web_reserve_model_content(b,ed,m,pm,d2,500) <> 'reserved' OR NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',b,'digest',d2)))
    OR public.web_reserve_model_content(c,ed,m,pm,d3,700) <> 'reserved' THEN RAISE EXCEPTION 'own bucket'; END IF;
  IF public.web_upload_usage(own) - 'quota' <> '{"used":6,"reserved":0,"categories":{"asset":6}}' THEN RAISE EXCEPTION 'a personal file is counted: %', public.web_upload_usage(own); END IF;
  BEGIN
    UPDATE public.storage_uploads SET counts_toward_quota = true WHERE id = b;
    RAISE EXCEPTION 'a personal file can be made to count';
  EXCEPTION WHEN check_violation THEN NULL; END;

  -- Disconnecting: nothing new goes there, what was on its way still lands, and the credentials stay while it is used.
  PERFORM public.web_select_bucket(own, NULL, NULL, NULL);
  IF public.web_reserve_model_content(d,own,m,pm,'sha384:' || repeat('4', 96),1) <> 'moved' THEN RAISE EXCEPTION 'stored in a disconnected bucket'; END IF;
  IF NOT public.web_commit_model_content(ed,m,jsonb_build_array(jsonb_build_object('id',c,'digest',d3))) THEN RAISE EXCEPTION 'what was on its way'; END IF;
  IF NOT EXISTS (SELECT FROM public.user_storage_buckets WHERE id = mine AND NOT active) THEN RAISE EXCEPTION 'the files can''t be read any more'; END IF;

  -- A handover moves only what counts from one total to the other. The rest stays where it is.
  UPDATE public.models SET owner_id = heir WHERE id = m;
  IF public.web_upload_usage(own)->>'used' <> '0' OR public.web_upload_usage(heir)->>'used' <> '6' OR public.web_upload_usage(heir)->>'reserved' <> '0' THEN RAISE EXCEPTION 'handover totals'; END IF;
  IF (SELECT count(*) FROM public.storage_uploads WHERE model_id = m AND user_id = heir AND storage_backend_id = pm AND NOT counts_toward_quota) <> 2 THEN RAISE EXCEPTION 'handover'; END IF;
  IF public.web_reserve_model_content(d,heir,m,pm,'sha384:' || repeat('4', 96),1) <> 'moved' THEN RAISE EXCEPTION 'the new owner stored in the old owner''s bucket'; END IF;

  -- Deleting the model frees the room, has the bytes cleaned up in both places, and then forgets the credentials.
  DELETE FROM public.models WHERE id = m;
  IF public.web_upload_usage(heir)->>'used' <> '0' THEN RAISE EXCEPTION 'deleting'; END IF;
  IF (SELECT count(*) FROM public.storage_cleanup WHERE id IN (b,c) AND storage_backend_id = pm) <> 2 THEN RAISE EXCEPTION 'personal cleanup'; END IF;
  IF NOT EXISTS (SELECT FROM public.user_storage_buckets WHERE id = mine) THEN RAISE EXCEPTION 'nothing left to clean up with'; END IF;
  DELETE FROM public.storage_cleanup WHERE id IN (b,c);
  IF EXISTS (SELECT FROM public.user_storage_buckets WHERE id = mine) THEN RAISE EXCEPTION 'credentials outlive their files'; END IF;
END $test$;
ROLLBACK;
