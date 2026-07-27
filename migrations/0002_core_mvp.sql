ALTER TABLE spaces
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS purchase_price_cents integer,
  ADD COLUMN IF NOT EXISTS estimated_value_cents integer,
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'CNY',
  ADD COLUMN IF NOT EXISTS acquired_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz,
  ADD COLUMN IF NOT EXISTS use_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS size_label text,
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS min_stock integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'resources_purchase_price_nonnegative') THEN
    ALTER TABLE resources ADD CONSTRAINT resources_purchase_price_nonnegative CHECK (purchase_price_cents IS NULL OR purchase_price_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'resources_estimated_value_nonnegative') THEN
    ALTER TABLE resources ADD CONSTRAINT resources_estimated_value_nonnegative CHECK (estimated_value_cents IS NULL OR estimated_value_cents >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'resources_use_count_nonnegative') THEN
    ALTER TABLE resources ADD CONSTRAINT resources_use_count_nonnegative CHECK (use_count >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'resources_min_stock_nonnegative') THEN
    ALTER TABLE resources ADD CONSTRAINT resources_min_stock_nonnegative CHECK (min_stock >= 0);
  END IF;
END $$;

ALTER TABLE confirmation_tasks
  ADD COLUMN IF NOT EXISTS resolution jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  resource_id uuid REFERENCES resources(id) ON DELETE SET NULL,
  observation_id uuid REFERENCES observations(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'image',
  storage_key text NOT NULL,
  original_filename text,
  mime_type text NOT NULL,
  byte_size integer,
  width integer,
  height integer,
  sha256 text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_assets_household_idx ON media_assets(household_id);
CREATE INDEX IF NOT EXISTS media_assets_resource_idx ON media_assets(resource_id);

CREATE TABLE IF NOT EXISTS household_settings (
  household_id uuid PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  ai_provider text NOT NULL DEFAULT 'minimax',
  ai_model text NOT NULL DEFAULT 'MiniMax-M3',
  confirmation_mode text NOT NULL DEFAULT 'risk_based',
  expiry_warning_days integer NOT NULL DEFAULT 7 CHECK (expiry_warning_days BETWEEN 1 AND 365),
  low_stock_enabled boolean NOT NULL DEFAULT true,
  home_assistant_enabled boolean NOT NULL DEFAULT false,
  home_assistant_url text,
  nas_backup_enabled boolean NOT NULL DEFAULT false,
  nas_backup_path text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO household_settings (household_id)
SELECT id FROM households
ON CONFLICT (household_id) DO NOTHING;
