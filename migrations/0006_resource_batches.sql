ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS batch_tracked boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS resource_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  label text,
  quantity integer NOT NULL CHECK (quantity >= 0),
  unit text NOT NULL,
  expires_at timestamptz,
  acquired_at timestamptz,
  opened_at timestamptz,
  source text NOT NULL DEFAULT 'manual',
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_batches_opened_after_acquired
    CHECK (opened_at IS NULL OR acquired_at IS NULL OR opened_at >= acquired_at)
);

CREATE INDEX IF NOT EXISTS resource_batches_household_idx
  ON resource_batches(household_id);
CREATE INDEX IF NOT EXISTS resource_batches_resource_idx
  ON resource_batches(resource_id);
CREATE INDEX IF NOT EXISTS resource_batches_expiry_idx
  ON resource_batches(expires_at)
  WHERE archived_at IS NULL AND quantity > 0;

COMMENT ON COLUMN resources.batch_tracked IS
  'When true, resources.quantity is the sum of active resource_batches.quantity and resources.expires_at is their earliest non-null expiry.';
