-- A direct share never implies permission to keep a copy. Role changes retain
-- the grant, while removing the share or transferring ownership retires it.
CREATE TABLE public.model_fork_permissions (
  id text PRIMARY KEY,
  grant_id text NOT NULL UNIQUE REFERENCES public.model_shares(grant_id) ON DELETE CASCADE,
  model_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  recipient_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  active boolean NOT NULL DEFAULT true,
  CHECK (owner_id <> recipient_id)
);
CREATE INDEX model_fork_permissions_owner ON public.model_fork_permissions(owner_id);
CREATE INDEX model_fork_permissions_recipient ON public.model_fork_permissions(recipient_id);
CREATE INDEX model_fork_permissions_source ON public.model_fork_permissions(model_id);

-- The origin lives with the recipient's receipt, independent of the source.
CREATE TABLE public.model_fork_origins (
  copy_id text PRIMARY KEY REFERENCES public.model_creations(model_id) ON DELETE CASCADE,
  permission_id text NOT NULL,
  grant_id text NOT NULL,
  model_id text NOT NULL,
  owner_id text NOT NULL,
  recipient_id text NOT NULL,
  revision bigint NOT NULL
);
ALTER TABLE public.model_fork_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_fork_origins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.model_fork_permissions, public.model_fork_origins FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.model_fork_permissions TO service_role;
GRANT SELECT, INSERT ON public.model_fork_origins TO service_role;

CREATE FUNCTION public.web_retire_fork_permissions() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.model_fork_permissions WHERE model_id = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER web_retire_fork_permissions AFTER UPDATE OF owner_id ON public.models
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION public.web_retire_fork_permissions();

CREATE FUNCTION public.web_fork_permissions(p_user text)
RETURNS TABLE (id text, "modelId" text, "ownerId" text, "recipientId" text, "grantId" text, revision bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT p.id, p.model_id, p.owner_id, p.recipient_id, p.grant_id, p.revision
  FROM public.model_fork_permissions p
  JOIN public.models m ON m.id = p.model_id AND m.owner_id = p.owner_id
  JOIN public.model_shares s ON s.grant_id = p.grant_id AND s.model_id = p.model_id AND s.user_id = p.recipient_id
  WHERE p.active AND p_user IN (p.owner_id, p.recipient_id)
  ORDER BY p.id
$$;

-- Only the current owner needs the last stopped ID to approve a new grant.
CREATE FUNCTION public.web_previous_fork_permissions(p_source_owner text, p_source text)
RETURNS TABLE ("grantId" text, "permissionId" text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT p.grant_id, p.id FROM public.model_fork_permissions p
  JOIN public.models m ON m.id = p.model_id AND m.owner_id = p.owner_id
  JOIN public.model_shares s ON s.grant_id = p.grant_id AND s.model_id = p.model_id AND s.user_id = p.recipient_id
  WHERE NOT p.active AND p.model_id = p_source AND p.owner_id = p_source_owner
  ORDER BY p.grant_id
$$;

CREATE FUNCTION public.web_set_fork_permission(
  p_permission text, p_source text, p_source_owner text, p_recipient text, p_grant text, p_revision bigint,
  p_allow boolean, p_previous text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models m JOIN public.model_shares s ON s.model_id = m.id
    WHERE m.id = p_source AND m.owner_id = p_source_owner AND m.owner_id <> p_recipient
      AND s.user_id = p_recipient AND s.grant_id = p_grant FOR UPDATE;
  IF NOT FOUND OR p_allow IS NULL OR p_permission IS NULL OR p_revision IS NULL
      OR p_revision NOT BETWEEN 0 AND 9007199254740991 THEN RETURN false; END IF;
  -- A stopped row prevents an earlier form or approved script from restoring access.
  IF p_allow AND p_previous IS NULL THEN
    INSERT INTO public.model_fork_permissions (id, grant_id, model_id, owner_id, recipient_id, revision)
      VALUES (p_permission, p_grant, p_source, p_source_owner, p_recipient, p_revision)
      ON CONFLICT DO NOTHING;
  ELSIF p_allow THEN
    UPDATE public.model_fork_permissions SET active = true, id = p_permission, revision = p_revision
      WHERE NOT active AND id = p_previous AND id <> p_permission AND grant_id = p_grant
        AND model_id = p_source AND owner_id = p_source_owner AND recipient_id = p_recipient;
  ELSE
    UPDATE public.model_fork_permissions SET active = false
      WHERE active AND id = p_permission AND grant_id = p_grant AND revision = p_revision
        AND model_id = p_source AND owner_id = p_source_owner AND recipient_id = p_recipient;
  END IF;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.web_reserve_model_fork(
  p_owner text, p_key text, p_model text, p_name text, p_starter text, p_hash text, p_limit integer,
  p_permission text, p_source text, p_source_owner text, p_recipient text, p_grant text, p_revision bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  receipt jsonb;
  prior text;
BEGIN
  IF p_owner IS DISTINCT FROM p_recipient OR p_starter IS DISTINCT FROM 'blank' THEN RETURN '"conflict"'; END IF;
  -- Same order as transfer and reservation: access guard, account, model.
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.users WHERE id = p_owner FOR UPDATE;
  PERFORM 1 FROM public.model_fork_permissions p
    JOIN public.models m ON m.id = p.model_id AND m.owner_id = p.owner_id
    JOIN public.model_shares s ON s.grant_id = p.grant_id AND s.model_id = p.model_id AND s.user_id = p.recipient_id
    WHERE p.active AND p.id = p_permission AND p.model_id = p_source AND p.owner_id = p_source_owner
      AND p.recipient_id = p_recipient AND p.grant_id = p_grant AND p.revision = p_revision FOR UPDATE;
  IF NOT FOUND THEN RETURN '"conflict"'; END IF;

  -- Never attach provenance to an unrelated creation with a colliding key.
  SELECT model_id INTO prior FROM public.model_creations WHERE owner_id = p_owner AND creation_key = p_key;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM public.model_fork_origins WHERE copy_id = prior AND permission_id = p_permission
      AND grant_id = p_grant AND model_id = p_source AND owner_id = p_source_owner
      AND recipient_id = p_recipient AND revision = p_revision
  ) THEN RETURN '"conflict"'; END IF;
  receipt := public.web_reserve_model_creation(p_owner, p_key, p_model, p_name, p_starter, p_hash, p_limit);
  IF prior IS NULL AND jsonb_typeof(receipt) = 'object' THEN
    INSERT INTO public.model_fork_origins (copy_id, permission_id, grant_id, model_id, owner_id, recipient_id, revision)
      VALUES (p_model, p_permission, p_grant, p_source, p_source_owner, p_recipient, p_revision);
  END IF;
  RETURN receipt;
END;
$$;

REVOKE ALL ON FUNCTION public.web_retire_fork_permissions(), public.web_fork_permissions(text),
  public.web_previous_fork_permissions(text,text),
  public.web_set_fork_permission(text,text,text,text,text,bigint,boolean,text),
  public.web_reserve_model_fork(text,text,text,text,text,text,integer,text,text,text,text,text,bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_fork_permissions(text),
  public.web_previous_fork_permissions(text,text),
  public.web_set_fork_permission(text,text,text,text,text,bigint,boolean,text),
  public.web_reserve_model_fork(text,text,text,text,text,text,integer,text,text,text,text,text,bigint)
  TO service_role;
