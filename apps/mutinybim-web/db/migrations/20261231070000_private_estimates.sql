-- A private price book belongs to a person on one model branch, independently of model revisions.
CREATE TABLE IF NOT EXISTS public.private_estimates (
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model_id text NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  branch_id text NOT NULL CHECK (length(branch_id) BETWEEN 1 AND 64 AND branch_id ~ '^[A-Za-z0-9_-]+$'),
  revision uuid NOT NULL,
  book jsonb CHECK (book IS NULL OR jsonb_typeof(book) = 'object'),
  PRIMARY KEY (user_id, model_id, branch_id)
);
CREATE INDEX IF NOT EXISTS private_estimates_model ON public.private_estimates (model_id);
ALTER TABLE public.private_estimates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.private_estimates FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.private_estimates TO service_role;

-- A polling tab with the current revision needs no price data over PostgREST.
CREATE OR REPLACE FUNCTION public.web_read_private_estimate(p_person text, p_model text, p_branch text, p_known text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT COALESCE((
    SELECT jsonb_build_object('revision', revision, 'book', CASE WHEN revision::text IS DISTINCT FROM p_known THEN book END)
    FROM public.private_estimates WHERE user_id = p_person AND model_id = p_model AND branch_id = p_branch
  ), '{"revision":"0","book":null}'::jsonb)
$$;

-- Only a first save may insert. Clearing keeps a tombstone with a fresh revision.
CREATE OR REPLACE FUNCTION public.web_replace_private_estimate(p_person text, p_model text, p_branch text, p_expected text, p_book jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  saved uuid;
BEGIN
  IF p_expected = '0' THEN
    INSERT INTO public.private_estimates (user_id, model_id, branch_id, revision, book)
      VALUES (p_person, p_model, p_branch, gen_random_uuid(), p_book)
      ON CONFLICT (user_id, model_id, branch_id) DO NOTHING RETURNING revision INTO saved;
  ELSE
    UPDATE public.private_estimates SET revision = gen_random_uuid(), book = p_book
      WHERE user_id = p_person AND model_id = p_model AND branch_id = p_branch AND revision::text = p_expected
      RETURNING revision INTO saved;
  END IF;
  IF saved IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('revision', saved);
END
$$;

REVOKE ALL ON FUNCTION public.web_read_private_estimate(text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web_replace_private_estimate(text,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_read_private_estimate(text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.web_replace_private_estimate(text,text,text,text,jsonb) TO service_role;
