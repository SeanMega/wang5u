CREATE UNIQUE INDEX IF NOT EXISTS media_assets_storage_key_unique ON media_assets(storage_key);
CREATE INDEX IF NOT EXISTS media_assets_observation_idx ON media_assets(observation_id);
CREATE INDEX IF NOT EXISTS media_assets_sha256_idx ON media_assets(sha256);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_assets_byte_size_nonnegative') THEN
    ALTER TABLE media_assets
      ADD CONSTRAINT media_assets_byte_size_nonnegative CHECK (byte_size IS NULL OR byte_size >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_assets_image_mime_supported') THEN
    ALTER TABLE media_assets
      ADD CONSTRAINT media_assets_image_mime_supported
      CHECK (kind <> 'image' OR mime_type IN ('image/jpeg', 'image/png', 'image/webp'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS home_assistant_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  request_kind text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'processing',
  response_status integer,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT ha_webhook_idempotency_key_length CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  CONSTRAINT ha_webhook_request_hash_format CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ha_webhook_status_valid CHECK (status IN ('processing', 'completed', 'failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ha_webhook_household_idempotency_unique
  ON home_assistant_webhook_events(household_id, idempotency_key);
CREATE INDEX IF NOT EXISTS ha_webhook_created_idx ON home_assistant_webhook_events(created_at);
