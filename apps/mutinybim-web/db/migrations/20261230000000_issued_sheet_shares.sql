-- Authenticated, recipient-specific HTTPS grants for one immutable issued
-- sheet PDF (#3237). Each grant is bound to an exact stored file, SHA-256
-- digest, model revision and linked source revisions, with expiry and
-- immediate revocation, without granting access to the model, its history,
-- or other files. Only the SHA-256 digest of the link token is stored.
CREATE TABLE IF NOT EXISTS public.issued_sheet_shares (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES public.model_files(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  sheet_number TEXT,
  sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  model_revision INTEGER NOT NULL CHECK (model_revision >= 0),
  linked_source_revisions JSONB NOT NULL DEFAULT '[]'::jsonb,
  recipient_email TEXT NOT NULL CHECK (recipient_email = lower(recipient_email)),
  token_hash TEXT NOT NULL UNIQUE,
  granted_by TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS issued_sheet_shares_model ON public.issued_sheet_shares (model_id, created_at DESC);
CREATE INDEX IF NOT EXISTS issued_sheet_shares_file ON public.issued_sheet_shares (file_id, created_at DESC);
CREATE INDEX IF NOT EXISTS issued_sheet_shares_recipient ON public.issued_sheet_shares (recipient_email, expires_at) WHERE revoked_at IS NULL;
ALTER TABLE public.issued_sheet_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.issued_sheet_shares FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.issued_sheet_shares TO service_role;

CREATE OR REPLACE FUNCTION public.web_can_manage_issued_sheet_shares(p_model TEXT, p_actor TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.models WHERE id = p_model AND owner_id = p_actor)
      OR EXISTS (SELECT 1 FROM public.model_share_sources
                 WHERE model_id = p_model AND user_id = p_actor AND role = 'edit')
$$;

CREATE OR REPLACE FUNCTION public.web_create_issued_sheet_share(
  p_id TEXT, p_model TEXT, p_file TEXT, p_storage_key TEXT, p_file_name TEXT, p_sheet_number TEXT,
  p_sha256 TEXT, p_size_bytes BIGINT, p_model_revision INTEGER, p_linked_source_revisions JSONB,
  p_recipient_email TEXT, p_token_hash TEXT, p_granted_by TEXT, p_created_at TIMESTAMPTZ, p_expires_at TIMESTAMPTZ
) RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  active_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id = p_model FOR KEY SHARE;
  IF NOT FOUND OR NOT public.web_can_manage_issued_sheet_shares(p_model, p_granted_by) THEN
    RETURN 'forbidden';
  END IF;
  PERFORM 1 FROM public.model_files WHERE id = p_file AND model_id = p_model FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN 'no_file';
  END IF;
  SELECT count(*) INTO active_count FROM public.issued_sheet_shares
    WHERE model_id = p_model AND revoked_at IS NULL AND expires_at > p_created_at;
  IF active_count >= 200 THEN
    RETURN 'limit';
  END IF;
  INSERT INTO public.issued_sheet_shares (
    id, model_id, file_id, storage_key, file_name, sheet_number, sha256, size_bytes,
    model_revision, linked_source_revisions, recipient_email, token_hash, granted_by, created_at, expires_at
  ) VALUES (
    p_id, p_model, p_file, p_storage_key, p_file_name, p_sheet_number, p_sha256, p_size_bytes,
    p_model_revision, COALESCE(p_linked_source_revisions, '[]'::jsonb), lower(p_recipient_email),
    p_token_hash, p_granted_by, p_created_at, p_expires_at
  );
  RETURN 'saved';
END;
$$;

CREATE OR REPLACE FUNCTION public.web_issued_sheet_shares(
  p_model TEXT, p_file TEXT, p_id TEXT, p_token_hash TEXT
) RETURNS TABLE (
  id TEXT, model_id TEXT, file_id TEXT, storage_key TEXT, file_name TEXT, sheet_number TEXT,
  sha256 TEXT, size_bytes BIGINT, model_revision INTEGER, linked_source_revisions JSONB,
  recipient_email TEXT, granted_by TEXT, granted_by_name TEXT, created_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, revoked_by TEXT
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT s.id, s.model_id, s.file_id, s.storage_key, s.file_name, s.sheet_number,
    s.sha256, s.size_bytes, s.model_revision, s.linked_source_revisions,
    s.recipient_email, s.granted_by, u.display_name, s.created_at,
    s.expires_at, s.revoked_at, s.revoked_by
  FROM public.issued_sheet_shares AS s
  LEFT JOIN public.users AS u ON u.id = s.granted_by
  WHERE (p_model IS NULL OR s.model_id = p_model)
    AND (p_file IS NULL OR s.file_id = p_file)
    AND (p_id IS NULL OR s.id = p_id)
    AND (p_token_hash IS NULL OR s.token_hash = p_token_hash)
    AND (p_model IS NOT NULL OR p_id IS NOT NULL OR p_token_hash IS NOT NULL)
  ORDER BY s.created_at DESC, s.id DESC
$$;

CREATE OR REPLACE FUNCTION public.web_revoke_issued_sheet_share(p_id TEXT, p_model TEXT, p_actor TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  existing public.issued_sheet_shares;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  IF NOT public.web_can_manage_issued_sheet_shares(p_model, p_actor) THEN
    RETURN 'forbidden';
  END IF;
  SELECT * INTO existing FROM public.issued_sheet_shares WHERE id = p_id AND model_id = p_model FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF existing.revoked_at IS NOT NULL THEN
    RETURN 'already_revoked';
  END IF;
  UPDATE public.issued_sheet_shares SET revoked_at = clock_timestamp(), revoked_by = p_actor
    WHERE id = p_id AND model_id = p_model AND revoked_at IS NULL;
  RETURN 'revoked';
END;
$$;

REVOKE ALL ON FUNCTION public.web_can_manage_issued_sheet_shares(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_create_issued_sheet_share(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, JSONB, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_issued_sheet_shares(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_revoke_issued_sheet_share(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_can_manage_issued_sheet_shares(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.web_create_issued_sheet_share(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, INTEGER, JSONB, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.web_issued_sheet_shares(TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.web_revoke_issued_sheet_share(TEXT, TEXT, TEXT) TO service_role;
