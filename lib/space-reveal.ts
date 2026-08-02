export type RevealableSpace = {
  id: string;
  parentId?: string | null;
};

export type SpaceRevealState = {
  roomId: string | null;
  furnitureId: string | null;
  cellId: string | null;
};

function emptyRevealState(): SpaceRevealState {
  return {
    roomId: null,
    furnitureId: null,
    cellId: null,
  };
}

export function resolveSpaceRevealState(
  spaceId: string,
  spaces: readonly RevealableSpace[],
): SpaceRevealState {
  if (!spaceId) return emptyRevealState();

  const spacesById = new Map(spaces.map((space) => [space.id, space]));
  let current = spacesById.get(spaceId);
  if (!current) return emptyRevealState();

  const path: string[] = [];
  const visited = new Set<string>();

  while (current) {
    if (visited.has(current.id)) return emptyRevealState();
    visited.add(current.id);
    path.unshift(current.id);

    if (path.length > 3) return emptyRevealState();
    if (!current.parentId) break;

    current = spacesById.get(current.parentId);
    if (!current) return emptyRevealState();
  }

  return {
    roomId: path[0] ?? null,
    furnitureId: path[1] ?? null,
    cellId: path[2] ?? null,
  };
}
