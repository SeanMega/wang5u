export type HierarchySpace = {
  id: string;
  parentId?: string | null;
};

export type HierarchyResource = {
  currentSpaceId?: string | null;
};

export type SpaceTreeLevel = "room" | "furniture" | "cell";

export function spaceAncestors<T extends HierarchySpace>(spaceId: string, spaces: T[]) {
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const result: T[] = [];
  const visited = new Set<string>();
  let current = byId.get(spaceId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    result.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return result;
}

export function spaceTreeLevel(space: HierarchySpace, spaces: HierarchySpace[]): SpaceTreeLevel {
  const depth = spaceAncestors(space.id, spaces).length;
  if (depth <= 1) return "room";
  if (depth === 2) return "furniture";
  return "cell";
}

export function parentSpaceCandidates<T extends HierarchySpace>(
  childLevel: SpaceTreeLevel,
  spaces: T[],
  editingSpaceId?: string | null,
) {
  const parentLevel = childLevel === "furniture"
    ? "room"
    : childLevel === "cell"
      ? "furniture"
      : null;
  if (!parentLevel) return [];
  return spaces.filter((space) => (
    space.id !== editingSpaceId
    && spaceTreeLevel(space, spaces) === parentLevel
  ));
}

export function furnitureGroupsByRoom<T extends HierarchySpace>(spaces: T[]) {
  return spaces
    .filter((space) => spaceTreeLevel(space, spaces) === "room")
    .map((room) => ({
      room,
      furniture: spaces.filter((space) => (
        space.parentId === room.id
        && spaceTreeLevel(space, spaces) === "furniture"
      )),
    }))
    .filter((group) => group.furniture.length > 0);
}

export function storageCellsForFurniture<T extends HierarchySpace>(furnitureId: string, spaces: T[]) {
  const furniture = spaces.find((space) => space.id === furnitureId);
  if (!furniture || spaceTreeLevel(furniture, spaces) !== "furniture") return [];
  return spaces.filter((space) => (
    space.parentId === furnitureId
    && spaceTreeLevel(space, spaces) === "cell"
  ));
}

export function defaultStorageCellForFurniture(
  furnitureId: string,
  preferredCellId: string | null | undefined,
  spaces: HierarchySpace[],
) {
  const cells = storageCellsForFurniture(furnitureId, spaces);
  if (preferredCellId && cells.some((cell) => cell.id === preferredCellId)) return preferredCellId;
  return cells.length === 1 ? cells[0].id : null;
}

export function subtreeResourceCounts(spaces: HierarchySpace[], resources: HierarchyResource[]) {
  const childrenByParent = new Map<string | null, HierarchySpace[]>();
  for (const space of spaces) {
    const parentId = space.parentId ?? null;
    childrenByParent.set(parentId, [...(childrenByParent.get(parentId) ?? []), space]);
  }

  const directCounts = new Map<string, number>();
  for (const resource of resources) {
    if (!resource.currentSpaceId) continue;
    directCounts.set(resource.currentSpaceId, (directCounts.get(resource.currentSpaceId) ?? 0) + 1);
  }

  const counts = new Map<string, number>();
  const visit = (spaceId: string, trail = new Set<string>()): number => {
    if (trail.has(spaceId)) return 0;
    const nextTrail = new Set(trail).add(spaceId);
    const total = (directCounts.get(spaceId) ?? 0)
      + (childrenByParent.get(spaceId) ?? []).reduce((sum, child) => sum + visit(child.id, nextTrail), 0);
    counts.set(spaceId, total);
    return total;
  };
  for (const space of spaces) visit(space.id);
  return counts;
}
