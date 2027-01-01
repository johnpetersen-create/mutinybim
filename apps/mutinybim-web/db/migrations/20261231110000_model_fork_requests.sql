-- The most recent request is scoped to one accepted personal share.
-- Keep terminal IDs so a stale submission cannot recreate a cancelled request.
CREATE TABLE public.model_fork_requests (
  id text PRIMARY KEY,
  grant_id text NOT NULL UNIQUE REFERENCES public.model_shares(grant_id) ON DELETE CASCADE,
  model_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  owner_id text NOT NULL,
  recipient_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  state text NOT NULL CHECK (state IN ('pending','cancelled','declined','approved')),
  CHECK (owner_id <> recipient_id)
);
CREATE INDEX model_fork_requests_owner ON public.model_fork_requests(owner_id);
CREATE INDEX model_fork_requests_recipient ON public.model_fork_requests(recipient_id);
CREATE INDEX model_fork_requests_source ON public.model_fork_requests(model_id);
ALTER TABLE public.model_fork_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.model_fork_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.model_fork_requests TO service_role;

CREATE FUNCTION public.web_retire_fork_requests() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.model_fork_requests WHERE model_id = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER web_retire_fork_requests AFTER UPDATE OF owner_id ON public.models
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION public.web_retire_fork_requests();

-- Direct grants and request approvals both satisfy a pending request. Stopping
-- the permission later must never leave that request available for replay.
CREATE FUNCTION public.web_close_fork_request() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.model_fork_requests SET state = 'approved'
    WHERE grant_id = NEW.grant_id AND revision = NEW.revision AND state = 'pending';
  RETURN NEW;
END;
$$;
CREATE TRIGGER web_close_fork_request AFTER INSERT OR UPDATE ON public.model_fork_permissions
  FOR EACH ROW WHEN (NEW.active) EXECUTE FUNCTION public.web_close_fork_request();

CREATE FUNCTION public.web_fork_requests(p_user text)
RETURNS TABLE (id text, "modelId" text, "ownerId" text, "recipientId" text, "grantId" text, revision bigint, state text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT r.id, r.model_id, r.owner_id, r.recipient_id, r.grant_id, r.revision, r.state
  FROM public.model_fork_requests r
  JOIN public.models m ON m.id = r.model_id AND m.owner_id = r.owner_id
  JOIN public.model_shares s ON s.grant_id = r.grant_id AND s.model_id = r.model_id AND s.user_id = r.recipient_id
  WHERE p_user IN (r.owner_id, r.recipient_id)
  ORDER BY r.id
$$;

CREATE FUNCTION public.web_save_fork_request(
  p_actor text, p_action text, p_request text, p_source text, p_source_owner text, p_recipient text,
  p_grant text, p_revision bigint, p_previous text, p_permission text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  prior public.model_fork_requests%ROWTYPE;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('request','cancel','decline','approve')
    OR p_actor IS DISTINCT FROM (CASE WHEN p_action IN ('request','cancel') THEN p_recipient ELSE p_source_owner END)
    OR NULLIF(p_request,'') IS NULL OR p_revision IS NULL OR p_revision NOT BETWEEN 0 AND 9007199254740991
    THEN RETURN false; END IF;

  -- Serialize with web_set_fork_permission, share changes, handover and fork reservations.
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.models m JOIN public.model_shares s ON s.model_id = m.id
    WHERE m.id = p_source AND m.owner_id = p_source_owner AND m.owner_id <> p_recipient
      AND s.user_id = p_recipient AND s.grant_id = p_grant FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO prior FROM public.model_fork_requests WHERE grant_id = p_grant FOR UPDATE;
  IF p_action = 'request' THEN
    IF prior.id IS DISTINCT FROM p_previous OR p_previous = p_request
      OR (prior.state = 'pending' AND prior.revision >= p_revision)
      OR EXISTS (SELECT FROM public.model_fork_permissions
        WHERE grant_id = p_grant AND active AND revision >= p_revision)
      THEN RETURN false; END IF;
    INSERT INTO public.model_fork_requests (id,grant_id,model_id,owner_id,recipient_id,revision,state)
      VALUES (p_request,p_grant,p_source,p_source_owner,p_recipient,p_revision,'pending')
      ON CONFLICT (grant_id) DO UPDATE SET id = excluded.id, revision = excluded.revision, state = 'pending';
  ELSIF prior.id IS DISTINCT FROM p_request OR prior.state <> 'pending' OR prior.revision <> p_revision THEN
    RETURN false;
  ELSIF p_action = 'approve' THEN
    IF NULLIF(p_permission,'') IS NULL THEN RETURN false; END IF;
    -- The grant trigger closes the exact request in this transaction.
    INSERT INTO public.model_fork_permissions AS old (id,grant_id,model_id,owner_id,recipient_id,revision)
      VALUES (p_permission,p_grant,p_source,p_source_owner,p_recipient,p_revision)
      ON CONFLICT (grant_id) DO UPDATE SET id = excluded.id, revision = excluded.revision, active = true
      WHERE old.id <> excluded.id AND (NOT old.active OR old.revision < excluded.revision);
  ELSE
    UPDATE public.model_fork_requests SET state = CASE WHEN p_action = 'cancel' THEN 'cancelled' ELSE 'declined' END
      WHERE id = p_request;
  END IF;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.web_retire_fork_requests(), public.web_close_fork_request(),
  public.web_fork_requests(text), public.web_save_fork_request(text,text,text,text,text,text,text,bigint,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_fork_requests(text),
  public.web_save_fork_request(text,text,text,text,text,text,text,bigint,text,text)
  TO service_role;
