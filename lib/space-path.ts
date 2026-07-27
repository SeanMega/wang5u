export const SPACE_PATH_SEPARATOR = " / ";

export function makeSpacePath(name: string, parentPath?: string | null) {
  return parentPath ? `${parentPath}${SPACE_PATH_SEPARATOR}${name}` : `家${SPACE_PATH_SEPARATOR}${name}`;
}

type SpaceTreeNode = { id: string; parentId: string | null; name: string };

export function isDescendantCandidate(rows: SpaceTreeNode[], spaceId: string, candidateParentId: string | null) {
  if (!candidateParentId) return false;
  const byId = new Map(rows.map((row) => [row.id, row]));
  let cursor: string | null = candidateParentId;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor === spaceId) return true;
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return false;
}

export function descendantPathUpdates(rows: SpaceTreeNode[], rootId: string, rootPath: string) {
  const children = new Map<string, SpaceTreeNode[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
  }
  const updates: Array<{ id: string; pathLabel: string }> = [];
  const queue = [{ id: rootId, pathLabel: rootPath }];
  const visited = new Set([rootId]);
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of children.get(current.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const pathLabel = makeSpacePath(child.name, current.pathLabel);
      updates.push({ id: child.id, pathLabel });
      queue.push({ id: child.id, pathLabel });
    }
  }
  return updates;
}
