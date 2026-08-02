import {
  spaceAncestors,
  spaceTreeLevel,
  type HierarchySpace,
} from "./space-hierarchy";

export type ObservationLocationSpace = HierarchySpace & {
  name: string;
  pathLabel?: string | null;
  kind?: string | null;
};

export type ObservationLocationMatch =
  | "path"
  | "cell_name"
  | "furniture_and_cell"
  | "furniture_single_cell"
  | "room_generic_single_cell"
  | "ambiguous"
  | "none";

export type ObservationLocationResolution<T extends ObservationLocationSpace> = {
  spaceId: string | null;
  space: T | null;
  ambiguousSpaceIds: string[];
  matchedBy: ObservationLocationMatch;
};

type CellContext<T extends ObservationLocationSpace> = {
  cell: T;
  furniture: T | null;
  room: T | null;
  pathAliases: string[];
};

const CHINESE_DIGITS: Record<string, string> = {
  一: "1",
  二: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
};

function normalizeLocationText(value: string | null | undefined) {
  return (value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[一二三四五六七八九]/g, (digit) => CHINESE_DIGITS[digit] ?? digit)
    .replace(/1楼/g, "楼下")
    .replace(/冷藏室/g, "冷藏")
    .replace(/冷冻室/g, "冷冻")
    .replace(/第(?=\d+层)/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function uniqueById<T extends ObservationLocationSpace>(spaces: T[]) {
  return [...new Map(spaces.map((space) => [space.id, space])).values()];
}

function resolution<T extends ObservationLocationSpace>(
  spaces: T[],
  matchedBy: Exclude<ObservationLocationMatch, "none" | "ambiguous">,
): ObservationLocationResolution<T> | null {
  const unique = uniqueById(spaces);
  if (unique.length !== 1) return null;
  return {
    spaceId: unique[0].id,
    space: unique[0],
    ambiguousSpaceIds: [],
    matchedBy,
  };
}

function unresolved<T extends ObservationLocationSpace>(
  spaces: T[],
): ObservationLocationResolution<T> {
  const unique = uniqueById(spaces);
  return {
    spaceId: null,
    space: null,
    ambiguousSpaceIds: unique.map((space) => space.id),
    matchedBy: unique.length > 0 ? "ambiguous" : "none",
  };
}

export function storageCellSpaces<T extends ObservationLocationSpace>(spaces: T[]) {
  return spaces.filter((space) => spaceTreeLevel(space, spaces) === "cell");
}

function buildCellContexts<T extends ObservationLocationSpace>(spaces: T[]) {
  return storageCellSpaces(spaces).map((cell): CellContext<T> => {
    const ancestors = spaceAncestors(cell.id, spaces);
    const room = ancestors.length >= 3 ? ancestors[0] : null;
    const furniture = ancestors.length >= 2 ? ancestors[ancestors.length - 2] : null;
    const names = ancestors.map((space) => normalizeLocationText(space.name)).filter(Boolean);
    const pathAliases = new Set<string>();
    const normalizedPath = normalizeLocationText(cell.pathLabel);
    if (normalizedPath) {
      pathAliases.add(normalizedPath);
      if (normalizedPath.startsWith("家")) pathAliases.add(normalizedPath.slice(1));
    }
    // Natural speech usually omits "家" and may say only "家具 + 格子".
    if (names.length >= 3) pathAliases.add(names.join(""));
    if (names.length >= 2) pathAliases.add(names.slice(-2).join(""));
    return {
      cell,
      furniture,
      room,
      pathAliases: [...pathAliases].filter((alias) => alias.length >= 3),
    };
  });
}

function textMentions(texts: string[], value: string | null | undefined) {
  const normalized = normalizeLocationText(value);
  return normalized.length >= 2 && texts.some((text) => text.includes(normalized));
}

function narrowCellsByContext<T extends ObservationLocationSpace>(
  contexts: CellContext<T>[],
  texts: string[],
) {
  let narrowed = contexts;
  const withFurniture = narrowed.filter((context) => (
    context.furniture && textMentions(texts, context.furniture.name)
  ));
  if (withFurniture.length > 0) narrowed = withFurniture;

  const withRoom = narrowed.filter((context) => (
    context.room && textMentions(texts, context.room.name)
  ));
  if (withRoom.length > 0) narrowed = withRoom;
  return narrowed;
}

function directCellsOfFurniture<T extends ObservationLocationSpace>(
  furnitureId: string,
  contexts: CellContext<T>[],
) {
  return contexts
    .filter((context) => context.furniture?.id === furnitureId)
    .map((context) => context.cell);
}

function isCabinetLike(space: ObservationLocationSpace) {
  const name = normalizeLocationText(space.name);
  const kind = normalizeLocationText(space.kind);
  return /柜|橱|抽屉/.test(name)
    || /cabinet|cupboard|drawer|wardrobe/.test(kind);
}

/**
 * Conservatively maps a spoken/AI-extracted location to a real third-level
 * storage cell. It intentionally leaves broad locations such as a multi-shelf
 * refrigerator unresolved so the user can choose the final cell.
 */
export function resolveObservationStorageLocation<T extends ObservationLocationSpace>(
  rawText: string | null | undefined,
  targetSpaceName: string | null | undefined,
  spaces: T[],
): ObservationLocationResolution<T> {
  const raw = normalizeLocationText(rawText);
  const hint = normalizeLocationText(targetSpaceName);
  const texts = [hint, raw].filter(Boolean);
  const contexts = buildCellContexts(spaces);
  if (contexts.length === 0 || texts.length === 0) return unresolved([]);

  // An exact structured target from the model has the strongest signal.
  if (hint) {
    const exactPath = contexts.filter((context) => context.pathAliases.includes(hint));
    const pathResolution = resolution(exactPath.map((context) => context.cell), "path");
    if (pathResolution) return pathResolution;

    const exactCellName = contexts.filter((context) => (
      normalizeLocationText(context.cell.name) === hint
    ));
    if (exactCellName.length > 0) {
      const narrowed = narrowCellsByContext(exactCellName, [raw]);
      const cellResolution = resolution(
        narrowed.map((context) => context.cell),
        narrowed.length === exactCellName.length ? "cell_name" : "furniture_and_cell",
      );
      if (cellResolution) return cellResolution;
      if (narrowed.length > 1) return unresolved(narrowed.map((context) => context.cell));
    }
  }

  const pathMatches = contexts.filter((context) => (
    context.pathAliases.some((alias) => texts.some((text) => text.includes(alias)))
  ));
  const pathResolution = resolution(pathMatches.map((context) => context.cell), "path");
  if (pathResolution) return pathResolution;
  if (pathMatches.length > 1) return unresolved(pathMatches.map((context) => context.cell));

  const cellNameMatches = contexts.filter((context) => (
    textMentions(texts, context.cell.name)
  ));
  if (cellNameMatches.length > 0) {
    const narrowed = narrowCellsByContext(cellNameMatches, texts);
    const cellResolution = resolution(
      narrowed.map((context) => context.cell),
      narrowed.length === cellNameMatches.length ? "cell_name" : "furniture_and_cell",
    );
    if (cellResolution) return cellResolution;
    return unresolved(narrowed.map((context) => context.cell));
  }

  const furniture = spaces.filter((space) => (
    spaceTreeLevel(space, spaces) === "furniture" && textMentions(texts, space.name)
  ));
  if (furniture.length > 0) {
    const furnitureCells = uniqueById(
      furniture.flatMap((item) => directCellsOfFurniture(item.id, contexts)),
    );
    const furnitureResolution = resolution(furnitureCells, "furniture_single_cell");
    if (furnitureResolution) return furnitureResolution;
    return unresolved(furnitureCells);
  }

  // "柜子/柜里" is too broad on its own. It is usable only when a named room
  // has exactly one cabinet-like furniture and exactly one final storage cell.
  const hasGenericCabinet = texts.some((text) => /柜/.test(text));
  if (hasGenericCabinet) {
    const mentionedRooms = spaces.filter((space) => (
      spaceTreeLevel(space, spaces) === "room" && textMentions(texts, space.name)
    ));
    let hasUniqueFurnitureChain = mentionedRooms.length === 1;
    const cabinetCells = uniqueById(mentionedRooms.flatMap((room) => {
      const cabinets = spaces.filter((space) => (
        space.parentId === room.id
        && spaceTreeLevel(space, spaces) === "furniture"
        && isCabinetLike(space)
      ));
      if (cabinets.length !== 1) hasUniqueFurnitureChain = false;
      return cabinets.flatMap((cabinet) => directCellsOfFurniture(cabinet.id, contexts));
    }));
    if (hasUniqueFurnitureChain) {
      const genericResolution = resolution(cabinetCells, "room_generic_single_cell");
      if (genericResolution) return genericResolution;
    }
    if (cabinetCells.length > 0) return unresolved(cabinetCells);
  }

  return unresolved([]);
}
