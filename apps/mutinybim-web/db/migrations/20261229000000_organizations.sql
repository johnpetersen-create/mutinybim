-- Organization is the hosted name for a reusable team roster. Only the web
-- service can supply an authenticated actor. No browser access to the directory.
CREATE TABLE public.organization_invitations (
  id text PRIMARY KEY,
  team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  email text NOT NULL,
  invited_by text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  UNIQUE(team_id, email)
);
CREATE INDEX organization_inbox ON public.organization_invitations(email, expires_at);
ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;
CREATE VIEW public.organization_roster WITH (security_invoker = true) AS
  SELECT id AS team_id, owner_id AS user_id, 'owner' AS role, created_at FROM public.teams
  UNION ALL SELECT team_id, user_id, role, created_at FROM public.team_members;
REVOKE ALL ON public.organization_invitations, public.organization_roster FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organization_roster TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.organization_invitations TO service_role;

CREATE FUNCTION public.web_organizations(p_actor text, p_model text, p_roster boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH mine AS (SELECT team_id, role FROM public.organization_roster WHERE user_id = p_actor),
  shared AS (SELECT s.team_id, s.role FROM public.team_shares s JOIN public.models m ON s.model_id = m.id
    WHERE m.id = p_model AND m.owner_id = p_actor),
  visible AS (SELECT team_id FROM mine UNION SELECT team_id FROM shared),
  groups AS (
    SELECT t.id, t.name, u.display_name AS owner, me.role, s.role AS "grant",
      (SELECT count(*) FROM public.team_members WHERE team_id = t.id) + 1 AS size
    FROM visible v JOIN public.teams t ON t.id = v.team_id JOIN public.users u ON u.id = t.owner_id
    LEFT JOIN mine me ON me.team_id = t.id LEFT JOIN shared s ON s.team_id = t.id
  ), owned AS (
    SELECT m.id AS model, t.name FROM public.models m
    JOIN public.team_shares s ON s.model_id = m.id JOIN public.teams t ON t.id = s.team_id
    WHERE m.owner_id = p_actor AND p_model IS NULL AND NOT p_roster
  ), inbox AS (
    SELECT i.id, t.name, o.display_name AS owner FROM public.organization_invitations i
    JOIN public.teams t ON t.id = i.team_id JOIN public.users o ON o.id = t.owner_id
    JOIN public.users u ON lower(u.email) = i.email
    WHERE u.id = p_actor AND u.email_confirmed_at IS NOT NULL AND i.expires_at > now()
  ), members AS (
    SELECT r.team_id AS team, r.user_id AS id, u.display_name AS name, r.role, r.created_at AS since
    FROM mine JOIN public.organization_roster r USING(team_id)
    JOIN public.users u ON u.id = r.user_id WHERE p_roster
  ), pending AS (
    SELECT i.team_id AS team, i.id, i.email FROM public.organization_invitations i
    JOIN mine USING(team_id) WHERE p_roster AND mine.role IN ('owner','manager') AND i.expires_at > now()
  )
  SELECT jsonb_build_object(
    'groups', COALESCE((SELECT jsonb_agg(g ORDER BY g.name, g.id) FROM groups g), '[]'),
    'owned', COALESCE((SELECT jsonb_agg(o ORDER BY o.name) FROM owned o), '[]'),
    'inbox', COALESCE((SELECT jsonb_agg(i) FROM inbox i), '[]'),
    'members', COALESCE((SELECT jsonb_agg(m ORDER BY m.name) FROM members m), '[]'),
    'pending', COALESCE((SELECT jsonb_agg(p ORDER BY p.email) FROM pending p), '[]'))
$$;

CREATE FUNCTION public.web_change_organization(p_actor text, p_change jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op text := p_change->>'action';
  org text := p_change->>'team';
  person text := p_change->>'person';
  model text := p_change->>'model';
  requested text := p_change->>'grant';
  address text;
  mine text;
  target text;
  invite public.organization_invitations;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT lower(email) INTO address FROM public.users WHERE id = p_actor AND email_confirmed_at IS NOT NULL;
  IF op = 'create' AND address IS NOT NULL THEN
    INSERT INTO public.teams(id,name,owner_id,created_by) VALUES (org,p_change->>'name',p_actor,p_actor);
    RETURN true;
  END IF;
  IF op IN ('accept','decline','cancel') THEN
    SELECT * INTO invite FROM public.organization_invitations WHERE id = p_change->>'id' AND expires_at > now() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    org := invite.team_id;
  END IF;
  SELECT role INTO mine FROM public.organization_roster WHERE team_id = org AND user_id = p_actor;
  IF op IN ('accept','decline','cancel') THEN
    IF op = 'cancel' THEN
      IF mine IS NULL OR mine NOT IN ('owner','manager') THEN RETURN false; END IF;
    ELSIF address IS DISTINCT FROM invite.email THEN RETURN false;
    END IF;
    IF op = 'accept' AND mine IS NULL THEN
      INSERT INTO public.team_members(team_id,user_id,role,added_by) VALUES (org,p_actor,'member',invite.invited_by);
    END IF;
    DELETE FROM public.organization_invitations WHERE id = invite.id;
    RETURN true;
  ELSIF op = 'invite' AND mine IN ('owner','manager') AND address IS NOT NULL THEN
    INSERT INTO public.organization_invitations(id,team_id,email,invited_by,expires_at)
    SELECT i.id,org,i.email,p_actor,now() + interval '7 days'
    FROM jsonb_to_recordset(p_change->'invitations') AS i(id text,email text)
    ON CONFLICT(team_id,email) DO UPDATE SET id=excluded.id, invited_by=excluded.invited_by, expires_at=excluded.expires_at;
    RETURN true;
  ELSIF op = 'share' THEN
    PERFORM 1 FROM public.models WHERE id = model AND owner_id = p_actor AND NOT is_template FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT role INTO target FROM public.team_shares WHERE model_id = model AND team_id = org;
    IF target IS DISTINCT FROM (p_change->>'previous') THEN RETURN false; END IF;
    IF requested IS NULL THEN
      DELETE FROM public.team_shares WHERE model_id = model AND team_id = org;
      RETURN FOUND;
    END IF;
    IF mine IS NULL OR address IS NULL THEN RETURN false; END IF;
    INSERT INTO public.team_shares(model_id,team_id,role,shared_by) VALUES (model,org,requested,p_actor)
      ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=now();
    RETURN true;
  END IF;
  SELECT role INTO target FROM public.team_members WHERE team_id = org AND user_id = person
    AND created_at = (p_change->>'since')::timestamptz;
  IF NOT FOUND THEN RETURN false; END IF;
  IF op = 'remove' AND (p_actor = person OR mine = 'owner' OR (mine = 'manager' AND target = 'member')) THEN
    DELETE FROM public.team_members WHERE team_id = org AND user_id = person;
    DELETE FROM public.organization_invitations WHERE team_id = org AND
      (invited_by = person OR email = (SELECT lower(email) FROM public.users WHERE id = person));
    RETURN true;
  ELSIF mine = 'owner' AND ((op = 'promote' AND target = 'member') OR (op = 'demote' AND target = 'manager')) THEN
    UPDATE public.team_members SET role = CASE WHEN op = 'promote' THEN 'manager' ELSE 'member' END
      WHERE team_id = org AND user_id = person;
    RETURN true;
  END IF;
  RETURN false;
END;
$$;

-- Keep the requested audience with the creation receipt. Retries must never
-- re-share a model whose owner has since removed the grant.
ALTER TABLE public.model_creations ADD COLUMN organization_id text,
  ADD COLUMN organization_role text CHECK (organization_role IN ('view','edit'));

CREATE FUNCTION public.web_reserve_shared_model(p_owner text, p_key text, p_model text, p_name text,
  p_starter text, p_hash text, p_limit integer, p_team text, p_role text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  receipt jsonb;
  existing boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  existing := EXISTS (SELECT 1 FROM public.model_creations WHERE owner_id = p_owner AND creation_key = p_key);
  receipt := public.web_reserve_model_creation(p_owner,p_key,p_model,p_name,p_starter,p_hash,p_limit);
  IF existing OR jsonb_typeof(receipt) <> 'object' THEN RETURN receipt; END IF;
  UPDATE public.model_creations SET organization_id = p_team, organization_role = p_role
    WHERE owner_id = p_owner AND creation_key = p_key;
  RETURN receipt || jsonb_build_object('organization_id',p_team,'organization_role',p_role);
END;
$$;

CREATE FUNCTION public.web_share_new_model() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.team_shares(model_id,team_id,role,shared_by)
    SELECT NEW.model_id, r.team_id, NEW.organization_role, r.user_id
    FROM public.organization_roster r JOIN public.users u ON u.id = r.user_id
    WHERE r.team_id = NEW.organization_id AND r.user_id = NEW.owner_id AND u.email_confirmed_at IS NOT NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER web_share_new_model AFTER UPDATE OF state ON public.model_creations
  FOR EACH ROW WHEN (OLD.state = 'reserved' AND NEW.state = 'ready' AND NEW.organization_id IS NOT NULL)
  EXECUTE FUNCTION public.web_share_new_model();

REVOKE ALL ON FUNCTION public.web_organizations(text,text,boolean), public.web_change_organization(text,jsonb),
  public.web_reserve_shared_model(text,text,text,text,text,text,integer,text,text), public.web_share_new_model()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_organizations(text,text,boolean), public.web_change_organization(text,jsonb),
  public.web_reserve_shared_model(text,text,text,text,text,text,integer,text,text), public.web_share_new_model()
  TO service_role;
