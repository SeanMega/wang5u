export type FridgeZone = "chilled" | "frozen";

export type FridgeShelfDefinition = {
  zone: FridgeZone;
  level: number;
  name: string;
  kind: "shelf" | "freezer";
  order: number;
};

export type ParsedFridgeShelfName = {
  zone: FridgeZone;
  level: number;
  canonicalName: string;
  order: number;
  isStandard: boolean;
};

const ZONE_META = {
  chilled: {
    label: "冷藏",
    capacity: 5,
    kind: "shelf",
    orderBase: 0,
  },
  frozen: {
    label: "冷冻",
    capacity: 2,
    kind: "freezer",
    orderBase: 100,
  },
} as const;

export const FRIDGE_STANDARD_SHELVES: readonly FridgeShelfDefinition[] = (
  Object.entries(ZONE_META) as Array<[FridgeZone, (typeof ZONE_META)[FridgeZone]]>
).flatMap(([zone, meta]) => (
  Array.from({ length: meta.capacity }, (_, index) => {
    const level = index + 1;
    return {
      zone,
      level,
      name: `${meta.label} ${level} 层`,
      kind: meta.kind,
      order: meta.orderBase + level,
    };
  })
));

const CHINESE_LEVELS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseLevel(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  return CHINESE_LEVELS[value] ?? Number.NaN;
}

export function parseFridgeShelfName(name: string): ParsedFridgeShelfName | null {
  const normalized = name.trim().replace(/\s+/g, " ");
  const match = normalized.match(
    /^(?:冰箱\s*)?(冷藏|冷冻)(?:室|区)?\s*(?:第\s*)?(\d+|[一二三四五六七八九十])\s*(?:层|格|抽屉)$/,
  );
  if (!match) return null;

  const zone: FridgeZone = match[1] === "冷冻" ? "frozen" : "chilled";
  const level = parseLevel(match[2]);
  if (!Number.isInteger(level) || level < 1) return null;

  const meta = ZONE_META[zone];
  return {
    zone,
    level,
    canonicalName: `${meta.label} ${level} 层`,
    order: meta.orderBase + level,
    isStandard: level <= meta.capacity,
  };
}

export function isFridgeShelfName(name: string) {
  return parseFridgeShelfName(name) !== null;
}

export function fridgeShelfOrder(name: string) {
  return parseFridgeShelfName(name)?.order ?? Number.POSITIVE_INFINITY;
}

export function compareFridgeShelfNames(left: string, right: string) {
  return fridgeShelfOrder(left) - fridgeShelfOrder(right);
}

export function sortFridgeShelves<T extends { name: string }>(shelves: readonly T[]): T[] {
  return shelves
    .map((shelf, index) => ({ shelf, index }))
    .sort((left, right) => (
      compareFridgeShelfNames(left.shelf.name, right.shelf.name)
      || left.index - right.index
    ))
    .map(({ shelf }) => shelf);
}
