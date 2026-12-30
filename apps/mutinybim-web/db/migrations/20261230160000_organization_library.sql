-- The app supplies the authenticated actor. No direct client access to rows or RPC.
CREATE TABLE public.organization_library (
  team_id text NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  id text NOT NULL, revision integer NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind IN ('title_block','part_type')),
  name text NOT NULL, label text NOT NULL, body text NOT NULL,
  published timestamptz NOT NULL DEFAULT now(), author text NOT NULL,
  PRIMARY KEY (team_id,id,revision)
);
ALTER TABLE public.organization_library ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_library FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.organization_library TO service_role;

CREATE FUNCTION public.web_organization_library(p_actor text, p_team text, p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  allowed boolean;
  operation text := p_request->>'action';
  unavailable jsonb := '{"status":"unavailable"}';
  payload text;
BEGIN
  IF operation = 'publish' THEN
    -- Serialize competing publications, then read membership and current revisions.
    PERFORM 1 FROM public.teams WHERE id=p_team FOR UPDATE;
  END IF;
  SELECT administer INTO allowed FROM public.organization_authority WHERE team_id=p_team AND user_id=p_actor;
  IF NOT FOUND THEN RETURN unavailable; END IF;
  IF operation = 'catalog' THEN
    RETURN jsonb_build_object('status','catalog','canPublish',allowed,'entries',COALESCE((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id, r.revision DESC) FROM (
        SELECT id,kind,name,revision,label,published FROM public.organization_library WHERE team_id=p_team
      ) r
    ), '[]'::jsonb));
  ELSIF operation = 'read' THEN
    SELECT body INTO payload FROM public.organization_library
      WHERE team_id=p_team AND id=p_request->>'id' AND revision=(p_request->>'revision')::integer;
    IF NOT FOUND THEN RETURN unavailable; END IF;
    RETURN jsonb_build_object('status','read','body',payload);
  ELSIF operation = 'publish' AND allowed THEN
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
