UPDATE resources
SET state = CASE WHEN quantity = 0 THEN 'depleted' ELSE 'normal' END,
    updated_at = now()
WHERE archived_at IS NULL
  AND ((quantity = 0 AND state <> 'depleted') OR (quantity > 0 AND state = 'depleted'));

CREATE UNIQUE INDEX IF NOT EXISTS spaces_active_sibling_name_unique
  ON spaces (household_id, parent_id, lower(name)) NULLS NOT DISTINCT
  WHERE archived_at IS NULL;
