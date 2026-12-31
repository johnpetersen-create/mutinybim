-- Resolve shared copies against current ownership and the original direct grant.
-- An expired permission to create another copy does not revoke the grant to read.
CREATE INDEX model_fork_origins_recipient ON public.model_fork_origins(recipient_id);
CREATE FUNCTION public.web_fork_origins(p_user text, p_copy text)
RETURNS TABLE ("copyId" text, "modelId" text, revision bigint, name text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT o.copy_id, o.model_id, o.revision, m.name
  FROM public.model_fork_origins o
  JOIN public.models c ON c.id = o.copy_id AND c.owner_id = o.recipient_id
  JOIN public.models m ON m.id = o.model_id AND m.owner_id = o.owner_id
  JOIN public.model_shares s ON s.grant_id = o.grant_id AND s.model_id = o.model_id AND s.user_id = o.recipient_id
  WHERE o.recipient_id = p_user AND (p_copy IS NULL OR p_copy = o.copy_id)
  ORDER BY o.copy_id
$$;
REVOKE ALL ON FUNCTION public.web_fork_origins(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_fork_origins(text,text) TO service_role;
