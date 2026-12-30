-- Add a role-only opt-in. Leave all defaults, saved policies and individual
-- grants unchanged. The host checks the live listing and model share.
CREATE OR REPLACE FUNCTION public.valid_organization_policy(settings jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  preset text;
  choices jsonb;
  roles text[] := ARRAY['admin','manager','member'];
BEGIN
  IF jsonb_typeof(settings) <> 'object' THEN RETURN false; END IF;
  IF settings - roles <> '{}'::jsonb THEN RETURN false; END IF;
  FOREACH preset IN ARRAY roles LOOP
    choices := settings->preset;
    IF jsonb_typeof(choices) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
    IF jsonb_array_length(choices) > 5 OR
       jsonb_array_length(choices) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(choices)
         WHERE value IN ('invite','remove','share','publish','covers')) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.valid_organization_policy(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.valid_organization_policy(jsonb) TO service_role;
