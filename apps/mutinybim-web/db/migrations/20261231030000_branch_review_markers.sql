-- Personal revision markers on branches and named copies are not model records and cannot be shared or exported.
CREATE TABLE IF NOT EXISTS public.branch_review_markers (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL CHECK (length(branch_id) BETWEEN 1 AND 64 AND branch_id ~ '^[A-Za-z0-9_-]+$'),
  version_id TEXT NOT NULL CHECK (length(version_id) BETWEEN 1 AND 160),
  revision BIGINT NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (user_id, model_id, branch_id)
);
CREATE INDEX IF NOT EXISTS branch_review_markers_model ON public.branch_review_markers (model_id, branch_id);
ALTER TABLE public.branch_review_markers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.branch_review_markers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.branch_review_markers TO service_role;
