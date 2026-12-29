-- Invitations on native hosted models follow effective personal and team access.
-- Check the sender at creation, discovery and redemption, including after a downgrade.
CREATE OR REPLACE FUNCTION public.web_can_invite(p_model TEXT, p_sender TEXT, p_role TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.models WHERE id = p_model AND owner_id = p_sender)
      OR EXISTS (SELECT 1 FROM public.model_share_sources
                 WHERE model_id = p_model AND user_id = p_sender AND (role = 'edit' OR p_role = 'view'))
$$;

-- Preserve the original PostgREST parameter name p_owner for rolling deployments.
CREATE OR REPLACE FUNCTION public.web_create_model_invitation(
  p_id TEXT, p_model TEXT, p_owner TEXT, p_email TEXT, p_role TEXT, p_token_hash TEXT, p_expires_at TIMESTAMPTZ
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  sender ALIAS FOR p_owner;
  model_owner TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT owner_id INTO model_owner FROM public.models WHERE id = p_model FOR UPDATE;
  IF NOT FOUND OR NOT public.web_can_invite(p_model, sender, p_role) THEN RETURN FALSE; END IF;
  -- A collaborator may resend their own invitation but cannot displace someone else's.
  IF sender <> model_owner AND EXISTS (
    SELECT 1 FROM public.model_invitations i WHERE i.model_id = p_model AND i.email = lower(p_email)
      AND i.state = 'open' AND i.expires_at > now() AND i.invited_by <> sender
      AND public.web_can_invite(i.model_id, i.invited_by, i.role)
  ) THEN RETURN FALSE; END IF;
  UPDATE public.model_invitations SET state = 'cancelled', answered_at = clock_timestamp()
    WHERE model_id = p_model AND email = lower(p_email) AND state = 'open';
  INSERT INTO public.model_invitations (id, model_id, email, role, token_hash, invited_by, created_at, expires_at, state)
    VALUES (p_id, p_model, lower(p_email), p_role, p_token_hash, sender, clock_timestamp(), p_expires_at, 'open');
  RETURN TRUE;
END;
$$;

-- Open, unexpired invitations for an address or a link, while each inviter
-- can still grant the invited role. One of the two arguments is given.
CREATE OR REPLACE FUNCTION public.web_open_model_invitations(p_email TEXT, p_token_hash TEXT)
RETURNS TABLE (
  id TEXT, model_id TEXT, email TEXT, role TEXT, invited_by TEXT, created_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
  model_name TEXT, inviter_name TEXT
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.model_id, i.email, i.role, i.invited_by, i.created_at, i.expires_at, m.name, u.display_name
  FROM public.model_invitations AS i
  JOIN public.models AS m ON m.id = i.model_id AND public.web_can_invite(i.model_id, i.invited_by, i.role)
  JOIN public.users AS u ON u.id = i.invited_by
  WHERE i.state = 'open' AND i.expires_at > now()
    AND (p_email IS NULL OR i.email = lower(p_email))
    AND (p_token_hash IS NULL OR i.token_hash = p_token_hash)
    AND (p_email IS NOT NULL OR p_token_hash IS NOT NULL)
  ORDER BY i.created_at, i.id
$$;

-- Answers an open, unexpired invitation for the account's current, confirmed
-- address, while the sender can still grant that role. Only an owner
-- invitation may change the role of an existing personal share.
CREATE OR REPLACE FUNCTION public.web_respond_model_invitation(p_id TEXT, p_user TEXT, p_action TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  invitation public.model_invitations;
  result_state TEXT;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('accept', 'decline') THEN RAISE EXCEPTION 'Invalid invitation action'; END IF;
  -- The same order as handover acceptance: access guard, account rows, then model rows.
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT i.* INTO invitation FROM public.model_invitations AS i
    JOIN public.users AS u ON u.id = p_user AND lower(u.email) = i.email AND u.email_confirmed_at IS NOT NULL
    JOIN public.models AS m ON m.id = i.model_id AND public.web_can_invite(i.model_id, i.invited_by, i.role) AND m.owner_id <> u.id
    WHERE i.id = p_id AND i.state = 'open' AND i.expires_at > clock_timestamp()
    FOR UPDATE OF i;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  result_state := CASE WHEN p_action = 'accept' THEN 'accepted' ELSE 'declined' END;
  UPDATE public.model_invitations SET state = result_state, answered_by = p_user, answered_at = clock_timestamp() WHERE id = p_id;
  IF result_state = 'accepted' THEN
    INSERT INTO public.model_shares (model_id, user_id, role, invited_by)
      VALUES (invitation.model_id, p_user, invitation.role, invitation.invited_by)
      ON CONFLICT (model_id, user_id) DO UPDATE SET role = excluded.role
        WHERE excluded.invited_by = (SELECT owner_id FROM public.models WHERE id = excluded.model_id);
  END IF;
  RETURN result_state;
END;
$$;

-- Management follows ownership, independent of who sent an invitation.
CREATE OR REPLACE FUNCTION public.web_outgoing_model_invitations(p_model TEXT, p_owner TEXT)
RETURNS TABLE (
  id TEXT, model_id TEXT, email TEXT, role TEXT, invited_by TEXT, created_at TIMESTAMPTZ, expires_at TIMESTAMPTZ
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.id, i.model_id, i.email, i.role, i.invited_by, i.created_at, i.expires_at
  FROM public.model_invitations i JOIN public.models m ON m.id = i.model_id
  WHERE i.model_id = p_model AND m.owner_id = p_owner AND i.state = 'open'
  ORDER BY i.created_at, i.id
$$;

CREATE OR REPLACE FUNCTION public.web_cancel_model_invitation(p_id TEXT, p_model TEXT, p_owner TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.model_invitations i SET state = 'cancelled', answered_at = clock_timestamp()
    FROM public.models m WHERE i.id = p_id AND i.model_id = p_model AND i.state = 'open'
    AND m.id = i.model_id AND m.owner_id = p_owner;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.web_can_invite(TEXT,TEXT,TEXT), public.web_outgoing_model_invitations(TEXT,TEXT),
  public.web_cancel_model_invitation(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_can_invite(TEXT,TEXT,TEXT), public.web_outgoing_model_invitations(TEXT,TEXT),
  public.web_cancel_model_invitation(TEXT,TEXT,TEXT) TO service_role;
