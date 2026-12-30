-- A folder names a place in the model's Files list, never a storage key.
CREATE TABLE public.storage_upload_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 100
    AND name NOT IN ('.', '..') AND name !~ '[[:cntrl:]/\\]'),
  audience text NOT NULL CHECK (audience IN ('all', 'editors')),
  parent_id uuid,
  CHECK (parent_id IS DISTINCT FROM id),
  UNIQUE (model_id, audience, id),
  FOREIGN KEY (model_id, audience, parent_id) REFERENCES public.storage_upload_folders(model_id, audience, id)
);
-- NULLS NOT DISTINCT gives top-level folders the same collision rule as children.
CREATE UNIQUE INDEX storage_upload_folder_siblings
  ON public.storage_upload_folders(model_id, parent_id, lower(name)) NULLS NOT DISTINCT;
ALTER TABLE public.storage_upload_folders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storage_upload_folders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.storage_upload_folders TO service_role;

ALTER TABLE public.storage_uploads
  ADD COLUMN folder_id uuid,
  ADD CONSTRAINT only_committed_uploads_in_folders CHECK (
    folder_id IS NULL OR (committed AND model_id IS NOT NULL AND content_digest IS NULL)
  ),
  ADD FOREIGN KEY (model_id, audience, folder_id)
    REFERENCES public.storage_upload_folders(model_id, audience, id);

CREATE INDEX storage_files_in_folder ON public.storage_uploads(model_id, folder_id, created_at DESC, id)
  WHERE committed AND name <> 'model-content';
CREATE INDEX storage_files_in_folder_by_audience ON public.storage_uploads(model_id, folder_id, audience, created_at DESC, id)
  WHERE committed AND name <> 'model-content';

-- The upload's audience can change independently. Even an older server must
-- remove the link in the same statement, before the new audience can see it.
CREATE FUNCTION public.web_unfile_on_audience_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  NEW.folder_id := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.web_unfile_on_audience_change() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_unfile_on_audience_change() TO service_role;
CREATE TRIGGER unfile_on_audience_change BEFORE UPDATE OF audience ON public.storage_uploads
  FOR EACH ROW WHEN (OLD.audience IS DISTINCT FROM NEW.audience)
  EXECUTE FUNCTION public.web_unfile_on_audience_change();

-- Return only the changed id. Missing, stale, inaccessible and incompatible
-- destinations have the same refusal and never disclose a folder name.
CREATE FUNCTION public.web_change_upload_folder(p_user text, p_model text, p_change jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op text := p_change->>'action';
  label text := p_change->>'name';
  access jsonb;
  target uuid;
  destination uuid;
  visibility text;
  parent_depth integer := 0;
  height integer := 1;
  cycle boolean;
BEGIN
  -- Share the access lock with other readers, excluding membership changes.
  -- Only edits to the same model must queue behind one another.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id = p_model FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  access := public.web_access_to(p_user, p_model);
  IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_user AND access->>'role' IS DISTINCT FROM 'edit')
    THEN RETURN NULL; END IF;

  IF op IN ('move', 'file', 'create') THEN
    IF NOT (p_change ? 'parentId') THEN RETURN NULL; END IF;
    destination := (p_change->>'parentId')::uuid;
  END IF;
  IF op IN ('move', 'file') AND NOT (p_change ? 'expectedParentId') THEN RETURN NULL; END IF;
  IF op <> 'create' THEN target := (p_change->>'id')::uuid; END IF;

  IF op = 'file' THEN
    UPDATE public.storage_uploads u SET folder_id = destination
      WHERE u.model_id = p_model AND u.id = target AND u.committed AND u.content_digest IS NULL
        AND u.folder_id IS NOT DISTINCT FROM (p_change->>'expectedParentId')::uuid
        AND (destination IS NULL OR EXISTS (SELECT FROM public.storage_upload_folders f
          WHERE f.model_id = p_model AND f.id = destination AND f.audience = u.audience));
    IF FOUND THEN RETURN target; END IF;
    RETURN NULL;
  ELSIF op = 'remove' THEN
    DELETE FROM public.storage_upload_folders f
      WHERE f.model_id = p_model AND f.id = target AND f.name = p_change->>'expectedName'
        AND NOT EXISTS (SELECT FROM public.storage_upload_folders c WHERE c.model_id = p_model AND c.parent_id = target)
        AND NOT EXISTS (SELECT FROM public.storage_uploads u
          WHERE u.model_id = p_model AND u.folder_id = target AND u.committed AND u.name <> 'model-content');
    IF FOUND THEN RETURN target; END IF;
    RETURN NULL;
  ELSIF op = 'rename' THEN
    UPDATE public.storage_upload_folders SET name = label
      WHERE model_id = p_model AND id = target AND name = p_change->>'expectedName';
    IF FOUND THEN RETURN target; END IF;
    RETURN NULL;
  ELSIF op = 'create' THEN
    IF (SELECT count(*) FROM public.storage_upload_folders WHERE model_id = p_model) >= 200 THEN RETURN NULL; END IF;
    visibility := p_change->>'audience';
  ELSIF op = 'move' THEN
    SELECT audience INTO visibility FROM public.storage_upload_folders
      WHERE model_id = p_model AND id = target AND parent_id IS NOT DISTINCT FROM (p_change->>'expectedParentId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE RETURN NULL;
  END IF;

  -- A move must leave room for every descendant, not just the moved folder.
  IF destination IS NOT NULL THEN
    WITH RECURSIVE parents AS (
      SELECT id, parent_id, 1 AS depth FROM public.storage_upload_folders
        WHERE id = destination AND model_id = p_model AND audience = visibility
      UNION ALL
      SELECT f.id, f.parent_id, p.depth + 1 FROM public.storage_upload_folders f
        JOIN parents p ON p.parent_id = f.id WHERE p.depth < 8
    )
    SELECT max(depth), bool_or(id = target) INTO parent_depth, cycle FROM parents;
    IF parent_depth IS NULL OR parent_depth >= 8 OR cycle THEN RETURN NULL; END IF;
    IF op = 'move' THEN
      WITH RECURSIVE children AS (
        SELECT target AS id, 1 AS depth
        UNION ALL
        SELECT f.id, c.depth + 1 FROM public.storage_upload_folders f
          JOIN children c ON c.id = f.parent_id WHERE f.model_id = p_model AND c.depth < 8
      )
      SELECT max(depth) INTO height FROM children;
      IF parent_depth + height > 8 THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF op = 'create' THEN
    INSERT INTO public.storage_upload_folders(model_id, name, audience, parent_id)
      VALUES (p_model, label, visibility, destination) RETURNING id INTO target;
  ELSE
    UPDATE public.storage_upload_folders SET parent_id = destination WHERE model_id = p_model AND id = target;
  END IF;
  RETURN target;
EXCEPTION WHEN unique_violation OR check_violation OR not_null_violation OR invalid_text_representation THEN
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.web_change_upload_folder(text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_change_upload_folder(text,text,jsonb) TO service_role;
