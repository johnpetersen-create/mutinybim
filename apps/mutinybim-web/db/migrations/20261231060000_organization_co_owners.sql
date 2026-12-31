-- Additional hosted owners are tied to a specific membership. Only a database
-- operator can grant or revoke this role. Keep the primary owner, member role,
-- individual permissions and model ownership intact.
CREATE TABLE public.organization_co_owners (
  team_id text NOT NULL,
  user_id text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (team_id, user_id) REFERENCES public.team_members(team_id, user_id) ON DELETE CASCADE
);
ALTER TABLE public.organization_co_owners ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_co_owners FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.organization_co_owners TO service_role;

-- Project each existing member exactly once. The same role feeds the directory,
-- the protected role editor and server-side organization authorization.
CREATE OR REPLACE VIEW public.organization_roster WITH (security_invoker = true) AS
  SELECT id AS team_id, owner_id AS user_id, 'owner' AS role, created_at FROM public.teams
  UNION ALL
  SELECT m.team_id, m.user_id, CASE WHEN c.user_id IS NULL THEN m.role ELSE 'owner' END, m.created_at
  FROM public.team_members m LEFT JOIN public.organization_co_owners c USING (team_id, user_id);
