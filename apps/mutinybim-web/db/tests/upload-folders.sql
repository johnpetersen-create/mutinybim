-- Disposable database, all web migrations applied. Run with psql -X -v ON_ERROR_STOP=1.
BEGIN;
SET LOCAL ROLE service_role;
CREATE FUNCTION pg_temp.folder(label text, parent uuid DEFAULT NULL, visibility text DEFAULT 'all',
  actor text DEFAULT 'fo', model text DEFAULT 'fm') RETURNS uuid LANGUAGE sql AS $$
  SELECT public.web_change_upload_folder(actor, model, jsonb_build_object(
    'action','create', 'name',label, 'parentId',parent, 'audience',visibility))
$$;
CREATE FUNCTION pg_temp.relocate(op text, item uuid, source uuid, dest uuid, actor text DEFAULT 'fo')
RETURNS uuid LANGUAGE sql AS $$
  SELECT public.web_change_upload_folder(actor, 'fm', jsonb_build_object(
    'action',op, 'id',item, 'expectedParentId',source, 'parentId',dest))
$$;

DO $test$
DECLARE
  plans uuid;
  detail uuid;
  restricted uuid;
  elsewhere uuid;
  other uuid;
  file_id uuid := gen_random_uuid();
  mesh_id uuid := gen_random_uuid();
  digest text := 'sha384:' || repeat('a',96);
  before_move jsonb;
  rename_command jsonb;
  remove_command jsonb;
  chain uuid;
