-- Normalize the Phase 0 refrigerator into five chilled shelves and two
-- freezer shelves. Reuse the existing catch-all shelf as chilled shelf 1 so
-- existing resources keep the same current_space_id.

WITH fridge AS (
  SELECT id, household_id, path_label
  FROM spaces
  WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND archived_at IS NULL
    AND (kind = 'refrigerator' OR name = '冰箱')
  ORDER BY created_at
  LIMIT 1
)
UPDATE spaces AS shelf
SET name = '冷藏 1 层',
    kind = 'shelf',
    path_label = fridge.path_label || ' / 冷藏 1 层',
    updated_at = now()
FROM fridge
WHERE shelf.parent_id = fridge.id
  AND shelf.archived_at IS NULL
  AND shelf.name = '待整理格'
  AND NOT EXISTS (
    SELECT 1
    FROM spaces AS existing
    WHERE existing.parent_id = fridge.id
      AND existing.archived_at IS NULL
      AND existing.name = '冷藏 1 层'
  );

WITH fridge AS (
  SELECT id, household_id, path_label
  FROM spaces
  WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND archived_at IS NULL
    AND (kind = 'refrigerator' OR name = '冰箱')
  ORDER BY created_at
  LIMIT 1
),
desired(id, name, kind) AS (
  VALUES
    ('14000000-0000-4000-8000-000000000001'::uuid, '冷藏 1 层', 'shelf'),
    ('14000000-0000-4000-8000-000000000002'::uuid, '冷藏 2 层', 'shelf'),
    ('14000000-0000-4000-8000-000000000003'::uuid, '冷藏 3 层', 'shelf'),
    ('14000000-0000-4000-8000-000000000004'::uuid, '冷藏 4 层', 'shelf'),
    ('14000000-0000-4000-8000-000000000005'::uuid, '冷藏 5 层', 'shelf'),
    ('14000000-0000-4000-8000-000000000006'::uuid, '冷冻 1 层', 'freezer'),
    ('14000000-0000-4000-8000-000000000007'::uuid, '冷冻 2 层', 'freezer')
)
INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT desired.id, fridge.household_id, fridge.id, desired.name, desired.kind,
       fridge.path_label || ' / ' || desired.name
FROM fridge
CROSS JOIN desired
WHERE NOT EXISTS (
  SELECT 1
  FROM spaces AS existing
  WHERE existing.parent_id = fridge.id
    AND existing.archived_at IS NULL
    AND existing.name = desired.name
);

-- If a previous manual run already created chilled shelf 1, move inventory
-- from the legacy catch-all shelf into it without changing quantities.
WITH fridge AS (
  SELECT id
  FROM spaces
  WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND archived_at IS NULL
    AND (kind = 'refrigerator' OR name = '冰箱')
  ORDER BY created_at
  LIMIT 1
),
target AS (
  SELECT shelf.id
  FROM spaces AS shelf
  JOIN fridge ON shelf.parent_id = fridge.id
  WHERE shelf.archived_at IS NULL
    AND shelf.name = '冷藏 1 层'
  LIMIT 1
),
legacy AS (
  SELECT shelf.id
  FROM spaces AS shelf
  JOIN fridge ON shelf.parent_id = fridge.id
  WHERE shelf.archived_at IS NULL
    AND shelf.name = '待整理格'
)
UPDATE resources AS resource
SET current_space_id = target.id,
    updated_at = now()
FROM target, legacy
WHERE resource.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND resource.archived_at IS NULL
  AND resource.current_space_id = legacy.id;

-- The duplicate legacy shelf is now empty; archive it so the refrigerator
-- presents exactly the seven canonical layers.
WITH fridge AS (
  SELECT id
  FROM spaces
  WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND archived_at IS NULL
    AND (kind = 'refrigerator' OR name = '冰箱')
  ORDER BY created_at
  LIMIT 1
)
UPDATE spaces AS legacy
SET archived_at = now(),
    updated_at = now()
FROM fridge
WHERE legacy.parent_id = fridge.id
  AND legacy.archived_at IS NULL
  AND legacy.name = '待整理格'
  AND EXISTS (
    SELECT 1
    FROM spaces AS canonical
    WHERE canonical.parent_id = fridge.id
      AND canonical.archived_at IS NULL
      AND canonical.name = '冷藏 1 层'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM resources AS resource
    WHERE resource.current_space_id = legacy.id
      AND resource.archived_at IS NULL
  );

INSERT INTO resource_events (household_id, event_type, summary, payload, source)
SELECT '00000000-0000-4000-8000-000000000001'::uuid,
       'fridge_structure_initialized',
       '冰箱已初始化为冷藏 5 层、冷冻 2 层',
       '{"chilledShelves":5,"freezerShelves":2}'::jsonb,
       'system-migration'
WHERE EXISTS (
  SELECT 1
  FROM spaces
  WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND archived_at IS NULL
    AND (kind = 'refrigerator' OR name = '冰箱')
)
  AND NOT EXISTS (
    SELECT 1
    FROM resource_events
    WHERE household_id = '00000000-0000-4000-8000-000000000001'::uuid
      AND event_type = 'fridge_structure_initialized'
  );
