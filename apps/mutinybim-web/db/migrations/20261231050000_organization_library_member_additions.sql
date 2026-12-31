CREATE OR REPLACE FUNCTION public.web_organization_library(p_actor text, p_team text, p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  can_revise boolean;
  operation text := p_request->>'action';
  unavailable jsonb := '{"status":"unavailable"}';
  payload text;
BEGIN
  IF operation = 'publish' THEN
    -- Serialize competing publications, then read membership and current revisions.
    PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  END IF;
  SELECT administer INTO can_revise FROM public.organization_authority WHERE team_id=p_team AND user_id=p_actor;
  IF NOT FOUND THEN RETURN unavailable; END IF;
  IF operation = 'catalog' THEN
    RETURN jsonb_build_object('status','catalog','canAdd',true,'canPublish',can_revise,'entries',COALESCE((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id, r.revision DESC) FROM (
        SELECT id,kind,name,revision,label,published FROM public.organization_library WHERE team_id=p_team
      ) r
    ), '[]'::jsonb));
  ELSIF operation = 'read' THEN
    SELECT body INTO payload FROM public.organization_library
      WHERE team_id=p_team AND id=p_request->>'id' AND revision=(p_request->>'revision')::integer;
    IF NOT FOUND THEN RETURN unavailable; END IF;
    RETURN jsonb_build_object('status','read','body',payload);
  ELSIF operation = 'publish' THEN
    -- Members can only add new IDs. The stored head must also match the zero base below.
    IF can_revise IS NOT TRUE AND EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_request->'rows') AS r(base integer)
      WHERE r.base IS DISTINCT FROM 0
    ) THEN RETURN unavailable; END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_request->'rows') AS r(id text)
      GROUP BY r.id HAVING count(*) > 1
    ) THEN RETURN '{"status":"conflict"}'::jsonb; END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_request->'rows') AS r(id text,kind text,base integer,revision integer)
      LEFT JOIN LATERAL (SELECT l.revision,l.kind FROM public.organization_library l
        WHERE l.team_id=p_team AND l.id=r.id ORDER BY l.revision DESC LIMIT 1) old_row ON true
      WHERE r.base IS DISTINCT FROM COALESCE(old_row.revision,0)
        OR r.revision <= r.base OR old_row.kind <> r.kind
    ) THEN RETURN '{"status":"conflict"}'::jsonb; END IF;
    INSERT INTO public.organization_library(team_id,id,revision,kind,name,label,body,author)
      SELECT p_team,r.id,r.revision,r.kind,r.name,r.label,r.body,p_actor
      FROM jsonb_to_recordset(p_request->'rows') AS r(id text,revision integer,kind text,name text,label text,body text);
    RETURN '{"status":"saved"}'::jsonb;
  END IF;
  RETURN unavailable;
END;
$$;
REVOKE ALL ON FUNCTION public.web_organization_library(text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_organization_library(text,text,jsonb) TO service_role;
