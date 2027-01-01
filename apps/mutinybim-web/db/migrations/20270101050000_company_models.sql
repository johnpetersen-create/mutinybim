-- Explicit custody only. Existing team shares remain personal models until
-- their current owner adopts them. Access always comes from live grants.
CREATE TABLE public.company_models (
  model_id text PRIMARY KEY REFERENCES public.models(id) ON DELETE CASCADE,
  team_id text NOT NULL,
  created_by text NOT NULL,
  FOREIGN KEY(model_id,team_id) REFERENCES public.team_shares(model_id,team_id)
);
CREATE INDEX company_models_team ON public.company_models(team_id);
ALTER TABLE public.company_models ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_models FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,INSERT ON public.company_models TO service_role;

CREATE FUNCTION public.web_guard_company_model() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME='team_shares' THEN
    IF NEW.role <> 'edit' AND EXISTS (SELECT FROM public.company_models WHERE model_id=OLD.model_id AND team_id=OLD.team_id)
      THEN RAISE EXCEPTION 'The owning company keeps edit access'; END IF;
  ELSIF TG_TABLE_NAME='teams' THEN
    IF EXISTS (SELECT FROM public.company_models WHERE team_id=OLD.id) THEN RAISE EXCEPTION 'Company custody must be maintained'; END IF;
  ELSIF EXISTS (SELECT FROM public.company_models WHERE model_id=OLD.id) THEN
    RAISE EXCEPTION 'A company model cannot be transferred';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_company_share BEFORE UPDATE OF role ON public.team_shares FOR EACH ROW
  EXECUTE FUNCTION public.web_guard_company_model();
CREATE TRIGGER protect_company_model BEFORE UPDATE OF owner_id ON public.models FOR EACH ROW
  WHEN (NEW.owner_id IS DISTINCT FROM OLD.owner_id) EXECUTE FUNCTION public.web_guard_company_model();
CREATE TRIGGER protect_company_custodian BEFORE UPDATE OF owner_id ON public.teams FOR EACH ROW
  WHEN (NEW.owner_id IS DISTINCT FROM OLD.owner_id) EXECUTE FUNCTION public.web_guard_company_model();

