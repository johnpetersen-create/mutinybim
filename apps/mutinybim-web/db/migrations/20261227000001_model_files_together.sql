-- Several files of one edit are published together: all of them, or none.
-- Adds to 20261227000000_model_mesh_files.sql, whose function for one file stays for a server that still runs the older app.
-- Only the server calls this, after it has read the stored bytes back and they match the digest.
-- Publish a whole edit at once. The only accepted retry is for the same model and digest.
CREATE FUNCTION public.web_commit_model_content(p_actor text, p_model text, p_files jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  access jsonb;
  owner text;
  matched bigint;
  pending uuid[];
  charge bigint;
BEGIN
  IF jsonb_typeof(p_files) IS DISTINCT FROM 'array' OR p_files = '[]'::jsonb THEN RETURN false; END IF;
  SELECT owner_id INTO owner FROM public.models WHERE id = p_model FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.storage_accounts WHERE user_id = owner FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Lock every matching row before publishing any of them. IN counts a repeated
  -- reservation only once, so duplicate ids cannot mask a missing or mismatched file.
  WITH locked AS (
    SELECT id, size_bytes, counts_toward_quota, committed, expires_at
      FROM public.storage_uploads
      WHERE model_id = p_model AND user_id = owner AND NOT cancelled
        AND (id, content_digest) IN (SELECT id, digest FROM jsonb_to_recordset(p_files) AS f(id uuid, digest text))
      ORDER BY id FOR UPDATE
  )
  SELECT count(*), array_agg(id) FILTER (WHERE NOT committed),
         coalesce(sum(size_bytes) FILTER (WHERE NOT committed AND counts_toward_quota), 0)
    INTO matched, pending, charge FROM locked WHERE committed OR expires_at > clock_timestamp();
  IF matched <> jsonb_array_length(p_files) THEN RETURN false; END IF;
  access := public.web_access_to(p_actor, p_model);
  IF access IS NULL OR (access->>'owner_id' IS DISTINCT FROM p_actor AND access->>'role' IS DISTINCT FROM 'edit') THEN RETURN false; END IF;
  UPDATE public.storage_uploads SET committed = true WHERE id = ANY(pending);
  UPDATE public.storage_accounts SET reserved_bytes = reserved_bytes - charge, used_bytes = used_bytes + charge
    WHERE user_id = owner AND charge > 0;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.web_commit_model_content(text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_commit_model_content(text,text,jsonb) TO service_role;
