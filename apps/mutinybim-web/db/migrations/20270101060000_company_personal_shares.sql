-- A role change or removal must still target the same person and live grant.
-- Record the real administrator, including when managing a company model.
CREATE FUNCTION public.web_manage_personal_share(
  p_actor text, p_model text, p_recipient text, p_grant_id text, p_previous text, p_role text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  model_owner text;
BEGIN
  IF p_actor = p_recipient OR p_previous IS NULL OR p_previous NOT IN ('edit','view')
    OR p_role = p_previous OR (p_role IS NOT NULL AND p_role NOT IN ('edit','view'))
    THEN RETURN false; END IF;

  -- Serialize with grants, organization permission changes and handovers.
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams t JOIN public.company_models c ON c.team_id = t.id
    WHERE c.model_id = p_model FOR UPDATE OF t;
  SELECT m.owner_id INTO model_owner FROM public.models m JOIN public.users u ON u.id = p_actor
    WHERE m.id = p_model AND NOT m.is_template AND m.owner_id <> p_recipient AND u.email_confirmed_at IS NOT NULL
    FOR UPDATE OF m;
  IF NOT FOUND OR (model_owner <> p_actor AND public.web_can_manage_company_model(p_actor,p_model) IS NOT TRUE)
    THEN RETURN false; END IF;

  IF p_role IS NULL THEN
    DELETE FROM public.model_shares
      WHERE model_id = p_model AND user_id = p_recipient AND grant_id = p_grant_id AND role = p_previous;
  ELSE
    UPDATE public.model_shares SET role = p_role
      WHERE model_id = p_model AND user_id = p_recipient AND grant_id = p_grant_id AND role = p_previous;
  END IF;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.web_record_model_share_event(p_model,p_recipient,p_actor,
    CASE WHEN p_role IS NULL THEN 'removed' ELSE 'role_changed' END,p_previous,p_role);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.web_manage_personal_share(text,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_manage_personal_share(text,text,text,text,text,text) TO service_role;

-- A custodian is still the source owner on the exact original receipt. The
-- actual actor must independently have authority, and cannot allow their own copy.
CREATE FUNCTION public.web_manage_company_fork(
  p_actor text, p_permission text, p_source text, p_source_owner text, p_recipient text,
  p_grant text, p_revision bigint, p_allow boolean, p_previous text, p_request text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_actor = p_recipient OR p_allow IS NULL OR p_permission = ''
    OR (p_permission IS NULL AND (p_allow OR p_request IS NULL))
    OR (p_request IS NOT NULL AND (p_previous IS NOT NULL OR p_request = '' OR (NOT p_allow AND p_permission IS NOT NULL)))
    THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams t JOIN public.company_models c ON c.team_id = t.id
    WHERE c.model_id = p_source FOR UPDATE OF t;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.models m JOIN public.users u ON u.id = p_actor
    WHERE m.id = p_source AND NOT m.is_template AND m.owner_id = p_source_owner AND u.email_confirmed_at IS NOT NULL
    FOR UPDATE OF m;
  IF NOT FOUND OR public.web_can_manage_company_model(p_actor,p_source) IS NOT TRUE THEN RETURN false; END IF;
  IF p_request IS NULL THEN
    RETURN public.web_set_fork_permission(p_permission,p_source,p_source_owner,p_recipient,p_grant,p_revision,p_allow,p_previous);
  END IF;

  -- An answer always needs the exact pending request. Declining it does not
  -- revoke an existing permission for a different revision.
  PERFORM 1 FROM public.model_fork_requests r JOIN public.model_shares s ON s.grant_id=r.grant_id
    WHERE r.id=p_request AND r.grant_id=p_grant AND r.state='pending' AND r.revision=p_revision
      AND r.model_id=p_source AND r.owner_id=p_source_owner AND r.recipient_id=p_recipient
      AND s.model_id=p_source AND s.user_id=p_recipient FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_allow THEN
    INSERT INTO public.model_fork_permissions AS prior (id,grant_id,model_id,owner_id,recipient_id,revision)
      VALUES (p_permission,p_grant,p_source,p_source_owner,p_recipient,p_revision)
      ON CONFLICT (grant_id) DO UPDATE SET id=excluded.id, revision=excluded.revision, active=true
      WHERE prior.id <> excluded.id AND (NOT prior.active OR prior.revision < excluded.revision);
  ELSE
    UPDATE public.model_fork_requests SET state='declined' WHERE id=p_request;
  END IF;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.web_manage_company_fork(text,text,text,text,text,text,bigint,boolean,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_manage_company_fork(text,text,text,text,text,text,bigint,boolean,text,text)
  TO service_role;

-- Lock and verify current company administration before cancelling one open
-- invitation. A replacement invitation has its own ID and cannot be cancelled
-- by replaying a decision for the prior one.
CREATE FUNCTION public.web_cancel_company_invitation(p_actor text, p_model text, p_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  custodian text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams t JOIN public.company_models c ON c.team_id=t.id
    WHERE c.model_id=p_model FOR UPDATE OF t;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT m.owner_id INTO custodian FROM public.models m WHERE m.id=p_model AND NOT m.is_template FOR UPDATE;
  IF NOT FOUND OR public.web_can_manage_company_model(p_actor,p_model) IS NOT TRUE THEN RETURN false; END IF;
  RETURN public.web_cancel_model_invitation(p_id,p_model,custodian);
END;
$$;

REVOKE ALL ON FUNCTION public.web_cancel_company_invitation(text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_cancel_company_invitation(text,text,text) TO service_role;
