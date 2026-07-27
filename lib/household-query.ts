import { and, asc, eq, ilike, inArray, isNull, or } from "drizzle-orm";
import { resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";

export type HouseholdResourceMatch = {
  id: string;
  name: string;
  category: string | null;
  quantity: number;
  unit: string;
  state: string;
  confidence: number;
  lastConfirmedAt: Date | null;
  expiresAt: Date | null;
  spaceId: string | null;
  spaceName: string | null;
  pathLabel: string | null;
};

export type HouseholdSpaceContents = {
  matchedSpaces: Array<{
    id: string;
    name: string;
    pathLabel: string;
  }>;
  resources: HouseholdResourceMatch[];
};

export async function findHouseholdResources(query: string, limit = 10): Promise<HouseholdResourceMatch[]> {
  const normalized = query.trim().slice(0, 200);
  if (!normalized) return [];
  const escaped = normalized.replace(/[\\%_]/g, "\\$&");
  return db.select({
    id: resources.id,
    name: resources.name,
    category: resources.category,
    quantity: resources.quantity,
    unit: resources.unit,
    state: resources.state,
    confidence: resources.confidence,
    lastConfirmedAt: resources.lastConfirmedAt,
    expiresAt: resources.expiresAt,
    spaceId: spaces.id,
    spaceName: spaces.name,
    pathLabel: spaces.pathLabel,
  }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
    eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resources.archivedAt),
    or(
      ilike(resources.name, `%${escaped}%`),
      ilike(resources.category, `%${escaped}%`),
    ),
  )).orderBy(asc(resources.name)).limit(Math.min(Math.max(limit, 1), 20));
}

export function serializeHouseholdResourceMatches(rows: HouseholdResourceMatch[]) {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    quantity: row.quantity,
    unit: row.unit,
    state: row.state,
    confidence: row.confidence,
    lastConfirmedAt: row.lastConfirmedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    location: row.spaceId ? {
      id: row.spaceId,
      name: row.spaceName,
      pathLabel: row.pathLabel,
    } : null,
  }));
}

export function formatFeishuResourceMatches(query: string, rows: HouseholdResourceMatch[]) {
  if (rows.length === 0) return `没有在正式记录中找到“${query}”。可以补充更完整的物品名，或先发一条记录。`;
  const lines = rows.slice(0, 6).map((row) => {
    const location = row.pathLabel || row.spaceName || "位置未知";
    return `• ${row.name}：${location}，${row.quantity} ${row.unit}`;
  });
  return [`找到 ${rows.length} 个匹配结果：`, ...lines, rows.length > 6 ? `另有 ${rows.length - 6} 个结果，请在忘无忧中查看。` : ""].filter(Boolean).join("\n");
}

export async function findHouseholdSpaceContents(query: string, limit = 50): Promise<HouseholdSpaceContents> {
  const normalized = query.trim().slice(0, 200);
  if (!normalized) return { matchedSpaces: [], resources: [] };

  const allSpaces = await db.select({
    id: spaces.id,
    parentId: spaces.parentId,
    name: spaces.name,
    pathLabel: spaces.pathLabel,
  }).from(spaces).where(and(
    eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(spaces.archivedAt),
  )).orderBy(asc(spaces.pathLabel));

  const normalizedLower = normalized.toLocaleLowerCase("zh-CN");
  const exactMatches = allSpaces.filter((space) =>
    space.name.toLocaleLowerCase("zh-CN") === normalizedLower
    || space.pathLabel.toLocaleLowerCase("zh-CN") === normalizedLower);
  const matchedSpaces = exactMatches.length > 0 ? exactMatches : allSpaces.filter((space) =>
    space.name.toLocaleLowerCase("zh-CN").includes(normalizedLower)
    || space.pathLabel.toLocaleLowerCase("zh-CN").includes(normalizedLower));

  if (matchedSpaces.length === 0) return { matchedSpaces: [], resources: [] };

  const includedSpaceIds = new Set(matchedSpaces.map((space) => space.id));
  let addedDescendant = true;
  while (addedDescendant) {
    addedDescendant = false;
    for (const space of allSpaces) {
      if (space.parentId && includedSpaceIds.has(space.parentId) && !includedSpaceIds.has(space.id)) {
        includedSpaceIds.add(space.id);
        addedDescendant = true;
      }
    }
  }

  const rows = await db.select({
    id: resources.id,
    name: resources.name,
    category: resources.category,
    quantity: resources.quantity,
    unit: resources.unit,
    state: resources.state,
    confidence: resources.confidence,
    lastConfirmedAt: resources.lastConfirmedAt,
    expiresAt: resources.expiresAt,
    spaceId: spaces.id,
    spaceName: spaces.name,
    pathLabel: spaces.pathLabel,
  }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
    eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resources.archivedAt),
    inArray(resources.currentSpaceId, [...includedSpaceIds]),
  )).orderBy(asc(resources.name)).limit(Math.min(Math.max(limit, 1), 100));

  return {
    matchedSpaces: matchedSpaces.map(({ id, name, pathLabel }) => ({ id, name, pathLabel })),
    resources: rows,
  };
}

export async function listHouseholdResourcesForQuestion(limit = 200): Promise<HouseholdResourceMatch[]> {
  return db.select({
    id: resources.id,
    name: resources.name,
    category: resources.category,
    quantity: resources.quantity,
    unit: resources.unit,
    state: resources.state,
    confidence: resources.confidence,
    lastConfirmedAt: resources.lastConfirmedAt,
    expiresAt: resources.expiresAt,
    spaceId: spaces.id,
    spaceName: spaces.name,
    pathLabel: spaces.pathLabel,
  }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
    eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    isNull(resources.archivedAt),
  )).orderBy(asc(resources.name)).limit(Math.min(Math.max(limit, 1), 500));
}

export function formatFeishuSpaceContents(query: string, result: HouseholdSpaceContents) {
  if (result.matchedSpaces.length === 0) {
    return `没有找到名为“${query}”的储物空间。可以换成首页显示的空间名称再问一次。`;
  }
  const location = result.matchedSpaces.length === 1
    ? result.matchedSpaces[0].pathLabel
    : `与“${query}”匹配的 ${result.matchedSpaces.length} 个空间`;
  if (result.resources.length === 0) return `${location}目前没有已确认的物品记录。`;

  const visible = result.resources.slice(0, 12);
  const lines = visible.map((row) => `• ${row.name}：${row.quantity} ${row.unit}`);
  return [
    `${location}里记录了 ${result.resources.length} 种物品：`,
    ...lines,
    result.resources.length > visible.length
      ? `另有 ${result.resources.length - visible.length} 种，请在忘无忧中查看。`
      : "",
  ].filter(Boolean).join("\n");
}
