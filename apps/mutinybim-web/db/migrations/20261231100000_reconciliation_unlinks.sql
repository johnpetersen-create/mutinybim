-- This personal preference can hide a source with accepted matches but no
-- review marker. No source FK or lookup: the source may have been deleted.
CREATE TABLE public.reconciliation_unlinks (
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  destination_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 120 AND source_id <> destination_id),
  PRIMARY KEY (user_id, destination_id, source_id)
);
CREATE INDEX reconciliation_unlinks_destination ON public.reconciliation_unlinks(destination_id);
ALTER TABLE public.reconciliation_unlinks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reconciliation_unlinks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.reconciliation_unlinks TO service_role;

-- Preserve the pins while hidden. Only a successful, non-regressing review
-- relinks. AFTER runs in the same transaction and never runs for a refused save.
CREATE FUNCTION public.web_relink_reviewed_source()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.reconciliation_unlinks WHERE user_id = NEW.user_id
    AND destination_id = NEW.destination_id AND source_id = NEW.source_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.web_relink_reviewed_source() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER relink_reviewed_source AFTER INSERT OR UPDATE ON public.reconciliation_reviews
  FOR EACH ROW EXECUTE FUNCTION public.web_relink_reviewed_source();

CREATE FUNCTION public.web_unlink_reconciliation_source(p_user text, p_destination text, p_source text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  access jsonb;
BEGIN
  IF p_source IS NULL OR p_source = p_destination OR length(p_source) NOT BETWEEN 1 AND 120
    THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id = p_destination FOR SHARE;
  access := public.web_access_to(p_user, p_destination);
  IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_user AND access->>'role' IS DISTINCT FROM 'edit')
    THEN RETURN false; END IF;
  INSERT INTO public.reconciliation_unlinks(user_id, destination_id, source_id)
    VALUES (p_user, p_destination, p_source) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.web_reconciliation_unlinked(p_user text, p_destination text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_agg(source_id ORDER BY source_id), '[]'::jsonb)
  FROM public.reconciliation_unlinks, public.web_access_to(p_user, p_destination) AS destination(access)
  WHERE user_id = p_user AND destination_id = p_destination
    AND (access->>'owner_id' = p_user OR access->>'role' = 'edit')
$$;

CREATE OR REPLACE FUNCTION public.web_reconciliation_reviews(p_user text, p_destination text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH editable AS (
    SELECT id FROM public.models WHERE owner_id = p_user
    UNION SELECT model_id FROM public.model_share_sources WHERE user_id = p_user AND role = 'edit'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('source', source_id, 'revision', revision,
    'destinationRevision', destination_revision) ORDER BY source_id), '[]'::jsonb)
  FROM public.reconciliation_reviews r WHERE user_id = p_user AND destination_id = p_destination
    AND destination_id IN (SELECT id FROM editable) AND source_id IN (SELECT id FROM editable)
    AND NOT EXISTS (SELECT FROM public.reconciliation_unlinks u WHERE u.user_id = p_user
      AND u.destination_id = p_destination AND u.source_id = r.source_id)
$$;

REVOKE ALL ON FUNCTION public.web_reconciliation_unlinked(text,text),
  public.web_unlink_reconciliation_source(text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_reconciliation_unlinked(text,text),
  public.web_unlink_reconciliation_source(text,text,text) TO service_role;
