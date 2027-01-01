-- Directory and invitation ownership is separate from quota and model custody.
-- This migration enrolls no organizations and moves no projects.
CREATE TABLE public.organization_owner_recovery_access (
  team_id text PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
  enrolled_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.organization_owner_settings (
  team_id text PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
  primary_owner_id text NOT NULL,
  owner_recovery boolean NOT NULL DEFAULT false,
  version uuid NOT NULL DEFAULT gen_random_uuid()
);
-- Settings and owner decisions outlive deleted accounts and deleted projects.
CREATE TABLE public.organization_owner_events (
  version uuid PRIMARY KEY,
  team_id text NOT NULL,
  primary_owner_id text NOT NULL,
  owner_recovery boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('owner','operator','revocation')),
  actor_id text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((source='owner') = (actor_id IS NOT NULL))
);
CREATE TABLE public.company_owner_recoveries (
  model_id text PRIMARY KEY,
  id uuid UNIQUE NOT NULL,
  team_id text NOT NULL,
  creator_id text NOT NULL,
  custodian_id text NOT NULL,
  actor_id text NOT NULL,
  settings_version uuid NOT NULL REFERENCES public.organization_owner_events(version),
  previous_id uuid REFERENCES public.company_model_recoveries(id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500 AND reason !~ U&'(^[[:space:]]|[[:space:]]$|[[:cntrl:]\0080-\009f\2028\2029])'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (actor_id<>creator_id AND creator_id<>custodian_id)
);
ALTER TABLE public.organization_owner_recovery_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_owner_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_owner_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_owner_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_owner_recovery_access,public.organization_owner_settings,
  public.organization_owner_events,public.company_owner_recoveries FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.organization_owner_recovery_access TO service_role;
GRANT SELECT,INSERT,UPDATE ON public.organization_owner_settings TO service_role;
GRANT SELECT,INSERT ON public.organization_owner_events,public.company_owner_recoveries TO service_role;

CREATE VIEW public.confirmed_organization_owners WITH (security_invoker=true) AS
  SELECT r.team_id,r.user_id,u.display_name
  FROM public.organization_roster r JOIN public.users u ON u.id=r.user_id
  WHERE r.role='owner' AND u.email_confirmed_at IS NOT NULL;

CREATE VIEW public.organization_owner_policy WITH (security_invoker=true) AS
  SELECT t.id AS team_id,COALESCE(p.user_id,t.owner_id) AS primary_owner_id,
    a.team_id IS NOT NULL AS available,
    COALESCE(s.owner_recovery,false) AND a.team_id IS NOT NULL AND p.user_id IS NOT NULL AS enabled,
    COALESCE(s.version,'00000000-0000-4000-8000-000000000000'::uuid) AS version
  FROM public.teams t LEFT JOIN public.organization_owner_settings s ON s.team_id=t.id
  LEFT JOIN public.confirmed_organization_owners p ON p.team_id=t.id AND p.user_id=s.primary_owner_id
  LEFT JOIN public.organization_owner_recovery_access a ON a.team_id=t.id;
REVOKE ALL ON public.confirmed_organization_owners,public.organization_owner_policy FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.confirmed_organization_owners,public.organization_owner_policy TO service_role;

-- A regrant must not restore direct recovery or a previously approved version.
CREATE FUNCTION public.web_invalidate_owner_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  revoked text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access',0));
  IF TG_TABLE_NAME='organization_co_owners' THEN revoked := OLD.user_id; END IF;
  WITH changed AS (
    INSERT INTO public.organization_owner_settings AS s(team_id,primary_owner_id,owner_recovery)
      SELECT id,owner_id,false FROM public.teams WHERE id=OLD.team_id
      ON CONFLICT(team_id) DO UPDATE SET owner_recovery=false,version=gen_random_uuid(),
        primary_owner_id=CASE WHEN s.primary_owner_id=revoked THEN excluded.primary_owner_id ELSE s.primary_owner_id END
    RETURNING s.version,s.team_id,s.primary_owner_id,s.owner_recovery
  )
  INSERT INTO public.organization_owner_events(version,team_id,primary_owner_id,owner_recovery,source)
    SELECT version,team_id,primary_owner_id,owner_recovery,'revocation' FROM changed;
  RETURN OLD;
END;
$$;
CREATE TRIGGER invalidate_owner_settings_on_owner_loss AFTER DELETE OR UPDATE ON public.organization_co_owners
  FOR EACH ROW EXECUTE FUNCTION public.web_invalidate_owner_settings();
CREATE TRIGGER invalidate_owner_settings_on_enrollment_loss AFTER DELETE OR UPDATE ON public.organization_owner_recovery_access
  FOR EACH ROW EXECUTE FUNCTION public.web_invalidate_owner_settings();

CREATE FUNCTION public.web_set_owner_settings(p_actor text,p_team text,p_primary text,p_recovery boolean,p_previous text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  revision uuid := gen_random_uuid();
  policy public.organization_owner_policy;
BEGIN
  IF (p_actor IS NULL AND current_user<>'postgres') OR p_recovery IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access',0));
  PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.users WHERE id IN (p_actor,p_primary) ORDER BY id FOR UPDATE;
  SELECT * INTO STRICT policy FROM public.organization_owner_policy WHERE team_id=p_team;
  IF policy.version::text IS DISTINCT FROM p_previous OR (p_recovery AND NOT policy.available)
    OR (policy.primary_owner_id=p_primary AND policy.enabled=p_recovery)
    OR NOT EXISTS (SELECT FROM public.confirmed_organization_owners WHERE team_id=p_team AND user_id=p_primary)
    OR (p_actor IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.confirmed_organization_owners WHERE team_id=p_team AND user_id=p_actor))
    THEN RETURN false; END IF;
  INSERT INTO public.organization_owner_settings(team_id,primary_owner_id,owner_recovery,version)
    VALUES(p_team,p_primary,p_recovery,revision)
    ON CONFLICT(team_id) DO UPDATE SET primary_owner_id=p_primary,owner_recovery=p_recovery,version=revision;
  INSERT INTO public.organization_owner_events(version,team_id,primary_owner_id,owner_recovery,actor_id,source)
    VALUES(revision,p_team,p_primary,p_recovery,p_actor,CASE WHEN p_actor IS NULL THEN 'operator' ELSE 'owner' END);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.web_organizations(p_actor text, p_model text, p_roster boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH mine AS (SELECT * FROM public.organization_authority WHERE user_id = p_actor),
  shared AS (SELECT s.team_id, s.role, d.id AS delegation FROM public.team_shares s
    LEFT JOIN public.organization_delegations d USING(model_id,team_id) JOIN public.models m ON s.model_id = m.id
    WHERE m.id = p_model AND m.owner_id = p_actor),
  visible AS (SELECT team_id FROM mine UNION SELECT team_id FROM shared),
  groups AS (
    SELECT t.id, t.name, u.display_name AS owner, u.display_name AS "primaryOwner",
      CASE WHEN me.role IS NOT NULL THEN p.primary_owner_id END AS "primaryOwnerId",
      (actor.user_id IS NOT NULL AND p.enabled) AS "ownerRecovery",
      (actor.user_id IS NOT NULL AND p.available) AS "ownerRecoveryAvailable",
      CASE WHEN actor.user_id IS NOT NULL THEN p.version END AS "settingsVersion",
      CASE WHEN actor.user_id IS NULL THEN '[]'::jsonb ELSE (
        SELECT jsonb_agg(jsonb_build_object('id',o.user_id,'name',o.display_name) ORDER BY o.display_name,o.user_id)
        FROM public.confirmed_organization_owners o WHERE o.team_id=t.id
      ) END AS owners,
      me.role, me.policy, COALESCE(me.rights,'') AS rights, s.role AS "grant", s.delegation,
      (SELECT count(*) FROM public.team_members WHERE team_id = t.id) + 1 AS size
    FROM visible v JOIN public.teams t ON t.id = v.team_id
    JOIN public.organization_owner_policy p ON p.team_id=t.id JOIN public.users u ON u.id=p.primary_owner_id
    LEFT JOIN public.confirmed_organization_owners actor ON actor.team_id=t.id AND actor.user_id=p_actor
    LEFT JOIN mine me ON me.team_id = t.id LEFT JOIN shared s ON s.team_id = t.id
  ), owned AS (
    SELECT m.id AS model, t.name FROM public.models m
    JOIN public.team_shares s ON s.model_id = m.id JOIN public.teams t ON t.id = s.team_id
    WHERE m.owner_id = p_actor AND p_model IS NULL AND NOT p_roster
  ), inbox AS (
    SELECT i.id, t.name, o.display_name AS owner FROM public.organization_invitations i
    JOIN public.teams t ON t.id = i.team_id
    JOIN public.organization_owner_policy p ON p.team_id=t.id JOIN public.users o ON o.id=p.primary_owner_id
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

-- Every recovery method requires the same original receipt, continuous
-- company grant, company-domain match, and clean transfer and fork history.
CREATE VIEW public.company_recovery_candidates WITH (security_invoker=true) AS
  SELECT m.id AS model_id,t.id AS team_id,m.owner_id AS creator_id,t.owner_id AS custodian_id,
    m.created_at,public.web_company_work_domain(creator.email) AS domain
  FROM public.model_creations r JOIN public.models m ON m.id=r.model_id AND m.owner_id=r.owner_id
  JOIN public.teams t ON t.id=r.organization_id AND t.created_at<m.created_at AND t.owner_id<>m.owner_id
  JOIN public.team_shares s ON s.team_id=t.id AND s.model_id=m.id AND s.role='edit'
    AND s.shared_by=m.owner_id AND s.created_at=m.created_at
  JOIN public.team_members author ON author.team_id=t.id AND author.user_id=m.owner_id AND author.created_at<m.created_at
  JOIN public.users creator ON creator.id=m.owner_id AND creator.email_confirmed_at IS NOT NULL
  JOIN public.users primary_owner ON primary_owner.id=t.owner_id AND primary_owner.email_confirmed_at IS NOT NULL
  WHERE m.created_at<'2027-01-01T03:43:27Z'::timestamptz AND r.state='ready' AND r.company_custodian IS NULL
    AND r.organization_role='edit'
    AND public.web_company_work_domain(primary_owner.email)=public.web_company_work_domain(creator.email)
    AND NOT EXISTS (SELECT FROM public.team_shares WHERE model_id=m.id AND team_id<>t.id)
    AND NOT EXISTS (SELECT FROM public.model_transfers WHERE model_id=m.id)
    AND NOT EXISTS (SELECT FROM public.model_fork_requests WHERE model_id=m.id)
    AND NOT EXISTS (SELECT FROM public.model_fork_permissions WHERE model_id=m.id)
    AND public.web_can_adopt_company_model(m.owner_id,m.id,t.id,2147483647);

REVOKE ALL ON public.company_recovery_candidates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_recovery_candidates TO service_role;

CREATE OR REPLACE VIEW public.company_recovery_pairs WITH (security_invoker=true) AS
  SELECT c.model_id,c.team_id,c.creator_id,c.custodian_id,co.user_id AS second_id,co.granted_at
  FROM public.company_recovery_candidates c
  JOIN public.organization_co_owners co ON co.team_id=c.team_id AND co.user_id NOT IN (c.creator_id,c.custodian_id)
  JOIN public.team_members member ON member.team_id=c.team_id AND member.user_id=co.user_id AND member.created_at<c.created_at
  JOIN public.users u ON u.id=co.user_id AND u.email_confirmed_at IS NOT NULL
  WHERE co.granted_at<=statement_timestamp() AND public.web_company_work_domain(u.email)=c.domain;

CREATE OR REPLACE FUNCTION public.web_company_recoveries(p_actor text,p_model text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH visible AS (
    SELECT m.id AS model,m.name,r.owner_id,creator.display_name,t.id AS team,t.name AS company,t.owner_id AS custodian,
      COALESCE(d.id,h.id) AS id,COALESCE(d.actor_id,h.requested_by) AS requested_by,
      COALESCE(d.recorded_at,h.requested_at) AS requested_at,COALESCE(d.reason,h.reason) AS reason,
      CASE WHEN d.id IS NULL THEN h.expires_at END AS expires_at,
      CASE WHEN d.id IS NULL THEN h.decided_by END AS decided_by,
      CASE WHEN d.id IS NULL THEN h.decided_at END AS decided_at,
      d.id IS NOT NULL AS direct,p.version,can_direct.allowed,
      CASE WHEN d.id IS NOT NULL THEN 'recovered' WHEN h.id IS NULL THEN 'eligible'
           WHEN h.state='pending' AND (h.expires_at<=clock_timestamp() OR NOT pair.live)
             THEN 'expired' ELSE h.state END AS status,
      pair.eligible,pair.can_decide
    FROM public.organization_roster a JOIN public.users u ON u.id=a.user_id AND u.email_confirmed_at IS NOT NULL
    JOIN public.teams t ON t.id=a.team_id JOIN public.team_shares s ON s.team_id=t.id
    JOIN public.models m ON m.id=s.model_id
    JOIN public.model_creations r ON r.model_id=m.id AND r.organization_id=t.id AND r.company_custodian IS NULL
    JOIN public.users creator ON creator.id=r.owner_id
    JOIN public.organization_owner_policy p ON p.team_id=t.id
    LEFT JOIN public.company_owner_recoveries d ON d.model_id=m.id AND d.team_id=t.id AND d.creator_id=r.owner_id
    CROSS JOIN LATERAL (
      SELECT p.enabled AND EXISTS (
        SELECT FROM public.company_recovery_candidates c
        WHERE c.team_id=t.id AND c.model_id=m.id AND a.created_at<c.created_at
          AND public.web_company_work_domain(u.email)=c.domain AND p_actor<>c.creator_id
          AND (p_actor=c.custodian_id OR EXISTS (SELECT FROM public.organization_co_owners co
            WHERE co.team_id=t.id AND co.user_id=p_actor AND co.granted_at<=statement_timestamp()))
          AND NOT EXISTS (SELECT FROM public.organization_co_owners co WHERE co.team_id=t.id AND co.user_id=c.creator_id)
          AND NOT EXISTS (SELECT FROM public.company_model_recoveries prior WHERE prior.model_id=m.id AND prior.state='declined')
      ) AS allowed
    ) can_direct
    LEFT JOIN LATERAL (SELECT * FROM public.company_model_recoveries
      WHERE model_id=m.id AND team_id=t.id AND creator_id=r.owner_id ORDER BY seq DESC LIMIT 1) h ON true
    CROSS JOIN LATERAL (
      SELECT COALESCE(bool_or(p_actor IN (p.custodian_id,p.second_id)),false) AS eligible,
        COALESCE(bool_or(p.granted_at<=h.requested_at AND p.custodian_id=h.custodian_id
          AND h.requested_by IN (p.custodian_id,p.second_id)),false) AS live,
        COALESCE(bool_or(p.granted_at<=h.requested_at AND h.requested_by IN (p.custodian_id,p.second_id)
          AND p_actor IN (p.custodian_id,p.second_id) AND p_actor<>h.requested_by),false) AS can_decide
      FROM public.company_recovery_pairs p WHERE p.model_id=m.id AND p.team_id=t.id
    ) pair
    WHERE r.state='ready' AND NOT m.is_template AND a.user_id=p_actor AND a.role='owner' AND (p_model IS NULL OR m.id=p_model)
      AND (pair.eligible OR h.id IS NOT NULL OR can_direct.allowed OR d.id IS NOT NULL) AND (m.owner_id=r.owner_id OR EXISTS
        (SELECT FROM public.company_models c WHERE c.model_id=m.id AND c.team_id=t.id AND c.created_by=r.owner_id))
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'modelId',model,'name',name,'organization',team,'company',company,'ownerId',owner_id,'ownerName',display_name,
    'custodianId',custodian,'state',status,'canRequest',eligible AND status NOT IN ('pending','recovered'),
    'settingsVersion',version,'direct',direct,
    'canRecover',allowed AND (status IN ('eligible','cancelled','expired') OR (status='pending' AND p_actor=requested_by)),
    'canDecide',status='pending' AND can_decide,'canCancel',status='pending' AND p_actor=requested_by,
    'requestId',id,'reason',reason,'requestedBy',requested_by,'requestedAt',requested_at,
    'decidedBy',decided_by,'decidedAt',decided_at,'expiresAt',expires_at) ORDER BY (status='pending') DESC,company,name,model),'[]')
  FROM visible
$$;

-- An owner action creates a new receipt. Never turn the requester into
-- their own reviewer or silently convert an old two-person decision.
CREATE FUNCTION public.web_recover_by_owner(p_actor text,p_model text,p_team text,p_owner text,
  p_request text,p_reason text,p_limit integer,p_previous text,p_version text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  item jsonb;
  custodian text;
BEGIN
  IF p_actor IS NULL OR p_actor=p_owner OR p_request IS NULL
    OR p_request !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 10 AND 500
    -- The browser limit counts UTF-16 code units. Non-BMP characters take two.
    OR char_length(p_reason)+regexp_count(p_reason COLLATE "C",U&'[\+010000-\+10FFFF]')>500
    OR p_reason ~ U&'(^[[:space:]]|[[:space:]]$|[[:cntrl:]\0080-\009f\2028\2029])'
    THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access',0));
  SELECT owner_id INTO custodian FROM public.teams WHERE id=p_team FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.team_members WHERE team_id=p_team AND user_id IN (p_actor,p_owner) ORDER BY user_id FOR UPDATE;
  PERFORM 1 FROM public.users WHERE id IN (p_actor,p_owner,custodian) OR id IN
    (SELECT primary_owner_id FROM public.organization_owner_settings WHERE team_id=p_team) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.models m JOIN public.team_shares s ON s.model_id=m.id AND s.team_id=p_team
    JOIN public.model_creations r ON r.model_id=m.id
    WHERE m.id=p_model AND m.owner_id=p_owner FOR UPDATE OF m,s,r;
  IF NOT FOUND THEN RETURN false; END IF;
  item := public.web_company_recoveries(p_actor,p_model)->0;
  IF (item->>'canRecover')::boolean IS NOT TRUE OR item->>'organization' IS DISTINCT FROM p_team
    OR item->>'ownerId' IS DISTINCT FROM p_owner OR item->>'custodianId' IS DISTINCT FROM custodian
    OR item->>'requestId' IS DISTINCT FROM p_previous OR item->>'settingsVersion' IS DISTINCT FROM p_version
    OR NOT public.web_can_adopt_company_model(p_owner,p_model,p_team,p_limit)
    OR EXISTS (SELECT FROM public.company_owner_recoveries WHERE id=p_request::uuid OR model_id=p_model)
    OR EXISTS (SELECT FROM public.company_model_recoveries WHERE id=p_request::uuid)
    THEN RETURN false; END IF;

  IF item->>'state'='pending' THEN
    UPDATE public.company_model_recoveries SET state='cancelled',decided_by=p_actor,decided_at=clock_timestamp()
      WHERE id=p_previous::uuid AND model_id=p_model AND requested_by=p_actor AND state='pending';
    IF NOT FOUND THEN RETURN false; END IF;
  ELSIF item->>'state'='expired' THEN
    UPDATE public.company_model_recoveries SET state='expired' WHERE id=p_previous::uuid AND state='pending';
  END IF;
  INSERT INTO public.company_owner_recoveries(id,model_id,team_id,creator_id,custodian_id,
    actor_id,settings_version,previous_id,reason)
    VALUES(p_request::uuid,p_model,p_team,p_owner,custodian,p_actor,p_version::uuid,p_previous::uuid,p_reason);
  UPDATE public.models SET owner_id=custodian WHERE id=p_model;
  INSERT INTO public.company_models(model_id,team_id,created_by) VALUES(p_model,p_team,p_owner);
  RETURN true;
END;
$$;

-- Both paths issue UUIDs. A replay across paths must not create a
-- second receipt. Both write transactions already hold the access lock.
CREATE FUNCTION public.web_check_recovery_id() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF EXISTS (SELECT FROM public.company_owner_recoveries WHERE id=NEW.id) THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_dual_recovery_id BEFORE INSERT ON public.company_model_recoveries
  FOR EACH ROW EXECUTE FUNCTION public.web_check_recovery_id();

REVOKE ALL ON FUNCTION public.web_check_recovery_id(),public.web_invalidate_owner_settings(),public.web_set_owner_settings(text,text,text,boolean,text),
  public.web_recover_by_owner(text,text,text,text,text,text,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.web_set_owner_settings(text,text,text,boolean,text),
  public.web_recover_by_owner(text,text,text,text,text,text,integer,text,text) TO service_role;
