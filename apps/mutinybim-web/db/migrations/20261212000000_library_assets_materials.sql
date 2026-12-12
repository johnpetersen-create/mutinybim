-- Hosted 3D visual asset and PBR material library: content-addressed binary
-- blobs (glTF/GLB meshes and PBR textures) plus personal, firm, and community
-- catalog metadata. All tables stay locked down to server-only access
-- (RLS enabled, anon/authenticated privileges revoked, service_role granted).

CREATE TABLE IF NOT EXISTS public.library_blobs (
  sha256 TEXT PRIMARY KEY,
  storage_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  uploaded_by TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS library_blobs_uploaded_by_idx
  ON public.library_blobs (uploaded_by) WHERE uploaded_by IS NOT NULL;
ALTER TABLE public.library_blobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.library_blobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.library_blobs TO service_role;

CREATE TABLE IF NOT EXISTS public.library_visual_assets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'firm', 'community')),
  owner_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  team_id TEXT,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  category TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  license TEXT NOT NULL DEFAULT 'Apache-2.0',
  author TEXT,
  blob_sha256 TEXT REFERENCES public.library_blobs(sha256) ON DELETE SET NULL,
  uri TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  download_count BIGINT NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS library_visual_assets_scope_created_idx
  ON public.library_visual_assets (scope, created_at DESC);
CREATE INDEX IF NOT EXISTS library_visual_assets_owner_idx
  ON public.library_visual_assets (owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_visual_assets_team_idx
  ON public.library_visual_assets (team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_visual_assets_domain_category_idx
  ON public.library_visual_assets (domain, category);
CREATE INDEX IF NOT EXISTS library_visual_assets_blob_sha256_idx
  ON public.library_visual_assets (blob_sha256) WHERE blob_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_visual_assets_tags_gin_idx
  ON public.library_visual_assets USING GIN (tags);
ALTER TABLE public.library_visual_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.library_visual_assets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.library_visual_assets TO service_role;

CREATE TABLE IF NOT EXISTS public.library_materials (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'firm', 'community')),
  owner_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  team_id TEXT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  base_color TEXT NOT NULL,
  pattern TEXT NOT NULL,
  roughness DOUBLE PRECISION NOT NULL CHECK (roughness >= 0 AND roughness <= 1),
  metalness DOUBLE PRECISION NOT NULL CHECK (metalness >= 0 AND metalness <= 1),
  tags TEXT[] NOT NULL DEFAULT '{}',
  license TEXT NOT NULL DEFAULT 'Apache-2.0',
  author TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  download_count BIGINT NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS library_materials_scope_created_idx
  ON public.library_materials (scope, created_at DESC);
CREATE INDEX IF NOT EXISTS library_materials_owner_idx
  ON public.library_materials (owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_materials_team_idx
  ON public.library_materials (team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_materials_category_idx
  ON public.library_materials (category);
CREATE INDEX IF NOT EXISTS library_materials_tags_gin_idx
  ON public.library_materials USING GIN (tags);
ALTER TABLE public.library_materials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.library_materials FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.library_materials TO service_role;

-- Atomically increments a catalog entry's download counter and returns the new
-- count, or NULL when p_kind is unrecognized or p_id does not exist.
CREATE OR REPLACE FUNCTION public.web_increment_library_download(
  p_kind TEXT,
  p_id TEXT
) RETURNS BIGINT
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_count BIGINT;
BEGIN
  IF p_kind IN ('visual_asset', 'asset') THEN
    UPDATE public.library_visual_assets
    SET download_count = download_count + 1,
        updated_at = now()
    WHERE id = p_id
    RETURNING download_count INTO v_count;
    RETURN v_count;
  ELSIF p_kind = 'material' THEN
    UPDATE public.library_materials
    SET download_count = download_count + 1,
        updated_at = now()
    WHERE id = p_id
    RETURNING download_count INTO v_count;
    RETURN v_count;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.web_increment_library_download(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web_increment_library_download(TEXT, TEXT) TO service_role;
