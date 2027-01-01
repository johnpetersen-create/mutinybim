-- No change to existing models at rollout. Only a separately attested
-- request and a second owner's decision can bind a legacy company model.
-- Receipts survive deletion of the accounts, model and organization.
CREATE TABLE public.company_model_recoveries (
  id uuid PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  model_id text NOT NULL,
  team_id text NOT NULL,
  creator_id text NOT NULL,
  custodian_id text NOT NULL,
  requested_by text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500 AND reason !~ U&'(^[[:space:]]|[[:space:]]$|[[:cntrl:]\0080-\009f\2028\2029])'),
  requested_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','expired','declined','cancelled','recovered')),
  decided_by text,
  decided_at timestamptz,
  CHECK (expires_at=requested_at+interval '168 hours'),
  CHECK (creator_id<>requested_by AND creator_id<>custodian_id AND creator_id<>decided_by),
  CHECK ((state IN ('pending','expired'))=(decided_at IS NULL) AND (state IN ('pending','expired'))=(decided_by IS NULL)),
  CHECK ((state='cancelled')=(requested_by=decided_by)),
  CHECK (state NOT IN ('declined','recovered') OR custodian_id IN (requested_by,decided_by))
);
CREATE INDEX company_recovery_latest ON public.company_model_recoveries(model_id,seq DESC);
CREATE UNIQUE INDEX company_recovery_pending ON public.company_model_recoveries(model_id) WHERE state='pending';
ALTER TABLE public.company_model_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_model_recoveries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE(state,decided_by,decided_at) ON public.company_model_recoveries TO service_role;

-- Regranting a share or second-owner role must never revive a pending
-- authorization. Serialize operator role changes with the final decision.
CREATE FUNCTION public.web_invalidate_company_recovery() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access',0));
  IF TG_TABLE_NAME='team_shares' THEN
    UPDATE public.company_model_recoveries SET state='expired'
      WHERE model_id=OLD.model_id AND team_id=OLD.team_id AND state='pending';
  ELSE
    UPDATE public.company_model_recoveries SET state='expired'
      WHERE team_id=OLD.team_id AND state='pending';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER retire_recovery_on_owner_change AFTER DELETE OR UPDATE ON public.organization_co_owners
  FOR EACH ROW EXECUTE FUNCTION public.web_invalidate_company_recovery();
CREATE TRIGGER retire_recovery_on_grant_change AFTER DELETE OR UPDATE ON public.team_shares
  FOR EACH ROW EXECUTE FUNCTION public.web_invalidate_company_recovery();

