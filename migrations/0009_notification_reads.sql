CREATE TABLE IF NOT EXISTS notification_reads (
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  notification_key text NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_reads_key_length
    CHECK (char_length(notification_key) BETWEEN 1 AND 300)
);

CREATE UNIQUE INDEX IF NOT EXISTS notification_reads_household_key_unique
  ON notification_reads(household_id, notification_key);

CREATE INDEX IF NOT EXISTS notification_reads_household_read_idx
  ON notification_reads(household_id, read_at DESC);
