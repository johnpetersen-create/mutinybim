-- Expand-only migration for model-level cross-branch agent coordination (#2793).
-- Stores assignments, dependencies, deterministic change notices, question
-- resolution proposals, and per-principal catch-up cursors outside individual
-- branch revisions.

create table if not exists bim.model_coordination (
  base_model_id text primary key references bim.models(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz not null default now()
);