-- Refuse stale forms under the same lock as share, adoption and transfer.
ALTER FUNCTION public.web_change_organization(text,jsonb) RENAME TO web_change_organization_unbound;
CREATE FUNCTION public.web_change_organization(p_actor text, p_change jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_change ? 'model' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
    IF EXISTS (SELECT FROM public.company_models WHERE model_id=p_change->>'model' AND team_id=p_change->>'team')
      THEN RETURN false; END IF;
  END IF;
  RETURN public.web_change_organization_unbound(p_actor,p_change);
END;
$$;
ALTER FUNCTION public.web_offer_model_transfer(text,text,text,text,text) RENAME TO web_offer_personal_transfer;
CREATE FUNCTION public.web_offer_model_transfer(p_id text, p_model text, p_sender text, p_recipient text, p_retained text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  IF EXISTS (SELECT FROM public.company_models WHERE model_id=p_model) THEN RETURN to_jsonb('unavailable'::text); END IF;
  RETURN public.web_offer_personal_transfer(p_id,p_model,p_sender,p_recipient,p_retained);
END;
$$;

CREATE FUNCTION public.web_company_custodian(p_actor text,p_team text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT t.owner_id FROM public.teams t JOIN public.organization_roster r ON r.team_id=t.id
  JOIN public.users u ON u.id=r.user_id WHERE t.id=p_team AND r.user_id=p_actor AND u.email_confirmed_at IS NOT NULL
$$;

CREATE FUNCTION public.web_can_manage_company_model(p_actor text,p_model text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (SELECT FROM public.company_models c JOIN public.organization_authority a USING(team_id)
    JOIN public.users u ON u.id=a.user_id WHERE c.model_id=p_model AND a.user_id=p_actor
      AND u.email_confirmed_at IS NOT NULL AND a.administer)
$$;

CREATE FUNCTION public.web_company_fork_inbox(p_actor text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'modelId',r.model_id,'ownerId',r.owner_id,
    'recipientId',r.recipient_id,'grantId',r.grant_id,'revision',r.revision,'state',r.state) ORDER BY r.id), '[]')
  FROM public.model_fork_requests r
  JOIN public.models m ON m.id=r.model_id AND m.owner_id=r.owner_id
  JOIN public.model_shares s ON s.grant_id=r.grant_id AND s.model_id=r.model_id AND s.user_id=r.recipient_id
  WHERE r.state='pending' AND p_actor NOT IN (r.owner_id,r.recipient_id)
    AND public.web_can_manage_company_model(p_actor,r.model_id)
$$;

CREATE FUNCTION public.web_company_models(p_actor text,p_model text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_object_agg(c.model_id, jsonb_build_object(
    'team',t.id,'name',t.name,'creatorId',CASE WHEN r.user_id IS NULL THEN '' ELSE c.created_by END,
    'canManage',public.web_can_manage_company_model(p_actor,c.model_id))), '{}')
  FROM public.company_models c JOIN public.teams t ON t.id=c.team_id
    LEFT JOIN public.organization_roster r ON r.team_id=c.team_id AND r.user_id=p_actor
  WHERE (p_model IS NULL OR c.model_id=p_model) AND (r.user_id IS NOT NULL OR EXISTS
    (SELECT FROM public.model_share_sources g WHERE g.model_id=c.model_id AND g.user_id=p_actor))
$$;

CREATE FUNCTION public.web_company_partners(p_actor text,p_model text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('team',t.id,'name',t.name,'grant',s.role) ORDER BY t.name,t.id), '[]')
  FROM public.team_shares s JOIN public.teams t ON s.team_id=t.id
  WHERE s.model_id=p_model AND public.web_can_manage_company_model(p_actor,p_model)
$$;

CREATE FUNCTION public.web_change_company_partner(p_actor text,p_model text,p_team text,p_previous text,p_grant text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  company text;
  prior text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  SELECT team_id INTO company FROM public.company_models WHERE model_id=p_model;
  IF company IS NULL OR p_team IS NULL OR company=p_team OR p_grant IS NOT DISTINCT FROM p_previous
    OR p_grant NOT IN ('view','edit') THEN RETURN false; END IF;
  PERFORM 1 FROM public.teams WHERE id IN (company,p_team) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.models WHERE id=p_model FOR UPDATE;
  IF NOT public.web_can_manage_company_model(p_actor,p_model) THEN RETURN false; END IF;
  SELECT role INTO prior FROM public.team_shares WHERE model_id=p_model AND team_id=p_team FOR UPDATE;
  IF prior IS DISTINCT FROM p_previous THEN RETURN false; END IF;
  IF p_grant IS NULL THEN
    DELETE FROM public.team_shares WHERE model_id=p_model AND team_id=p_team;
    RETURN FOUND;
  END IF;
  IF (prior IS DISTINCT FROM 'edit' OR p_grant<>'view') AND public.web_company_custodian(p_actor,p_team) IS NULL
    THEN RETURN false; END IF;
  INSERT INTO public.team_shares(model_id,team_id,role,shared_by) VALUES (p_model,p_team,p_grant,p_actor)
    ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=now();
  RETURN true;
END;
$$;

-- Charge one slot to the eventual custodian. The request key and receipt
-- always stay with the initiating person. Pin this membership for recovery.
ALTER TABLE public.model_creations ADD COLUMN company_custodian text, ADD COLUMN company_since timestamptz,
  ADD CHECK (company_custodian IS NULL OR
    (company_since IS NOT NULL AND organization_id IS NOT NULL AND organization_role IS NOT DISTINCT FROM 'edit'));
CREATE INDEX company_reservations ON public.model_creations(company_custodian) WHERE state='reserved';
-- No reservation survives the membership it was made under, even if
-- the user rejoins in the same transaction with an identical timestamp.
CREATE FUNCTION public.web_end_company_reservations() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.model_creations SET state='abandoned' WHERE owner_id=OLD.user_id AND organization_id=OLD.team_id
    AND company_custodian IS NOT NULL AND state='reserved';
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.web_end_company_reservations() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER abandon_company_reservations AFTER DELETE ON public.team_members
  FOR EACH ROW EXECUTE FUNCTION public.web_end_company_reservations();

CREATE OR REPLACE FUNCTION public.web_account_model_slots(p_owner text)
RETURNS bigint LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT (SELECT count(*) FROM public.models WHERE owner_id=p_owner)
    + (SELECT count(*) FROM public.model_creations WHERE COALESCE(company_custodian,owner_id)=p_owner AND state='reserved')
$$;

CREATE FUNCTION public.web_reserve_company_model(p_owner text,p_key text,p_model text,p_name text,
  p_starter text,p_hash text,p_limit integer,p_team text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  custodian text;
  since timestamptz;
  receipt jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  custodian := public.web_company_custodian(p_owner,p_team);
  IF custodian IS NULL OR p_limit IS NULL OR p_limit<0 THEN RETURN to_jsonb('conflict'::text); END IF;
  SELECT created_at INTO since FROM public.organization_roster WHERE team_id=p_team AND user_id=p_owner;
  PERFORM 1 FROM public.users WHERE id IN (custodian,p_owner) ORDER BY id FOR UPDATE;
  SELECT to_jsonb(r) INTO receipt FROM public.model_creations r WHERE r.owner_id=p_owner AND r.creation_key=p_key;
  IF FOUND THEN
    IF receipt->>'name' IS DISTINCT FROM p_name OR receipt->>'starter' IS DISTINCT FROM p_starter
      OR receipt->>'company_custodian' IS DISTINCT FROM custodian OR receipt->>'organization_id' IS DISTINCT FROM p_team
      THEN RETURN to_jsonb('conflict'::text); END IF;
    RETURN receipt;
  END IF;
  IF public.web_account_model_slots(custodian)>=p_limit THEN RETURN to_jsonb('quota'::text); END IF;
  -- Reuse the existing key, ID collision and starter validation. This is
  -- charged to the custodian above, never a second time to the creator.
  receipt := public.web_reserve_shared_model(p_owner,p_key,p_model,p_name,p_starter,p_hash,2147483647,p_team,'edit');
  IF jsonb_typeof(receipt)<>'object' THEN RETURN receipt; END IF;
  UPDATE public.model_creations r SET company_custodian=custodian,company_since=since
    WHERE r.owner_id=p_owner AND r.creation_key=p_key RETURNING to_jsonb(r) INTO receipt;
  RETURN receipt;
END;
$$;

CREATE OR REPLACE FUNCTION public.web_finish_model_creation(p_owner text,p_key text,p_state text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  request public.model_creations;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('ready','abandoned') THEN RAISE EXCEPTION 'Invalid creation state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.users WHERE id=p_owner FOR UPDATE;
  SELECT * INTO STRICT request FROM public.model_creations WHERE owner_id=p_owner AND creation_key=p_key FOR UPDATE;
  IF request.state='reserved' THEN
    IF p_state='ready' AND request.company_custodian IS NOT NULL THEN
      PERFORM 1 FROM public.teams WHERE id=request.organization_id FOR UPDATE;
      IF public.web_company_custodian(p_owner,request.organization_id) IS DISTINCT FROM request.company_custodian
        OR NOT EXISTS (SELECT FROM public.organization_roster WHERE user_id=p_owner AND team_id=request.organization_id
          AND created_at=request.company_since) THEN p_state:='abandoned'; END IF;
    END IF;
    IF p_state='ready' THEN
      INSERT INTO public.models(id,owner_id,name) VALUES(request.model_id,COALESCE(request.company_custodian,p_owner),request.name);
    END IF;
    -- web_share_new_model creates the live team grant in this transaction.
    UPDATE public.model_creations SET state=p_state WHERE owner_id=p_owner AND creation_key=p_key RETURNING * INTO request;
    IF p_state='ready' AND request.company_custodian IS NOT NULL THEN
      INSERT INTO public.company_models(model_id,team_id,created_by) VALUES(request.model_id,request.organization_id,p_owner);
    END IF;
  END IF;
  RETURN to_jsonb(request);
END;
$$;

-- Previews and the locked mutation share all eligibility conditions.
CREATE FUNCTION public.web_can_adopt_company_model(p_actor text,p_model text,p_team text,p_limit integer)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  custodian text := public.web_company_custodian(p_actor,p_team);
BEGIN
  IF custodian IS NULL OR p_limit IS NULL OR p_limit<0 THEN RETURN false; END IF;
  IF custodian<>p_actor AND public.web_account_model_slots(custodian)>=p_limit THEN RETURN false; END IF;
  RETURN EXISTS (SELECT FROM public.models m
    JOIN public.team_shares s ON s.model_id=m.id AND s.team_id=p_team AND s.role='edit'
    WHERE m.id=p_model AND m.owner_id=p_actor AND NOT m.is_template
      AND NOT EXISTS (SELECT FROM public.company_models WHERE model_id=m.id)
      AND NOT EXISTS (SELECT FROM public.model_transfers WHERE model_id=m.id AND state='open')
      AND NOT EXISTS (SELECT FROM public.model_shares WHERE model_id=m.id AND user_id=custodian)
      AND NOT EXISTS (SELECT FROM public.model_invitations WHERE model_id=m.id AND state='open')
      AND NOT EXISTS (SELECT FROM public.organization_delegations WHERE model_id=m.id)
      AND NOT EXISTS (SELECT FROM public.model_fork_origins WHERE copy_id=m.id OR model_id=m.id)
      AND NOT EXISTS (SELECT FROM public.model_fork_permissions WHERE model_id=m.id AND active)
      AND NOT EXISTS (SELECT FROM public.model_fork_requests WHERE model_id=m.id AND state='pending')
  );
END;
$$;

CREATE FUNCTION public.web_adopt_company_model(p_actor text,p_model text,p_team text,p_limit integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  custodian text;
  creator text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  custodian := public.web_company_custodian(p_actor,p_team);
  IF custodian IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.users WHERE id IN (p_actor,custodian) ORDER BY id FOR UPDATE;
  SELECT COALESCE(r.owner_id,m.owner_id) INTO creator FROM public.models m
    JOIN public.team_shares s ON s.model_id=m.id AND s.team_id=p_team
    LEFT JOIN public.model_creations r ON r.model_id=m.id
    WHERE m.id=p_model FOR UPDATE OF m,s;
  IF NOT FOUND OR NOT public.web_can_adopt_company_model(p_actor,p_model,p_team,p_limit) THEN RETURN false; END IF;
  UPDATE public.models SET owner_id=custodian WHERE id=p_model;
  INSERT INTO public.company_models(model_id,team_id,created_by) VALUES(p_model,p_team,creator);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.web_guard_company_model(), public.web_change_organization(text,jsonb),
  public.web_offer_model_transfer(text,text,text,text,text), public.web_company_custodian(text,text),
  public.web_company_fork_inbox(text), public.web_can_manage_company_model(text,text), public.web_company_models(text,text), public.web_company_partners(text,text),
  public.web_change_company_partner(text,text,text,text,text), public.web_can_adopt_company_model(text,text,text,integer),
  public.web_reserve_company_model(text,text,text,text,text,text,integer,text), public.web_adopt_company_model(text,text,text,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_change_organization(text,jsonb),
  public.web_offer_model_transfer(text,text,text,text,text), public.web_company_custodian(text,text),
  public.web_company_fork_inbox(text), public.web_can_manage_company_model(text,text), public.web_company_models(text,text), public.web_company_partners(text,text),
  public.web_change_company_partner(text,text,text,text,text), public.web_can_adopt_company_model(text,text,text,integer),
  public.web_reserve_company_model(text,text,text,text,text,text,integer,text), public.web_adopt_company_model(text,text,text,integer)
  TO service_role;
