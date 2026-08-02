-- Ensure every active second-level furniture space has at least one active
-- storage cell. Rooms and existing third-level cells are excluded by joining
-- furniture only through an active top-level room.

INSERT INTO spaces (household_id, parent_id, name, kind, path_label)
SELECT furniture.household_id,
       furniture.id,
       '待整理格',
       'shelf',
       furniture.path_label || ' / 待整理格'
FROM spaces AS furniture
JOIN spaces AS room
  ON room.id = furniture.parent_id
 AND room.household_id = furniture.household_id
 AND room.parent_id IS NULL
 AND room.kind = 'room'
 AND room.archived_at IS NULL
WHERE furniture.archived_at IS NULL
  AND furniture.kind <> 'room'
  AND NOT EXISTS (
    SELECT 1
    FROM spaces AS child
    WHERE child.parent_id = furniture.id
      AND child.archived_at IS NULL
  );