BEGIN
  IF has_table_privilege('authenticated','public.storage_upload_folders','SELECT')
    OR has_table_privilege('anon','public.storage_upload_folders','INSERT')
    OR has_function_privilege('anon','public.web_change_upload_folder(text,text,jsonb)','EXECUTE')
    OR has_function_privilege('authenticated','public.web_change_upload_folder(text,text,jsonb)','EXECUTE')
    THEN RAISE EXCEPTION 'folder metadata or operations exposed'; END IF;

  INSERT INTO public.users(id,email,display_name) VALUES
    ('fo','owner@example.test','Owner'), ('fe','editor@example.test','Editor'), ('fv','viewer@example.test','Viewer');
  INSERT INTO public.models(id,owner_id,name) VALUES ('fm','fo','Plans'), ('fm2','fo','Other');
  INSERT INTO public.model_shares(model_id,user_id,role,invited_by) VALUES ('fm','fe','edit','fo'),('fm','fv','view','fo');
  IF pg_temp.folder('Denied',actor=>'fv') IS NOT NULL OR pg_temp.folder('Denied',actor=>'fe',model=>'fm2') IS NOT NULL
    THEN RAISE EXCEPTION 'viewer or unrelated user created a folder'; END IF;
  INSERT INTO public.teams(id,name,owner_id) VALUES ('ft','Design','fo');
  INSERT INTO public.team_members(team_id,user_id,role) VALUES ('ft','fv','member');
  INSERT INTO public.team_shares(model_id,team_id,role) VALUES ('fm','ft','edit');
  plans := pg_temp.folder('Plans',actor=>'fv');
  detail := pg_temp.folder('Details',plans,actor=>'fe');
  restricted := pg_temp.folder('Private',visibility=>'editors');
  other := pg_temp.folder('Other');
  elsewhere := pg_temp.folder('Plans',model=>'fm2');
  IF plans IS NULL OR detail IS NULL OR restricted IS NULL OR other IS NULL OR elsewhere IS NULL
    THEN RAISE EXCEPTION 'owner, direct or organization editor refused'; END IF;
  DELETE FROM public.team_members WHERE team_id='ft';
  IF pg_temp.relocate('move',detail,plans,NULL,'fv') IS NOT NULL THEN RAISE EXCEPTION 'revoked organization grant'; END IF;

  IF pg_temp.folder('plaNs') IS NOT NULL OR pg_temp.folder('details',plans) IS NOT NULL
    OR pg_temp.folder('..') IS NOT NULL OR pg_temp.folder('a/b') IS NOT NULL OR pg_temp.folder(repeat('x',101)) IS NOT NULL
    OR pg_temp.folder('Cross-model',elsewhere) IS NOT NULL OR pg_temp.folder('Visible',restricted) IS NOT NULL
    OR pg_temp.relocate('move',plans,NULL,detail) IS NOT NULL OR pg_temp.relocate('move',plans,NULL,plans) IS NOT NULL
    OR pg_temp.relocate('move',detail,plans,restricted) IS NOT NULL OR pg_temp.relocate('move',detail,plans,elsewhere) IS NOT NULL
    THEN RAISE EXCEPTION 'bad name, duplicate, incompatible parent or cycle'; END IF;

  remove_command := jsonb_build_object('action','remove','id',plans,'expectedName','Plans');
  IF public.web_change_upload_folder('fo','fm',remove_command) IS NOT NULL THEN RAISE EXCEPTION 'removed parent'; END IF;
  IF pg_temp.relocate('move',detail,plans,other) IS DISTINCT FROM detail
    OR pg_temp.relocate('move',detail,plans,NULL) IS NOT NULL
    THEN RAISE EXCEPTION 'move or stale move'; END IF;
  IF pg_temp.folder('Details',plans) IS NULL OR pg_temp.relocate('move',detail,other,plans) IS NOT NULL
    THEN RAISE EXCEPTION 'sibling name scope'; END IF;
  rename_command := jsonb_build_object('action','rename','id',detail,'expectedName','Details','name','Sections');
  IF public.web_change_upload_folder('fo','fm2',rename_command) IS NOT NULL
    OR public.web_change_upload_folder('fe','fm',rename_command) IS DISTINCT FROM detail
    OR public.web_change_upload_folder('fe','fm',rename_command) IS NOT NULL THEN RAISE EXCEPTION 'rename checks'; END IF;

  IF public.web_reserve_upload(file_id,'fe','fm','included','plan.pdf','drawing',7,NULL) <> 'reserved'
    OR pg_temp.relocate('file',file_id,NULL,detail) IS NOT NULL
    OR NOT public.web_commit_upload(file_id,'fe','included',7,NULL) THEN RAISE EXCEPTION 'pending upload'; END IF;
  SELECT to_jsonb(u) - 'folder_id' INTO before_move FROM public.storage_uploads u WHERE id=file_id;
  IF pg_temp.relocate('file',file_id,NULL,elsewhere) IS NOT NULL OR pg_temp.relocate('file',file_id,NULL,restricted) IS NOT NULL
    OR pg_temp.relocate('file',file_id,NULL,detail,'fv') IS NOT NULL
    OR pg_temp.relocate('file',file_id,NULL,detail,'fe') IS DISTINCT FROM file_id
    OR pg_temp.relocate('file',file_id,NULL,other) IS NOT NULL THEN RAISE EXCEPTION 'file move checks'; END IF;
  IF (SELECT to_jsonb(u) - 'folder_id' FROM public.storage_uploads u WHERE id=file_id) IS DISTINCT FROM before_move
    OR public.web_upload_usage('fe')->>'used' <> '7' THEN RAISE EXCEPTION 'file or quota changed'; END IF;
  remove_command := jsonb_build_object('action','remove','id',detail,'expectedName','Sections');
  IF public.web_change_upload_folder('fo','fm',remove_command) IS NOT NULL THEN RAISE EXCEPTION 'removed full folder'; END IF;
  PERFORM public.web_set_upload_audience(file_id,'fe','fm','all');
  IF (SELECT folder_id FROM public.storage_uploads WHERE id=file_id) IS DISTINCT FROM detail THEN RAISE EXCEPTION 'lost folder'; END IF;
  PERFORM public.web_set_upload_audience(file_id,'fe','fm','editors');
  IF EXISTS (SELECT FROM public.storage_uploads WHERE id=file_id AND folder_id IS NOT NULL)
    OR pg_temp.relocate('file',file_id,NULL,restricted) IS DISTINCT FROM file_id THEN RAISE EXCEPTION 'audience change'; END IF;
  IF public.web_change_upload_folder('fo','fm',remove_command || '{"expectedName":"Details"}') IS NOT NULL
    OR public.web_change_upload_folder('fo','fm',remove_command) IS DISTINCT FROM detail THEN RAISE EXCEPTION 'remove checks'; END IF;
  PERFORM public.web_set_upload_audience(file_id,'fo','fm','all');
  IF pg_temp.relocate('file',file_id,NULL,plans) IS DISTINCT FROM file_id THEN RAISE EXCEPTION 'public file still private'; END IF;
  IF public.web_reserve_model_content(mesh_id,'fo','fm','included',digest,7) <> 'reserved'
    OR NOT public.web_commit_model_content('fo','fm',jsonb_build_array(jsonb_build_object('id',mesh_id,'digest',digest)))
    OR pg_temp.relocate('file',mesh_id,NULL,plans) IS NOT NULL THEN RAISE EXCEPTION 'model content'; END IF;

  FOR depth IN 1..8 LOOP
    IF depth = 8 AND pg_temp.relocate('move',plans,NULL,chain) IS NOT NULL THEN RAISE EXCEPTION 'subtree too deep'; END IF;
    chain := pg_temp.folder('Level',chain);
    IF chain IS NULL THEN RAISE EXCEPTION 'depth % refused',depth; END IF;
  END LOOP;
  IF pg_temp.folder('Level',chain) IS NOT NULL THEN RAISE EXCEPTION 'ninth level allowed'; END IF;
  FOR i IN (SELECT count(*) FROM public.storage_upload_folders WHERE model_id='fm')..199 LOOP
    IF pg_temp.folder('Sheet ' || i) IS NULL THEN RAISE EXCEPTION 'folder cap too low'; END IF;
  END LOOP;
  IF pg_temp.folder('Overflow') IS NOT NULL THEN RAISE EXCEPTION 'folder cap bypassed'; END IF;
  DELETE FROM public.models WHERE id='fm';
  IF EXISTS (SELECT FROM public.storage_upload_folders WHERE model_id='fm')
    OR NOT EXISTS (SELECT FROM public.storage_upload_folders WHERE id=elsewhere)
    OR public.web_upload_usage('fe')->>'used' <> '0' OR public.web_upload_usage('fo')->>'used' <> '0' THEN RAISE EXCEPTION 'incorrect model cleanup'; END IF;
END $test$;
ROLLBACK;
