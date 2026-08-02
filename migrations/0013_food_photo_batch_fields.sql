ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS brand text;

ALTER TABLE resource_batches
  ADD COLUMN IF NOT EXISTS produced_at timestamptz,
  ADD COLUMN IF NOT EXISTS shelf_life_value integer,
  ADD COLUMN IF NOT EXISTS shelf_life_unit text,
  ADD COLUMN IF NOT EXISTS opened_shelf_life_days integer,
  ADD COLUMN IF NOT EXISTS storage_condition text,
  ADD COLUMN IF NOT EXISTS raw_date_text text,
  ADD COLUMN IF NOT EXISTS date_source text;

DO $$
BEGIN
  ALTER TABLE resource_batches
    ADD CONSTRAINT resource_batches_shelf_life_value_positive
    CHECK (shelf_life_value IS NULL OR shelf_life_value > 0);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE resource_batches
    ADD CONSTRAINT resource_batches_shelf_life_unit_supported
    CHECK (shelf_life_unit IS NULL OR shelf_life_unit IN ('day', 'month', 'year'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE resource_batches
    ADD CONSTRAINT resource_batches_opened_shelf_life_days_positive
    CHECK (opened_shelf_life_days IS NULL OR opened_shelf_life_days > 0);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

COMMENT ON COLUMN resource_batches.produced_at IS
  'Production date printed on the product, stored as the start of that calendar day in the household timezone.';
COMMENT ON COLUMN resource_batches.shelf_life_value IS
  'Positive shelf-life duration paired with shelf_life_unit.';
COMMENT ON COLUMN resource_batches.shelf_life_unit IS
  'Shelf-life calendar unit: day, month, or year.';
COMMENT ON COLUMN resource_batches.opened_shelf_life_days IS
  'Positive number of calendar days the product remains usable after opening.';
COMMENT ON COLUMN resource_batches.raw_date_text IS
  'Unmodified date-related package text retained as recognition evidence.';
COMMENT ON COLUMN resource_batches.date_source IS
  'How the package date was interpreted: explicit_expiry, produced_plus_shelf_life, ambiguous, or none.';
