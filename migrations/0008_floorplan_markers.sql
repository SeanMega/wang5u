ALTER TABLE spaces
  ADD COLUMN floor_key text,
  ADD COLUMN map_x integer,
  ADD COLUMN map_y integer;

ALTER TABLE spaces
  ADD CONSTRAINT spaces_floor_key_check
    CHECK (floor_key IS NULL OR floor_key IN ('1f', '2f')),
  ADD CONSTRAINT spaces_map_x_check
    CHECK (map_x IS NULL OR map_x BETWEEN 0 AND 10000),
  ADD CONSTRAINT spaces_map_y_check
    CHECK (map_y IS NULL OR map_y BETWEEN 0 AND 10000),
  ADD CONSTRAINT spaces_floorplan_placement_check
    CHECK (
      (floor_key IS NULL AND map_x IS NULL AND map_y IS NULL)
      OR
      (floor_key IS NOT NULL AND map_x IS NOT NULL AND map_y IS NOT NULL)
    );

CREATE INDEX spaces_household_floor_idx ON spaces(household_id, floor_key)
  WHERE archived_at IS NULL AND floor_key IS NOT NULL;

UPDATE spaces
SET floor_key = '1f',
    map_x = CASE id
      WHEN '10000000-0000-4000-8000-000000000001'::uuid THEN 2550
      WHEN '10000000-0000-4000-8000-000000000002'::uuid THEN 2300
      WHEN '10000000-0000-4000-8000-000000000003'::uuid THEN 7100
      WHEN '10000000-0000-4000-8000-000000000004'::uuid THEN 6700
    END,
    map_y = CASE id
      WHEN '10000000-0000-4000-8000-000000000001'::uuid THEN 3450
      WHEN '10000000-0000-4000-8000-000000000002'::uuid THEN 8200
      WHEN '10000000-0000-4000-8000-000000000003'::uuid THEN 6300
      WHEN '10000000-0000-4000-8000-000000000004'::uuid THEN 4500
    END,
    updated_at = now()
WHERE id IN (
  '10000000-0000-4000-8000-000000000001'::uuid,
  '10000000-0000-4000-8000-000000000002'::uuid,
  '10000000-0000-4000-8000-000000000003'::uuid,
  '10000000-0000-4000-8000-000000000004'::uuid
);
