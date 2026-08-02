export type GridLayoutCell = {
  id: string;
  name?: string;
  createdAt?: string | Date | null;
  layoutOrder?: number | null;
  layoutSpan?: number | null;
};

export type GridLayoutDraftCell = GridLayoutCell & {
  order: number;
  span: number;
};

export function normalizeGridColumns(value: number | null | undefined) {
  return Number.isInteger(value) && value! >= 1 && value! <= 4 ? value! : 2;
}

function fallbackKey(cell: GridLayoutCell) {
  const createdAt = cell.createdAt instanceof Date ? cell.createdAt.toISOString() : cell.createdAt ?? "";
  return `${createdAt}\u0000${cell.name ?? ""}\u0000${cell.id}`;
}

export function normalizeGridCells<T extends GridLayoutCell>(cells: readonly T[], columns: number): Array<T & GridLayoutDraftCell> {
  const safeColumns = normalizeGridColumns(columns);
  return [...cells]
    .sort((left, right) => {
      const leftOrder = Number.isInteger(left.layoutOrder) ? left.layoutOrder! : Number.MAX_SAFE_INTEGER;
      const rightOrder = Number.isInteger(right.layoutOrder) ? right.layoutOrder! : Number.MAX_SAFE_INTEGER;
      return leftOrder - rightOrder || fallbackKey(left).localeCompare(fallbackKey(right), "zh-CN");
    })
    .map((cell, order) => ({
      ...cell,
      order,
      span: Number.isInteger(cell.layoutSpan)
        ? Math.max(1, Math.min(safeColumns, cell.layoutSpan!))
        : 1,
    }));
}

export function moveGridCell<T extends GridLayoutDraftCell>(cells: readonly T[], cellId: string, direction: -1 | 1) {
  const currentIndex = cells.findIndex((cell) => cell.id === cellId);
  const nextIndex = currentIndex + direction;
  if (currentIndex < 0 || nextIndex < 0 || nextIndex >= cells.length) return [...cells];
  const next = [...cells];
  [next[currentIndex], next[nextIndex]] = [next[nextIndex], next[currentIndex]];
  return next.map((cell, order) => ({ ...cell, order }));
}

export function cycleGridCellSpan<T extends GridLayoutDraftCell>(cells: readonly T[], cellId: string, columns: number) {
  const safeColumns = normalizeGridColumns(columns);
  return cells.map((cell) => cell.id === cellId
    ? { ...cell, span: cell.span >= safeColumns ? 1 : cell.span + 1 }
    : cell);
}
