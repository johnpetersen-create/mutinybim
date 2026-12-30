-- Existing memberships keep their previous powers. A delegation only lives
-- as long as this particular share, model owner and organization.
CREATE TABLE public.organization_permissions (
  team_id text NOT NULL, user_id text NOT NULL,
  permission text NOT NULL CHECK (permission IN ('admin','invite','remove','share')),
  PRIMARY KEY(team_id,user_id,permission),
  FOREIGN KEY(team_id,user_id) REFERENCES public.team_members(team_id,user_id) ON DELETE CASCADE
);
CREATE TABLE public.organization_delegations (
  model_id text NOT NULL, team_id text NOT NULL, id text NOT NULL,
  PRIMARY KEY(model_id,team_id),
  FOREIGN KEY(model_id,team_id) REFERENCES public.team_shares(model_id,team_id) ON DELETE CASCADE
);
CREATE INDEX delegated_by_team ON public.organization_delegations(team_id,model_id);
ALTER TABLE public.organization_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_delegations ENABLE ROW LEVEL SECURITY;

CREATE VIEW public.organization_authority WITH (security_invoker = true) AS
  SELECT r.*, array_to_string(p.grants, ',') AS rights,
    r.role = 'owner' OR 'admin' = ANY(p.grants) AS administer,
    r.role IN ('owner','manager') OR p.grants && ARRAY['admin','invite'] AS invite_people,
    r.role IN ('owner','manager') OR p.grants && ARRAY['admin','remove'] AS remove_people,
    r.role = 'owner' OR p.grants && ARRAY['admin','share'] AS manage_shares
  FROM public.organization_roster r
  CROSS JOIN LATERAL (SELECT ARRAY(SELECT permission FROM public.organization_permissions
    WHERE team_id=r.team_id AND user_id=r.user_id ORDER BY permission COLLATE "C") AS grants) p;

REVOKE ALL ON public.organization_permissions, public.organization_delegations, public.organization_authority
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organization_authority TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.organization_permissions, public.organization_delegations TO service_role;

CREATE FUNCTION public.reset_model_delegation() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.organization_delegations WHERE model_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.reset_model_delegation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_model_delegation() TO service_role;
CREATE TRIGGER reset_model_delegation AFTER UPDATE OF owner_id,is_template ON public.models
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id OR NEW.is_template)
  EXECUTE FUNCTION public.reset_model_delegation();

