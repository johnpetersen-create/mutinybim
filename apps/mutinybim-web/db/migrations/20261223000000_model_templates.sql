-- A model its owner starts new models from. It keeps its owner, shares and quota slot.
ALTER TABLE public.models ADD COLUMN is_template boolean NOT NULL DEFAULT false;

-- A creation receipt also records which model a template form copies and how much of it.
ALTER TABLE public.model_creations DROP CONSTRAINT model_creations_starter_check;
ALTER TABLE public.model_creations ADD CONSTRAINT model_creations_starter_check
  CHECK (starter IN ('blank', 'sample') OR starter ~ '^(template|setup|everything):.');
