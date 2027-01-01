-- An offer identifies a company the source owner may choose to share with.
-- The offer grants nothing and its removal never revokes a real team share.
CREATE TABLE public.company_partner_offers (
  grant_id text NOT NULL REFERENCES public.model_shares(grant_id) ON DELETE CASCADE,
  team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  offered_by text NOT NULL,
  PRIMARY KEY(grant_id,team_id)
);
CREATE INDEX company_partner_delegate ON public.company_partner_offers(team_id,offered_by);
ALTER TABLE public.company_partner_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_partner_offers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,INSERT,DELETE ON public.company_partner_offers TO service_role;

CREATE VIEW public.company_offer_targets WITH (security_invoker=true) AS
  SELECT s.model_id, s.grant_id, s.user_id AS offered_by, a.team_id
  FROM public.model_shares s JOIN public.company_models c ON c.model_id=s.model_id
  JOIN public.models m ON m.id=s.model_id AND NOT m.is_template
  JOIN public.users u ON u.id=s.user_id AND u.email_confirmed_at IS NOT NULL
  JOIN public.organization_authority a ON a.user_id=s.user_id AND a.team_id<>c.team_id
  WHERE a.administer AND NOT EXISTS (SELECT FROM public.model_transfers WHERE model_id=s.model_id AND state='open');
CREATE VIEW public.live_company_offers WITH (security_invoker=true) AS
  SELECT x.* FROM public.company_offer_targets x JOIN public.company_partner_offers USING(grant_id,team_id,offered_by);
REVOKE ALL ON public.company_offer_targets,public.live_company_offers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_offer_targets,public.live_company_offers TO service_role;

-- A later promotion cannot reactivate a previous administrator's offers.
CREATE FUNCTION public.web_retire_partner_offers() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME='teams' THEN
    DELETE FROM public.company_partner_offers WHERE team_id=OLD.id AND offered_by=OLD.owner_id;
  ELSE
    DELETE FROM public.company_partner_offers WHERE team_id=OLD.team_id AND offered_by=OLD.user_id;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER retire_admin_offers AFTER DELETE OR UPDATE ON public.organization_permissions
  FOR EACH ROW WHEN (OLD.permission='admin') EXECUTE FUNCTION public.web_retire_partner_offers();
CREATE TRIGGER retire_co_owner_offers AFTER DELETE ON public.organization_co_owners
  FOR EACH ROW EXECUTE FUNCTION public.web_retire_partner_offers();
CREATE TRIGGER retire_owner_offers AFTER UPDATE OF owner_id ON public.teams
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION public.web_retire_partner_offers();

CREATE FUNCTION public.web_company_partner_offers(p_actor text,p_model text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('team',t.id,'name',t.name,'grantId',x.grant_id,'offeredBy',x.offered_by)
    ORDER BY t.name,t.id,x.grant_id), '[]')
  FROM public.live_company_offers x JOIN public.teams t ON t.id=x.team_id
  WHERE x.model_id=p_model AND (x.offered_by=p_actor OR public.web_can_manage_company_model(p_actor,p_model))
$$;

CREATE FUNCTION public.web_offer_company_partner(p_actor text,p_model text,p_team text,p_grant text,p_active boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('mutinybim-web:model-access', 0));
  PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  PERFORM 1 FROM public.models WHERE id=p_model FOR UPDATE;
  IF p_active IS NULL OR NOT EXISTS (SELECT FROM public.company_offer_targets
    WHERE model_id=p_model AND team_id=p_team AND grant_id=p_grant AND offered_by=p_actor) THEN RETURN false; END IF;
  IF p_active THEN
    INSERT INTO public.company_partner_offers(grant_id,team_id,offered_by) VALUES (p_grant,p_team,p_actor)
      ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.company_partner_offers WHERE grant_id=p_grant AND team_id=p_team AND offered_by=p_actor;
  END IF;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.web_retire_partner_offers(), public.web_company_partner_offers(text,text),
  public.web_offer_company_partner(text,text,text,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_company_partner_offers(text,text),
  public.web_offer_company_partner(text,text,text,text,boolean) TO service_role;

-- Keep the same partner grant compare-and-set and recheck live nominations
-- inside its transaction, including when a viewer is upgraded to edit.
CREATE OR REPLACE FUNCTION public.web_change_company_partner(p_actor text,p_model text,p_team text,p_previous text,p_grant text)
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
    AND NOT EXISTS (SELECT FROM public.live_company_offers WHERE model_id=p_model AND team_id=p_team)
    THEN RETURN false; END IF;
  INSERT INTO public.team_shares(model_id,team_id,role,shared_by) VALUES (p_model,p_team,p_grant,p_actor)
    ON CONFLICT(model_id,team_id) DO UPDATE SET role=excluded.role,shared_by=excluded.shared_by,created_at=now();
  RETURN true;
END;
$$;
