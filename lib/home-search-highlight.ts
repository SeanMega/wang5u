export type HomeSearchSpace = {
  id: string;
  parentId?: string | null;
};

/**
 * Resolves an item's current space to the furniture marker shown on the home map.
 *
 * The supported hierarchy is room -> furniture -> cell. A resource normally lives
 * in a cell, but accepting a furniture id makes the helper safe for older records.
 * Malformed, incomplete, cyclic, or deeper hierarchies deliberately produce no
 * highlight instead of pointing at the wrong furniture.
 */
export function resolveFurnitureHighlightId(
  spaceId: string | null | undefined,
  spaces: readonly HomeSearchSpace[],
): string | null {
  if (!spaceId) return null;

  const spacesById = new Map(spaces.map((space) => [space.id, space]));
  let current = spacesById.get(spaceId);
  if (!current) return null;

  const path: string[] = [];
  const visited = new Set<string>();

  while (current) {
    if (visited.has(current.id)) return null;
    visited.add(current.id);
    path.unshift(current.id);

    if (path.length > 3) return null;
    if (!current.parentId) break;

    current = spacesById.get(current.parentId);
    if (!current) return null;
  }

  if (path.length === 2 || path.length === 3) return path[1] ?? null;
  return null;
}
