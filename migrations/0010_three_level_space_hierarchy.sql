-- Normalize the Phase 0 household into room -> furniture -> cell.
-- Existing furniture keeps its floorplan marker; direct furniture inventory
-- moves into a dedicated "待整理格" so no resource is lost.

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '11000000-0000-4000-8000-000000000001'::uuid, households.id, NULL, '客厅', 'room', '家 / 客厅'
FROM households
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE household_id = households.id AND parent_id IS NULL
      AND name = '客厅' AND archived_at IS NULL
  );

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '11000000-0000-4000-8000-000000000002'::uuid, households.id, NULL, '厨房', 'room', '家 / 厨房'
FROM households
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE household_id = households.id AND parent_id IS NULL
      AND name = '厨房' AND archived_at IS NULL
  );

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '11000000-0000-4000-8000-000000000003'::uuid, households.id, NULL, '二楼卧室', 'room', '家 / 二楼卧室'
FROM households
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE household_id = households.id AND parent_id IS NULL
      AND name = '二楼卧室' AND archived_at IS NULL
  );

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '11000000-0000-4000-8000-000000000004'::uuid, households.id, NULL, '待整理', 'room', '家 / 待整理'
FROM households
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE household_id = households.id AND parent_id IS NULL
      AND name = '待整理' AND archived_at IS NULL
  );

UPDATE spaces AS furniture
SET parent_id = room.id,
    path_label = room.path_label || ' / ' || furniture.name,
    updated_at = now()
FROM spaces AS room
WHERE furniture.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND room.household_id = furniture.household_id
  AND room.parent_id IS NULL
  AND room.archived_at IS NULL
  AND furniture.archived_at IS NULL
  AND (
    (room.name = '客厅' AND furniture.name IN ('客厅边柜', '客厅立柜'))
    OR (room.name = '厨房' AND furniture.name = '冰箱')
    OR (room.name = '二楼卧室' AND furniture.name = '二楼斗柜')
  );

-- Refresh immediate descendant paths after moving furniture.
UPDATE spaces AS child
SET path_label = parent.path_label || ' / ' || child.name,
    updated_at = now()
FROM spaces AS parent
WHERE child.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND child.parent_id = parent.id
  AND child.archived_at IS NULL
  AND parent.archived_at IS NULL;

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT cell_id, furniture.household_id, furniture.id, '待整理格', 'shelf',
       furniture.path_label || ' / 待整理格'
FROM (
  VALUES
    ('客厅边柜', '12000000-0000-4000-8000-000000000001'::uuid),
    ('客厅立柜', '12000000-0000-4000-8000-000000000002'::uuid),
    ('冰箱', '12000000-0000-4000-8000-000000000003'::uuid),
    ('二楼斗柜', '12000000-0000-4000-8000-000000000004'::uuid)
) AS target(furniture_name, cell_id)
JOIN spaces AS furniture
  ON furniture.household_id = '00000000-0000-4000-8000-000000000001'::uuid
 AND furniture.name = target.furniture_name
 AND furniture.archived_at IS NULL
WHERE NOT EXISTS (
  SELECT 1 FROM spaces AS existing
  WHERE existing.parent_id = furniture.id
    AND existing.name = '待整理格'
    AND existing.archived_at IS NULL
);

UPDATE resources AS resource
SET current_space_id = cell.id,
    updated_at = now()
FROM spaces AS furniture
JOIN spaces AS cell
  ON cell.parent_id = furniture.id
 AND cell.name = '待整理格'
 AND cell.archived_at IS NULL
WHERE resource.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND resource.archived_at IS NULL
  AND resource.current_space_id = furniture.id
  AND furniture.household_id = resource.household_id
  AND furniture.name IN ('客厅边柜', '客厅立柜', '冰箱', '二楼斗柜')
  AND furniture.archived_at IS NULL;

-- A permanent fallback hierarchy receives resources whose location was unknown
-- or attached directly to a room.
INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '13000000-0000-4000-8000-000000000001'::uuid, room.household_id, room.id,
       '待整理家具', 'cabinet', room.path_label || ' / 待整理家具'
FROM spaces AS room
WHERE room.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND room.parent_id IS NULL
  AND room.name = '待整理'
  AND room.archived_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE parent_id = room.id AND name = '待整理家具' AND archived_at IS NULL
  );

INSERT INTO spaces (id, household_id, parent_id, name, kind, path_label)
SELECT '13000000-0000-4000-8000-000000000002'::uuid, furniture.household_id, furniture.id,
       '待整理格', 'shelf', furniture.path_label || ' / 待整理格'
FROM spaces AS furniture
WHERE furniture.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND furniture.name = '待整理家具'
  AND furniture.archived_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM spaces
    WHERE parent_id = furniture.id AND name = '待整理格' AND archived_at IS NULL
  );

UPDATE resources AS resource
SET current_space_id = fallback_cell.id,
    updated_at = now()
FROM spaces AS fallback_cell
WHERE resource.household_id = '00000000-0000-4000-8000-000000000001'::uuid
  AND resource.archived_at IS NULL
  AND fallback_cell.id = '13000000-0000-4000-8000-000000000002'::uuid
  AND (
    resource.current_space_id IS NULL
    OR resource.current_space_id IN (
      SELECT room.id FROM spaces AS room
      WHERE room.household_id = resource.household_id
        AND room.parent_id IS NULL
        AND room.kind = 'room'
        AND room.archived_at IS NULL
    )
  );

INSERT INTO resource_events (household_id, event_type, summary, payload, source)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'space_hierarchy_migrated',
  '空间已整理为房间、家具、格子三级结构',
  '{"version":"room-furniture-cell-v1"}'::jsonb,
  'system-migration'
);
