ALTER TABLE observations
  ADD COLUMN IF NOT EXISTS observed_at timestamptz;

-- Existing observations happened when they were created. Backfill before making
-- the column required so upgrades keep the original chronology.
UPDATE observations
SET observed_at = created_at
WHERE observed_at IS NULL;

ALTER TABLE observations
  ALTER COLUMN observed_at SET DEFAULT now(),
  ALTER COLUMN observed_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS observations_household_observed_idx
  ON observations(household_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS integration_ingestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  provider text NOT NULL,
  external_id_hash text NOT NULL,
  source_label text NOT NULL,
  status text NOT NULL DEFAULT 'processing',
  observation_id uuid REFERENCES observations(id) ON DELETE SET NULL,
  error_message text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT integration_ingestions_provider_valid
    CHECK (provider ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  CONSTRAINT integration_ingestions_external_hash_valid
    CHECK (external_id_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT integration_ingestions_source_label_length
    CHECK (char_length(source_label) BETWEEN 1 AND 160),
  CONSTRAINT integration_ingestions_status_valid
    CHECK (status IN ('processing', 'imported', 'failed')),
  CONSTRAINT integration_ingestions_completion_valid CHECK (
    (status = 'processing' AND completed_at IS NULL)
    OR (status = 'imported' AND completed_at IS NOT NULL)
    OR (status = 'failed' AND completed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS integration_ingestions_provider_message_unique
  ON integration_ingestions(household_id, provider, external_id_hash);
CREATE INDEX IF NOT EXISTS integration_ingestions_household_status_idx
  ON integration_ingestions(household_id, status, occurred_at DESC);
CREATE INDEX IF NOT EXISTS integration_ingestions_observation_idx
  ON integration_ingestions(observation_id)
  WHERE observation_id IS NOT NULL;
