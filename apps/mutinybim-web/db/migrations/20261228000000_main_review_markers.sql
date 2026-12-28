-- Personal revision markers are not model records and cannot be shared or exported.
CREATE TABLE IF NOT EXISTS public.main_review_markers (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL CHECK (length(version_id) BETWEEN 1 AND 160),
  revision BIGINT NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (user_id, model_id)
);
CREATE INDEX IF NOT EXISTS main_review_markers_model ON public.main_review_markers (model_id);
ALTER TABLE public.main_review_markers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.main_review_markers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.main_review_markers TO service_role;
