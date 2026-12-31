-- A user's explicit "reviewed through" revisions. This is neither a share nor
-- model ancestry. Removing either model removes the associated private markers.
CREATE TABLE public.reconciliation_reviews (
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  destination_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  source_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  revision bigint NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  destination_revision bigint NOT NULL CHECK (destination_revision BETWEEN 0 AND 9007199254740991),
  CHECK (source_id <> destination_id),
  PRIMARY KEY (user_id, destination_id, source_id)
);
CREATE INDEX reconciliation_reviews_destination ON public.reconciliation_reviews(destination_id);
CREATE INDEX reconciliation_reviews_source ON public.reconciliation_reviews(source_id);
ALTER TABLE public.reconciliation_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reconciliation_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.reconciliation_reviews TO service_role;

-- Return a single array so that PostgREST cannot truncate a list of sources.
CREATE FUNCTION public.web_reconciliation_reviews(p_user text, p_destination text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH editable AS (
    SELECT id FROM public.models WHERE owner_id = p_user
    UNION SELECT model_id FROM public.model_share_sources WHERE user_id = p_user AND role = 'edit'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('source', source_id, 'revision', revision,
    'destinationRevision', destination_revision) ORDER BY source_id), '[]'::jsonb)
  FROM public.reconciliation_reviews WHERE user_id = p_user AND destination_id = p_destination
    AND destination_id IN (SELECT id FROM editable) AND source_id IN (SELECT id FROM editable)
$$;

CREATE FUNCTION public.web_save_reconciliation_review(
  p_user text, p_destination text, p_source text, p_revision bigint, p_destination_revision bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  access jsonb;
  model text;
BEGIN
  IF p_destination IS NULL OR p_source IS NULL OR p_destination = p_source
    OR p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991
    OR p_destination_revision IS NULL OR p_destination_revision NOT BETWEEN 0 AND 9007199254740991
    THEN RETURN false; END IF;
  -- Serialize with changes to personal and team access. Lock models in a stable
  -- order even when two people are reviewing the same pair in reverse.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id IN (p_source, p_destination) ORDER BY id FOR SHARE;
  FOREACH model IN ARRAY ARRAY[p_source, p_destination] LOOP
    access := public.web_access_to(p_user, model);
    IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_user AND access->>'role' IS DISTINCT FROM 'edit')
      THEN RETURN false; END IF;
  END LOOP;
  INSERT INTO public.reconciliation_reviews AS r(user_id, destination_id, source_id, revision, destination_revision)
    VALUES (p_user, p_destination, p_source, p_revision, p_destination_revision)
    ON CONFLICT (user_id, destination_id, source_id) DO UPDATE
      SET revision = excluded.revision, destination_revision = excluded.destination_revision
      WHERE excluded.revision >= r.revision AND excluded.destination_revision >= r.destination_revision;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.web_reconciliation_reviews(text,text),
  public.web_save_reconciliation_review(text,text,text,bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_reconciliation_reviews(text,text),
  public.web_save_reconciliation_review(text,text,text,bigint,bigint) TO service_role;
