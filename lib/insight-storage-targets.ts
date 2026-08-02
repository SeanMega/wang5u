import { parseFridgeShelfName } from "./fridge-layout";
import {
  spaceAncestors,
  spaceTreeLevel,
  type HierarchySpace,
} from "./space-hierarchy";

export type InsightTargetSpace = HierarchySpace & {
  name: string;
  kind?: string | null;
  pathLabel?: string | null;
};

function normalize(value: string | null | undefined) {
  return (value ?? "").trim().toLocaleLowerCase("zh-CN");
}

function stableSpaceKey(space: InsightTargetSpace) {
  return `${space.pathLabel ?? ""}\u0000${space.name}\u0000${space.id}`;
}

function compareStableSpaces(left: InsightTargetSpace, right: InsightTargetSpace) {
  const leftKey = stableSpaceKey(left);
  const rightKey = stableSpaceKey(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

function isRefrigerator(space: InsightTargetSpace) {
  const label = normalize(`${space.kind ?? ""} ${space.name} ${space.pathLabel ?? ""}`);
  return label.includes("冰箱") || label.includes("fridge") || label.includes("refrigerator");
}

function isCabinet(space: InsightTargetSpace) {
  const label = normalize(`${space.kind ?? ""} ${space.name}`);
  return /柜|橱|抽屉|cabinet|closet|cupboard|wardrobe|storage/.test(label);
}

export function insightStorageCells<T extends InsightTargetSpace>(spaces: T[]) {
  return spaces.filter((space) => spaceTreeLevel(space, spaces) === "cell");
}

export function insightStorageCellById<T extends InsightTargetSpace>(
  spaceId: string | null | undefined,
  spaces: T[],
) {
  if (!spaceId) return null;
  return insightStorageCells(spaces).find((space) => space.id === spaceId) ?? null;
}

export function refrigeratorStorageCells<T extends InsightTargetSpace>(spaces: T[]) {
  const refrigeratorIds = new Set(
    spaces
      .filter((space) => (
        spaceTreeLevel(space, spaces) === "furniture" && isRefrigerator(space)
      ))
      .map((space) => space.id),
  );

  return insightStorageCells(spaces)
    .filter((cell) => (
      spaceAncestors(cell.id, spaces).some((ancestor) => refrigeratorIds.has(ancestor.id))
    ))
    .sort(compareStableSpaces);
}

/**
 * Food suggestions always point at a real chilled cell. Cold-storage level 1
 * wins when present; otherwise the remaining chilled cells use a deterministic
 * level/path/id order so database row order cannot change the recommendation.
 */
export function preferredRefrigeratorCell<T extends InsightTargetSpace>(spaces: T[]) {
  const chilledCells = refrigeratorStorageCells(spaces)
    .map((space) => ({ space, shelf: parseFridgeShelfName(space.name) }))
    .filter(({ space, shelf }) => (
      shelf?.zone === "chilled"
      || /冷藏|chill|refrigerat/.test(normalize(`${space.name} ${space.kind ?? ""}`))
        && !/冷冻|freez/.test(normalize(`${space.name} ${space.kind ?? ""}`))
    ))
    .sort((left, right) => {
      const leftOrder = left.shelf?.zone === "chilled"
        ? left.shelf.level
        : Number.POSITIVE_INFINITY;
      const rightOrder = right.shelf?.zone === "chilled"
        ? right.shelf.level
        : Number.POSITIVE_INFINITY;
      return leftOrder - rightOrder || compareStableSpaces(left.space, right.space);
    });

  return chilledCells[0]?.space ?? null;
}

export function isStoredInRefrigerator(
  currentSpaceId: string | null | undefined,
  spaces: InsightTargetSpace[],
) {
  if (!currentSpaceId) return false;
  return refrigeratorStorageCells(spaces).some((cell) => cell.id === currentSpaceId);
}

/**
 * Finds a concrete cell below a cabinet-like piece of furniture. Returning the
 * furniture itself would make the recommendation impossible to apply.
 */
export function preferredGeneralStorageCell<T extends InsightTargetSpace>(spaces: T[]) {
  const cabinetIds = new Set(
    spaces
      .filter((space) => (
        spaceTreeLevel(space, spaces) === "furniture"
        && isCabinet(space)
        && !isRefrigerator(space)
      ))
      .map((space) => space.id),
  );

  return insightStorageCells(spaces)
    .filter((cell) => (
      spaceAncestors(cell.id, spaces).some((ancestor) => cabinetIds.has(ancestor.id))
    ))
    .sort(compareStableSpaces)[0] ?? null;
}

export function mostCommonStorageCell<T extends InsightTargetSpace>(
  counts: ReadonlyMap<string, number>,
  spaces: T[],
) {
  const cellsById = new Map(insightStorageCells(spaces).map((space) => [space.id, space]));
  return [...counts.entries()]
    .flatMap(([spaceId, count]) => {
      const space = cellsById.get(spaceId);
      return space ? [{ space, count }] : [];
    })
    .sort((left, right) => (
      right.count - left.count || compareStableSpaces(left.space, right.space)
    ))[0]?.space ?? null;
}