CREATE FUNCTION public.web_company_work_domain(p_email text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = '' AS $$
  SELECT domain FROM (SELECT split_part(lower(p_email),'@',2) AS domain) x
  WHERE lower(p_email) ~ '^[^[:space:]@]+@[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
    AND char_length(domain)<=253 AND domain NOT IN ('gmail.com','googlemail.com','yahoo.com','hotmail.com','outlook.com','live.com','msn.com',
      'icloud.com','me.com','aol.com','proton.me','protonmail.com','mail.com','gmx.com','gmx.net','fastmail.com',
      'yandex.com','yandex.ru','qq.com','163.com','pm.me')
$$;

-- Publication stamped both the model and its initial team grant with now()
-- in one transaction. Later sharing, regranting or changing role loses that
-- evidence. A co-owner's membership must predate the model and the co-owner
-- designation must predate the request. Admin privileges do not qualify.
CREATE VIEW public.company_recovery_pairs WITH (security_invoker=true) AS
  SELECT m.id AS model_id,t.id AS team_id,m.owner_id AS creator_id,t.owner_id AS custodian_id,
    co.user_id AS second_id,co.granted_at
  FROM public.model_creations r JOIN public.models m ON m.id=r.model_id AND m.owner_id=r.owner_id
  JOIN public.teams t ON t.id=r.organization_id AND t.created_at<m.created_at AND t.owner_id<>m.owner_id
  JOIN public.team_shares s ON s.team_id=t.id AND s.model_id=m.id AND s.role='edit'
    AND s.shared_by=m.owner_id AND s.created_at=m.created_at
  JOIN public.team_members author ON author.team_id=t.id AND author.user_id=m.owner_id AND author.created_at<m.created_at
  JOIN public.organization_co_owners co ON co.team_id=t.id AND co.user_id NOT IN (m.owner_id,t.owner_id)
  JOIN public.team_members member ON member.team_id=t.id AND member.user_id=co.user_id AND member.created_at<m.created_at
  JOIN public.users creator ON creator.id=m.owner_id AND creator.email_confirmed_at IS NOT NULL
  JOIN public.users primary_owner ON primary_owner.id=t.owner_id AND primary_owner.email_confirmed_at IS NOT NULL
  JOIN public.users second_owner ON second_owner.id=co.user_id AND second_owner.email_confirmed_at IS NOT NULL
  WHERE m.created_at<'2027-01-01T03:43:27Z'::timestamptz AND r.state='ready' AND r.company_custodian IS NULL
    AND r.organization_role='edit' AND co.granted_at<=statement_timestamp()
    AND public.web_company_work_domain(primary_owner.email)=public.web_company_work_domain(creator.email)
    AND public.web_company_work_domain(primary_owner.email)=public.web_company_work_domain(second_owner.email)
    AND NOT EXISTS (SELECT FROM public.team_shares WHERE model_id=m.id AND team_id<>t.id)
    AND NOT EXISTS (SELECT FROM public.model_transfers WHERE model_id=m.id)
    AND NOT EXISTS (SELECT FROM public.model_fork_requests WHERE model_id=m.id)
    AND NOT EXISTS (SELECT FROM public.model_fork_permissions WHERE model_id=m.id)
    AND public.web_can_adopt_company_model(m.owner_id,m.id,t.id,2147483647);
REVOKE ALL ON public.company_recovery_pairs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_recovery_pairs TO service_role;

-- Only confirmed, current owners with model access see the latest receipt.
-- The optional model filter is also used to recheck authorization under lock.
CREATE FUNCTION public.web_company_recoveries(p_actor text,p_model text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH visible AS (
    SELECT m.id AS model,m.name,r.owner_id,creator.display_name,t.id AS team,t.name AS company,t.owner_id AS custodian,
      h.id,h.requested_by,h.requested_at,h.reason,h.expires_at,h.decided_by,h.decided_at,
      CASE WHEN h.id IS NULL THEN 'eligible'
           WHEN h.state='pending' AND (h.expires_at<=clock_timestamp() OR NOT pair.live)
             THEN 'expired' ELSE h.state END AS status,
      pair.eligible,pair.can_decide
    FROM public.organization_roster a JOIN public.users u ON u.id=a.user_id AND u.email_confirmed_at IS NOT NULL
    JOIN public.teams t ON t.id=a.team_id JOIN public.team_shares s ON s.team_id=t.id
    JOIN public.models m ON m.id=s.model_id
    JOIN public.model_creations r ON r.model_id=m.id AND r.organization_id=t.id AND r.company_custodian IS NULL
    JOIN public.users creator ON creator.id=r.owner_id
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
      AND (pair.eligible OR h.id IS NOT NULL) AND (m.owner_id=r.owner_id OR EXISTS
        (SELECT FROM public.company_models c WHERE c.model_id=m.id AND c.team_id=t.id AND c.created_by=r.owner_id))
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'modelId',model,'name',name,'organization',team,'company',company,'ownerId',owner_id,'ownerName',display_name,
    'custodianId',custodian,'state',status,'canRequest',eligible AND status NOT IN ('pending','recovered'),
    'canDecide',status='pending' AND can_decide,'canCancel',status='pending' AND p_actor=requested_by,
    'requestId',id,'reason',reason,'requestedBy',requested_by,'requestedAt',requested_at,
    'decidedBy',decided_by,'decidedAt',decided_at,'expiresAt',expires_at) ORDER BY (status='pending') DESC,company,name,model),'[]')
  FROM visible
$$;

