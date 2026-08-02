ALTER TABLE spaces
  ADD COLUMN layout_columns integer,
  ADD COLUMN layout_order integer,
  ADD COLUMN layout_span integer;

ALTER TABLE spaces
  ADD CONSTRAINT spaces_layout_columns_range CHECK (layout_columns IS NULL OR layout_columns BETWEEN 1 AND 4),
  ADD CONSTRAINT spaces_layout_order_range CHECK (layout_order IS NULL OR layout_order BETWEEN 0 AND 999),
  ADD CONSTRAINT spaces_layout_span_range CHECK (layout_span IS NULL OR layout_span BETWEEN 1 AND 4);

UPDATE spaces AS furniture
SET layout_columns = 2
FROM spaces AS room
WHERE furniture.parent_id = room.id
  AND room.parent_id IS NULL
  AND room.kind = 'room'
  AND furniture.kind <> 'room'
  AND furniture.archived_at IS NULL
  AND furniture.layout_columns IS NULL;

WITH ranked_cells AS (
  SELECT
    cell.id,
    ROW_NUMBER() OVER (PARTITION BY cell.parent_id ORDER BY cell.created_at, cell.id) - 1 AS layout_order
  FROM spaces AS cell
  JOIN spaces AS furniture ON furniture.id = cell.parent_id
  JOIN spaces AS room ON room.id = furniture.parent_id
  WHERE room.parent_id IS NULL
    AND room.kind = 'room'
    AND cell.archived_at IS NULL
)
UPDATE spaces AS cell
SET
  layout_order = ranked_cells.layout_order,
  layout_span = 1
FROM ranked_cells
WHERE cell.id = ranked_cells.id;
