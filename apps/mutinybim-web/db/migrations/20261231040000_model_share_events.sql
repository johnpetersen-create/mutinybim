-- Immutable audit history of personal share grants, role changes and removals (#2334).
-- Only the current model owner may read a model's share history via web_model_share_events.
-- Team grants remain read-only without team names or members.
CREATE TABLE IF NOT EXISTS public.model_share_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::TEXT),
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  target_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  target_name TEXT NOT NULL,
  target_email TEXT NOT NULL,
  actor_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK (event_kind IN ('granted', 'role_changed', 'removed')),
  previous_role TEXT CHECK (previous_role IN ('view', 'edit')),
  role TEXT CHECK (role IN ('view', 'edit')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (event_kind = 'granted' AND previous_role IS NULL AND role IS NOT NULL)
    OR (event_kind = 'role_changed' AND previous_role IS NOT NULL AND role IS NOT NULL AND previous_role <> role)
    OR (event_kind = 'removed' AND previous_role IS NOT NULL AND role IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS model_share_events_model_idx ON public.model_share_events (model_id, recorded_at DESC, seq DESC);
ALTER TABLE public.model_share_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.model_share_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.model_share_events TO service_role;

CREATE OR REPLACE FUNCTION public.web_record_model_share_event(
  p_model TEXT,
  p_target TEXT,
  p_actor TEXT,
  p_event TEXT,
  p_previous_role TEXT,
  p_role TEXT
) RETURNS VOID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.model_share_events (
    model_id, target_user_id, target_name, target_email,
    actor_user_id, actor_name, event_kind, previous_role, role, recorded_at
  )
  SELECT p_model, target.id, target.display_name, target.email,
         actor.id, actor.display_name, p_event, p_previous_role, p_role, clock_timestamp()
  FROM public.users AS target, public.users AS actor
  WHERE target.id = p_target AND actor.id = p_actor;
END;
$$;

-- Owner-gated read of a model's recent personal share history, newest first.
CREATE OR REPLACE FUNCTION public.web_model_share_events(p_model TEXT, p_owner TEXT, p_limit INTEGER)
RETURNS TABLE (
  id TEXT,
  model_id TEXT,
  target_user_id TEXT,
  target_name TEXT,
  target_email TEXT,
  actor_user_id TEXT,
  actor_name TEXT,
  event_kind TEXT,
  previous_role TEXT,
  role TEXT,
  recorded_at TIMESTAMPTZ
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT e.id, e.model_id, e.target_user_id, e.target_name, e.target_email,
         e.actor_user_id, e.actor_name, e.event_kind, e.previous_role, e.role, e.recorded_at
  FROM public.model_share_events AS e
  JOIN public.models AS m ON m.id = e.model_id
  WHERE e.model_id = p_model AND m.owner_id = p_owner
  ORDER BY e.recorded_at DESC, e.seq DESC
  LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
$$;

-- A role form targets the grant that was displayed. Record role_changed only when the role actually changes.
CREATE OR REPLACE FUNCTION public.web_update_model_share_role(p_model TEXT, p_user TEXT, p_owner TEXT, p_grant TEXT, p_role TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  old_role TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id = p_model AND owner_id = p_owner AND owner_id <> p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT role INTO old_role FROM public.model_shares
    WHERE model_id = p_model AND user_id = p_user AND grant_id = p_grant
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF old_role IS DISTINCT FROM p_role THEN
    UPDATE public.model_shares SET role = p_role
      WHERE model_id = p_model AND user_id = p_user AND grant_id = p_grant;
    PERFORM public.web_record_model_share_event(p_model, p_user, p_owner, 'role_changed', old_role, p_role);
  END IF;
  RETURN true;
END;
$$;

-- Direct share add / role update / removal, recording the matching history event atomically.
CREATE OR REPLACE FUNCTION public.web_change_model_share(p_model TEXT, p_owner TEXT, p_user TEXT, p_role TEXT)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  old_role TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models WHERE id = p_model AND owner_id = p_owner AND owner_id <> p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_role IS NULL THEN
    DELETE FROM public.model_shares WHERE model_id = p_model AND user_id = p_user RETURNING role INTO old_role;
    IF FOUND THEN
      PERFORM public.web_record_model_share_event(p_model, p_user, p_owner, 'removed', old_role, NULL);
    END IF;
  ELSE
    SELECT role INTO old_role FROM public.model_shares
      WHERE model_id = p_model AND user_id = p_user
      FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.model_shares(model_id, user_id, role, invited_by) VALUES (p_model, p_user, p_role, p_owner);
      PERFORM public.web_record_model_share_event(p_model, p_user, p_owner, 'granted', NULL, p_role);
    ELSIF old_role IS DISTINCT FROM p_role THEN
      UPDATE public.model_shares SET role = p_role WHERE model_id = p_model AND user_id = p_user;
      PERFORM public.web_record_model_share_event(p_model, p_user, p_owner, 'role_changed', old_role, p_role);
    END IF;
  END IF;
  RETURN true;
END;
$$;

-- Answers an open, unexpired invitation, recording granted or role_changed when a personal share is created or updated.
CREATE OR REPLACE FUNCTION public.web_respond_model_invitation(p_id TEXT, p_user TEXT, p_action TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  invitation public.model_invitations;
  model_owner TEXT;
  old_role TEXT;
  result_state TEXT;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('accept', 'decline') THEN RAISE EXCEPTION 'Invalid invitation action'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT i.* INTO invitation FROM public.model_invitations AS i
    JOIN public.users AS u ON u.id = p_user AND lower(u.email) = i.email AND u.email_confirmed_at IS NOT NULL
    JOIN public.models AS m ON m.id = i.model_id AND public.web_can_invite(i.model_id, i.invited_by, i.role) AND m.owner_id <> u.id
    WHERE i.id = p_id AND i.state = 'open' AND i.expires_at > clock_timestamp()
    FOR UPDATE OF i;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  SELECT owner_id INTO model_owner FROM public.models WHERE id = invitation.model_id;
  result_state := CASE WHEN p_action = 'accept' THEN 'accepted' ELSE 'declined' END;
  UPDATE public.model_invitations SET state = result_state, answered_by = p_user, answered_at = clock_timestamp() WHERE id = p_id;
  IF result_state = 'accepted' THEN
    SELECT role INTO old_role FROM public.model_shares
      WHERE model_id = invitation.model_id AND user_id = p_user
      FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.model_shares (model_id, user_id, role, invited_by)
        VALUES (invitation.model_id, p_user, invitation.role, invitation.invited_by);
      PERFORM public.web_record_model_share_event(invitation.model_id, p_user, invitation.invited_by, 'granted', NULL, invitation.role);
    ELSIF invitation.invited_by = model_owner AND old_role IS DISTINCT FROM invitation.role THEN
      UPDATE public.model_shares SET role = invitation.role
        WHERE model_id = invitation.model_id AND user_id = p_user;
      PERFORM public.web_record_model_share_event(invitation.model_id, p_user, invitation.invited_by, 'role_changed', old_role, invitation.role);
    END IF;
  END IF;
  RETURN result_state;
END;
$$;

-- Record a retained personal share granted during an accepted ownership handover.
CREATE OR REPLACE FUNCTION public.web_respond_model_transfer(p_id TEXT, p_actor TEXT, p_action TEXT, p_limit INTEGER)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  offer public.model_transfers;
  result_state TEXT;
  current_owner TEXT;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('accept','cancel','decline') OR p_limit IS NULL OR p_limit < 0 THEN
    RAISE EXCEPTION 'Invalid response parameters';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT * INTO offer FROM public.model_transfers WHERE id = p_id;
  IF NOT FOUND OR p_actor IS DISTINCT FROM (CASE WHEN p_action = 'cancel' THEN offer.sender_id ELSE offer.recipient_id END) THEN
    RETURN to_jsonb('unavailable'::TEXT);
  END IF;
  IF offer.state = 'accepted' AND p_action <> 'accept' THEN RETURN to_jsonb('unavailable'::TEXT); END IF;
  IF offer.state <> 'open' THEN RETURN to_jsonb(offer); END IF;
  PERFORM u.id FROM public.users u WHERE u.id IN (offer.sender_id, offer.recipient_id) ORDER BY u.id FOR UPDATE;
  SELECT owner_id INTO current_owner FROM public.models WHERE id = offer.model_id FOR UPDATE;
  SELECT * INTO STRICT offer FROM public.model_transfers WHERE id = p_id FOR UPDATE;
  IF offer.state <> 'open' THEN RETURN to_jsonb(offer); END IF;
  IF offer.expires_at <= clock_timestamp() THEN result_state := 'expired';
  ELSIF p_action = 'cancel' THEN result_state := 'cancelled';
  ELSIF p_action = 'decline' THEN result_state := 'declined';
  ELSIF current_owner IS DISTINCT FROM offer.sender_id OR NOT EXISTS (
    SELECT 1 FROM public.model_shares WHERE model_id = offer.model_id AND user_id = p_actor AND grant_id = offer.share_id
  ) THEN result_state := 'invalidated';
  ELSIF public.web_account_model_slots(p_actor) >= p_limit THEN RETURN to_jsonb('quota'::TEXT);
  ELSE result_state := 'accepted';
  END IF;
  UPDATE public.model_transfers SET state = result_state, accepted_at = CASE WHEN result_state = 'accepted' THEN clock_timestamp() END
    WHERE id = p_id RETURNING * INTO offer;
  IF result_state = 'accepted' THEN
    UPDATE public.models SET owner_id = p_actor WHERE id = offer.model_id;
    DELETE FROM public.model_shares WHERE model_id = offer.model_id AND user_id IN (p_actor, offer.sender_id);
    IF offer.retained <> 'none' THEN
      INSERT INTO public.model_shares(model_id, user_id, role, invited_by) VALUES (offer.model_id, offer.sender_id, offer.retained, p_actor);
      PERFORM public.web_record_model_share_event(offer.model_id, offer.sender_id, p_actor, 'granted', NULL, offer.retained);
    END IF;
  END IF;
  RETURN to_jsonb(offer);
END;
$$;

REVOKE ALL ON FUNCTION public.web_record_model_share_event(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT),
  public.web_model_share_events(TEXT,TEXT,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_record_model_share_event(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT),
  public.web_model_share_events(TEXT,TEXT,INTEGER) TO service_role;