CREATE OR REPLACE FUNCTION public.web_organizations(p_actor text, p_model text, p_roster boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH mine AS (SELECT * FROM public.organization_authority WHERE user_id = p_actor),
  shared AS (SELECT s.team_id, s.role, d.id AS delegation FROM public.team_shares s
    LEFT JOIN public.organization_delegations d USING(model_id,team_id) JOIN public.models m ON s.model_id = m.id
    WHERE m.id = p_model AND m.owner_id = p_actor),
  visible AS (SELECT team_id FROM mine UNION SELECT team_id FROM shared),
  groups AS (
    SELECT t.id, t.name, u.display_name AS owner, me.role, COALESCE(me.rights,'') AS rights, s.role AS "grant", s.delegation,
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
    SELECT r.team_id AS team, r.user_id AS id, u.display_name AS name, r.role, r.rights, r.created_at AS since
    FROM mine JOIN public.organization_authority r USING(team_id)
    JOIN public.users u ON u.id = r.user_id WHERE p_roster
  ), pending AS (
    SELECT i.team_id AS team, i.id, i.email FROM public.organization_invitations i
    JOIN mine USING(team_id) WHERE p_roster AND mine.invite_people AND i.expires_at > now()
  ), delegated AS (
    SELECT d.team_id AS team, d.model_id AS model, d.id, m.name, u.display_name AS owner, s.role AS "grant"
    FROM mine JOIN public.organization_delegations d USING(team_id)
    JOIN public.team_shares s USING(model_id,team_id) JOIN public.models m ON m.id=d.model_id
    JOIN public.users u ON u.id=m.owner_id WHERE p_roster AND mine.manage_shares AND NOT m.is_template
  )
  SELECT jsonb_build_object(
    'groups', COALESCE((SELECT jsonb_agg(g ORDER BY g.name, g.id) FROM groups g), '[]'),
    'owned', COALESCE((SELECT jsonb_agg(o ORDER BY o.name) FROM owned o), '[]'),
    'inbox', COALESCE((SELECT jsonb_agg(i) FROM inbox i), '[]'),
    'members', COALESCE((SELECT jsonb_agg(m ORDER BY m.name) FROM members m), '[]'),
    'delegated', COALESCE((SELECT jsonb_agg(d ORDER BY d.name) FROM delegated d), '[]'),
    'pending', COALESCE((SELECT jsonb_agg(p ORDER BY p.email) FROM pending p), '[]'))
$$;

CREATE OR REPLACE FUNCTION public.web_change_organization(p_actor text, p_change jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  op text := p_change->>'action';
  org text := p_change->>'team';
  person text := p_change->>'person';
  model text := p_change->>'model';
  requested text := p_change->>'grant';
  address text;
  mine public.organization_authority;
  target public.organization_authority;
  grants text[] := '{}';
  next_role text := 'member';
  prior_grant text;
  current_owner text;
  delegation text;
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
  SELECT * INTO mine FROM public.organization_authority WHERE team_id = org AND user_id = p_actor;
  IF op IN ('accept','decline','cancel') THEN
    IF op = 'cancel' THEN
      IF mine.invite_people IS NOT TRUE THEN RETURN false; END IF;
    ELSIF address IS DISTINCT FROM invite.email THEN RETURN false;
    END IF;
    IF op = 'accept' AND mine.role IS NULL THEN
      INSERT INTO public.team_members(team_id,user_id,role,added_by) VALUES (org,p_actor,'member',invite.invited_by);
    END IF;
    DELETE FROM public.organization_invitations WHERE id = invite.id;
    RETURN true;
  ELSIF op = 'invite' AND mine.invite_people AND address IS NOT NULL THEN
    INSERT INTO public.organization_invitations(id,team_id,email,invited_by,expires_at)
    SELECT i.id,org,i.email,p_actor,now() + interval '7 days'
    FROM jsonb_to_recordset(p_change->'invitations') AS i(id text,email text)
    ON CONFLICT(team_id,email) DO UPDATE SET id=excluded.id, invited_by=excluded.invited_by, expires_at=excluded.expires_at;
    RETURN true;
  ELSIF op IN ('share','delegate','revoke','manageShare') THEN
    SELECT owner_id INTO current_owner FROM public.models WHERE id = model AND NOT is_template FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT s.role,d.id INTO prior_grant,delegation FROM public.team_shares s
      LEFT JOIN public.organization_delegations d USING(model_id,team_id)
      WHERE s.model_id = model AND s.team_id = org;
    IF prior_grant IS DISTINCT FROM (p_change->>'previous') THEN RETURN false; END IF;
    IF op = 'manageShare' THEN
      IF mine.manage_shares IS NOT TRUE OR address IS NULL OR delegation IS NULL
        OR delegation IS DISTINCT FROM (p_change->>'id') THEN RETURN false; END IF;
    ELSIF current_owner IS DISTINCT FROM p_actor THEN RETURN false;
    ELSIF op = 'delegate' THEN
      IF prior_grant IS NULL OR mine.role IS NULL OR address IS NULL OR delegation IS NOT NULL
        OR NULLIF(p_change->>'id','') IS NULL THEN RETURN false; END IF;
      INSERT INTO public.organization_delegations(model_id,team_id,id) VALUES (model,org,p_change->>'id');
      RETURN true;
    ELSIF op = 'revoke' THEN
      DELETE FROM public.organization_delegations WHERE model_id=model AND team_id=org AND id=p_change->>'id';
      RETURN FOUND;
    END IF;
    IF NOT (p_change ? 'grant') OR requested NOT IN ('edit','view') THEN RETURN false; END IF;
    IF requested IS NULL THEN
      DELETE FROM public.team_shares WHERE model_id = model AND team_id = org;
      RETURN FOUND;
    END IF;
    IF mine.role IS NULL OR address IS NULL THEN RETURN false; END IF;
    INSERT INTO public.team_shares(model_id,team_id,role,shared_by) VALUES (model,org,requested,p_actor)
      ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=now();
    RETURN true;
  END IF;
  SELECT * INTO target FROM public.organization_authority WHERE team_id = org AND user_id = person
    AND created_at = (p_change->>'since')::timestamptz;
  IF NOT FOUND OR target.role = 'owner' OR mine.role IS NULL THEN RETURN false; END IF;
  IF op = 'remove' AND (p_actor = person OR mine.role = 'owner' OR
      (mine.administer AND NOT target.administer) OR
      (mine.remove_people AND target.role = 'member' AND target.rights = '')) THEN
    DELETE FROM public.organization_delegations WHERE team_id = org AND model_id IN
      (SELECT id FROM public.models WHERE owner_id = person);
    DELETE FROM public.team_members WHERE team_id = org AND user_id = person;
    DELETE FROM public.organization_invitations WHERE team_id = org AND
      (invited_by = person OR email = (SELECT lower(email) FROM public.users WHERE id = person));
    RETURN true;
  END IF;
  IF address IS NULL OR p_actor = person OR NOT mine.administer OR
     (target.administer AND mine.role <> 'owner') THEN RETURN false; END IF;
  IF op = 'permissions' THEN
    IF (target.role || ':' || target.rights) IS DISTINCT FROM (p_change->>'previous')
      OR jsonb_typeof(p_change->'rights') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    grants := ARRAY(SELECT jsonb_array_elements_text(p_change->'rights'));
    IF NOT grants <@ ARRAY['admin','invite','remove','share']
      OR cardinality(grants) <> (SELECT count(DISTINCT g) FROM unnest(grants) g)
      OR ('admin' = ANY(grants) AND (mine.role <> 'owner' OR cardinality(grants) <> 1)) THEN RETURN false; END IF;
    IF cardinality(grants) = 2 AND grants @> ARRAY['invite','remove'] THEN
      next_role := 'manager';
      grants := '{}';
    END IF;
  ELSIF mine.role = 'owner' AND target.rights = '' AND
      ((op = 'promote' AND target.role = 'member') OR (op = 'demote' AND target.role = 'manager')) THEN
    IF op = 'promote' THEN next_role := 'manager'; END IF;
  ELSE RETURN false;
  END IF;
  UPDATE public.team_members SET role = next_role WHERE team_id = org AND user_id = person;
  DELETE FROM public.organization_permissions WHERE team_id = org AND user_id = person;
  INSERT INTO public.organization_permissions(team_id,user_id,permission) SELECT org,person,unnest(grants);
  IF next_role <> 'manager' AND NOT (grants && ARRAY['invite','admin']) THEN
    DELETE FROM public.organization_invitations WHERE team_id = org AND invited_by = person;
  END IF;
  RETURN true;
END;
$$;
