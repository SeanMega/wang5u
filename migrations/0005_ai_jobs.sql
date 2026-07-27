CREATE TABLE IF NOT EXISTS ai_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  observation_id uuid REFERENCES observations(id) ON DELETE CASCADE,
  media_asset_id uuid REFERENCES media_assets(id) ON DELETE CASCADE,
  job_kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  manual_retry_count integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  error_code text,
  error_message text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT ai_jobs_kind_valid CHECK (job_kind IN ('text_observation', 'image_inventory')),
  CONSTRAINT ai_jobs_status_valid CHECK (status IN ('pending', 'processing', 'retry_wait', 'blocked', 'failed', 'succeeded')),
  CONSTRAINT ai_jobs_attempt_count_valid CHECK (attempt_count >= 0),
  CONSTRAINT ai_jobs_max_attempts_valid CHECK (max_attempts BETWEEN 1 AND 10),
  CONSTRAINT ai_jobs_manual_retry_count_valid CHECK (manual_retry_count BETWEEN 0 AND 20),
  CONSTRAINT ai_jobs_target_valid CHECK (
    (job_kind = 'text_observation' AND observation_id IS NOT NULL AND media_asset_id IS NULL)
    OR
    (job_kind = 'image_inventory' AND observation_id IS NOT NULL AND media_asset_id IS NOT NULL)
  ),
  CONSTRAINT ai_jobs_lease_valid CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ai_jobs_observation_unique ON ai_jobs(observation_id);
CREATE UNIQUE INDEX IF NOT EXISTS ai_jobs_media_asset_unique ON ai_jobs(media_asset_id) WHERE media_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_jobs_claim_idx ON ai_jobs(status, available_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS ai_jobs_household_created_idx ON ai_jobs(household_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media_asset_resource_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  media_asset_id uuid NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS media_asset_resource_links_unique
  ON media_asset_resource_links(media_asset_id, resource_id);
CREATE INDEX IF NOT EXISTS media_asset_resource_links_resource_idx
  ON media_asset_resource_links(resource_id);

INSERT INTO media_asset_resource_links (household_id, media_asset_id, resource_id)
SELECT household_id, id, resource_id
FROM media_assets
WHERE resource_id IS NOT NULL
ON CONFLICT (media_asset_id, resource_id) DO NOTHING;

ALTER TABLE observations
  ADD COLUMN IF NOT EXISTS ai_job_id uuid REFERENCES ai_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS candidate_index integer;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'observations_candidate_index_nonnegative') THEN
    ALTER TABLE observations
      ADD CONSTRAINT observations_candidate_index_nonnegative
      CHECK (candidate_index IS NULL OR candidate_index >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'observations_candidate_job_pair') THEN
    ALTER TABLE observations
      ADD CONSTRAINT observations_candidate_job_pair
      CHECK ((ai_job_id IS NULL AND candidate_index IS NULL) OR (ai_job_id IS NOT NULL AND candidate_index IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS observations_ai_job_idx ON observations(ai_job_id);
CREATE UNIQUE INDEX IF NOT EXISTS observations_ai_job_candidate_unique
  ON observations(ai_job_id, candidate_index)
  WHERE ai_job_id IS NOT NULL;

-- Recover work created by older synchronous releases. No official resource fact
-- is changed here; these rows only become retryable analysis jobs.
INSERT INTO observations (household_id, source, raw_text, extracted_data, status)
SELECT
  asset.household_id,
  'image',
  '图片盘点',
  jsonb_build_object('mediaAssetId', asset.id),
  'pending'
FROM media_assets asset
WHERE asset.observation_id IS NULL
  AND COALESCE(asset.metadata->>'analysisStatus', '') IN ('processing', 'failed')
  AND NOT EXISTS (
    SELECT 1 FROM observations observation
    WHERE observation.extracted_data->>'mediaAssetId' = asset.id::text
  );

UPDATE media_assets asset
SET observation_id = observation.id
FROM observations observation
WHERE asset.observation_id IS NULL
  AND observation.extracted_data->>'mediaAssetId' = asset.id::text;

INSERT INTO ai_jobs (
  household_id, observation_id, media_asset_id, job_kind, payload, status,
  attempt_count, error_code, error_message
)
SELECT
  observation.household_id,
  observation.id,
  asset.id,
  'image_inventory',
  jsonb_build_object('context', NULLIF(observation.raw_text, '')),
  CASE WHEN observation.status = 'failed' THEN 'failed' ELSE 'pending' END,
  CASE WHEN observation.status = 'failed' THEN 5 ELSE 0 END,
  CASE WHEN observation.status = 'failed' THEN 'legacy_failure' ELSE NULL END,
  observation.error_message
FROM media_assets asset
JOIN observations observation ON observation.id = asset.observation_id
WHERE observation.source = 'image'
  AND COALESCE(asset.metadata->>'analysisStatus', '') IN ('processing', 'failed')
ON CONFLICT (observation_id) DO NOTHING;

INSERT INTO ai_jobs (
  household_id, observation_id, job_kind, payload, status,
  attempt_count, error_code, error_message
)
SELECT
  observation.household_id,
  observation.id,
  'text_observation',
  jsonb_build_object('source', observation.source),
  CASE WHEN observation.status = 'failed' THEN 'failed' ELSE 'pending' END,
  CASE WHEN observation.status = 'failed' THEN 5 ELSE 0 END,
  CASE WHEN observation.status = 'failed' THEN 'legacy_failure' ELSE NULL END,
  observation.error_message
FROM observations observation
WHERE observation.source <> 'image'
  AND observation.raw_text IS NOT NULL
  AND observation.status IN ('pending', 'processing', 'failed')
ON CONFLICT (observation_id) DO NOTHING;

UPDATE observations
SET status = 'pending', processed_at = NULL
WHERE status = 'processing'
  AND EXISTS (SELECT 1 FROM ai_jobs job WHERE job.observation_id = observations.id);