CREATE FUNCTION public.web_recover_company_model(p_actor text,p_model text,p_team text,p_owner text,
  p_request text,p_action text,p_reason text,p_limit integer,p_previous text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  item jsonb;
  custodian text;
  moment timestamptz;
BEGIN
  IF p_actor IS NULL OR p_actor=p_owner OR p_action IS NULL OR p_action NOT IN ('request','approve','decline','cancel')
    OR p_request IS NULL OR p_request !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR (p_action='request' AND (p_reason IS NULL OR char_length(p_reason) NOT BETWEEN 10 AND 500
      OR p_reason ~ U&'(^[[:space:]]|[[:space:]]$|[[:cntrl:]\0080-\009f\2028\2029])'))
    OR (p_action<>'request' AND p_reason IS NOT NULL) THEN RETURN false; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access',0));
  SELECT owner_id INTO custodian FROM public.teams WHERE id=p_team FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.team_members WHERE team_id=p_team AND
    (user_id=p_owner OR user_id IN (SELECT user_id FROM public.organization_co_owners WHERE team_id=p_team))
    ORDER BY user_id FOR UPDATE;
  PERFORM 1 FROM public.users WHERE id IN (p_actor,p_owner,custodian) OR id IN
    (SELECT user_id FROM public.organization_co_owners WHERE team_id=p_team) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.models m JOIN public.team_shares s ON s.model_id=m.id AND s.team_id=p_team
    JOIN public.model_creations r ON r.model_id=m.id
    WHERE m.id=p_model AND m.owner_id=p_owner FOR UPDATE OF m,s,r;
  IF NOT FOUND THEN RETURN false; END IF;

  item := public.web_company_recoveries(p_actor,p_model)->0;
  IF item IS NULL OR item->>'organization' IS DISTINCT FROM p_team OR item->>'ownerId' IS DISTINCT FROM p_owner
    OR item->>'custodianId' IS DISTINCT FROM custodian THEN RETURN false; END IF;
  -- The existing adoption predicate checks the creator's eligible model and
  -- the custodian's slot limit. The actual actors are the two named owners.
  IF p_action IN ('request','approve') AND NOT public.web_can_adopt_company_model(p_owner,p_model,p_team,p_limit)
    THEN RETURN false; END IF;
  moment := clock_timestamp();
  IF p_action='request' THEN
    -- A stale form cannot reopen a request after another owner decided it.
    IF item->>'requestId' IS DISTINCT FROM p_previous OR (item->>'canRequest')::boolean IS NOT TRUE OR EXISTS
      (SELECT FROM public.company_model_recoveries WHERE id=p_request::uuid) THEN RETURN false; END IF;
    UPDATE public.company_model_recoveries SET state='expired' WHERE model_id=p_model AND state='pending';
    INSERT INTO public.company_model_recoveries(id,model_id,team_id,creator_id,custodian_id,requested_by,
      reason,requested_at,expires_at)
    VALUES (p_request::uuid,p_model,p_team,p_owner,custodian,p_actor,p_reason,moment,moment+interval '168 hours')
    ON CONFLICT DO NOTHING;
    RETURN FOUND;
  END IF;
  IF item->>'requestId' IS DISTINCT FROM lower(p_request)
    OR (item->>(CASE WHEN p_action='cancel' THEN 'canCancel' ELSE 'canDecide' END))::boolean IS NOT TRUE
    THEN RETURN false; END IF;
  UPDATE public.company_model_recoveries SET decided_by=p_actor,decided_at=moment,
    state=CASE p_action WHEN 'approve' THEN 'recovered' WHEN 'decline' THEN 'declined' ELSE 'cancelled' END
    WHERE id=p_request::uuid AND state='pending' AND expires_at>moment;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_action='approve' THEN
    UPDATE public.models SET owner_id=custodian WHERE id=p_model;
    INSERT INTO public.company_models(model_id,team_id,created_by) VALUES(p_model,p_team,p_owner);
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.web_invalidate_company_recovery(), public.web_company_work_domain(text),
  public.web_company_recoveries(text,text), public.web_recover_company_model(text,text,text,text,text,text,text,integer,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_company_work_domain(text), public.web_company_recoveries(text,text),
  public.web_recover_company_model(text,text,text,text,text,text,text,integer,text) TO service_role;
