-- Plain-text briefs (.txt, up to 1 MiB) and source-file audience restriction
-- ('all' for all model readers vs 'editors' for owner and editors only).
-- Existing rows default to 'all', preserving current model-wide access.
ALTER TABLE public.storage_uploads
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'all'
    CHECK (audience IN ('all', 'editors'));

ALTER TABLE public.storage_uploads DROP CONSTRAINT IF EXISTS storage_uploads_category_check;
ALTER TABLE public.storage_uploads ADD CONSTRAINT storage_uploads_category_check
  CHECK (category IN ('ifc', 'drawing', 'brief', 'media', 'asset'));

ALTER TABLE public.storage_uploads DROP CONSTRAINT IF EXISTS storage_brief_size_limit;
ALTER TABLE public.storage_uploads ADD CONSTRAINT storage_brief_size_limit
  CHECK (category <> 'brief' OR size_bytes <= 1048576);

-- Keep viewer pagination indexed so restricted rows never affect page counts or offsets.
CREATE INDEX IF NOT EXISTS storage_model_files_audience
  ON public.storage_uploads(model_id, audience, created_at DESC, id)
  WHERE committed;

DROP FUNCTION IF EXISTS public.web_reserve_upload(uuid, text, text, text, text, text, bigint, text);

CREATE OR REPLACE FUNCTION public.web_reserve_upload(
  p_id uuid, p_user text, p_model text, p_backend text,
  p_name text, p_category text, p_size bigint, p_blob text,
  p_audience text DEFAULT 'all'
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  previous public.storage_uploads;
  included boolean := p_backend NOT LIKE 'personal-%';
  access jsonb;
BEGIN
  IF p_audience NOT IN ('all', 'editors') THEN RETURN 'denied'; END IF;
  IF p_model IS NULL AND (p_audience <> 'all' OR p_category = 'brief') THEN RETURN 'denied'; END IF;
  IF p_category = 'brief' AND p_size > 1048576 THEN RETURN 'denied'; END IF;
  IF p_model IS NOT NULL THEN
    access := public.web_access_to(p_user, p_model);
    IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_user AND access->>'role' IS DISTINCT FROM 'edit')
      THEN RETURN 'denied'; END IF;
  END IF;
  INSERT INTO public.storage_accounts(user_id) VALUES (p_user) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM public.storage_accounts WHERE user_id = p_user FOR UPDATE;
  DELETE FROM public.storage_uploads WHERE user_id = p_user AND NOT committed AND expires_at <= clock_timestamp();
  SELECT * INTO previous FROM public.storage_uploads WHERE user_id = p_user AND blob_sha256 = p_blob;
  IF FOUND THEN RETURN CASE WHEN previous.committed THEN 'owned' ELSE 'busy' END; END IF;
  IF NOT included THEN
    IF p_model IS NULL OR NOT EXISTS (
      SELECT FROM public.user_storage_buckets WHERE user_id = p_user AND active AND 'personal-' || id::text = p_backend FOR SHARE
    ) THEN RETURN 'denied'; END IF;
  ELSE
    UPDATE public.storage_accounts SET reserved_bytes = reserved_bytes + p_size WHERE user_id = p_user
      AND quota_bytes - used_bytes - reserved_bytes >= p_size;
    IF NOT FOUND THEN RETURN 'full'; END IF;
  END IF;
  INSERT INTO public.storage_uploads(id, user_id, model_id, storage_backend_id, name, category, size_bytes, blob_sha256, counts_toward_quota, audience)
    VALUES (p_id, p_user, p_model, p_backend, p_name, p_category, p_size, p_blob, included, p_audience);
  RETURN 'reserved';
END $$;

CREATE OR REPLACE FUNCTION public.web_set_upload_audience(
  p_id uuid, p_user text, p_model text, p_audience text
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  item public.storage_uploads;
  access jsonb;
BEGIN
  IF p_audience NOT IN ('all', 'editors') THEN RETURN 'denied'; END IF;
  access := public.web_access_to(p_user, p_model);
  IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_user AND access->>'role' IS DISTINCT FROM 'edit')
    THEN RETURN 'denied'; END IF;
  SELECT * INTO item FROM public.storage_uploads
    WHERE id = p_id AND model_id = p_model AND committed AND name <> 'model-content'
    FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  UPDATE public.storage_uploads SET audience = p_audience WHERE id = p_id;
  RETURN 'updated';
END $$;

REVOKE ALL ON FUNCTION public.web_reserve_upload(uuid, text, text, text, text, text, bigint, text, text),
  public.web_set_upload_audience(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_reserve_upload(uuid, text, text, text, text, text, bigint, text, text),
  public.web_set_upload_audience(uuid, text, text, text) TO service_role;
