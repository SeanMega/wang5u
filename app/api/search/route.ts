import { NextResponse } from "next/server";
import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { apiError, validationError } from "@/lib/validation";

const querySchema = z.object({
  q: z.string().trim().min(1, "请输入搜索词").max(120),
  type: z.enum(["all", "resource", "space"]).default("all"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return validationError(parsed.error);
  const escaped = parsed.data.q.replace(/[\\%_]/g, "\\$&");
  const pattern = `%${escaped}%`;
  try {
    const resourceResults = parsed.data.type === "space" ? [] : await db.select({
      id: resources.id,
      name: resources.name,
      category: resources.category,
      quantity: resources.quantity,
      unit: resources.unit,
      state: resources.state,
      expiresAt: resources.expiresAt,
      spaceId: spaces.id,
      spaceName: spaces.name,
      pathLabel: spaces.pathLabel,
    }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(resources.archivedAt),
      or(
        ilike(resources.name, pattern),
        ilike(resources.category, pattern),
        ilike(resources.notes, pattern),
        sql`${resources.tags}::text ILIKE ${pattern}`,
        ilike(spaces.pathLabel, pattern),
      ),
    )).orderBy(asc(resources.name)).limit(parsed.data.limit);

    const spaceResults = parsed.data.type === "resource" ? [] : await db.select({
      id: spaces.id,
      name: spaces.name,
      kind: spaces.kind,
      pathLabel: spaces.pathLabel,
      parentId: spaces.parentId,
    }).from(spaces).where(and(
      eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(spaces.archivedAt),
      or(ilike(spaces.name, pattern), ilike(spaces.pathLabel, pattern), ilike(spaces.kind, pattern)),
    )).orderBy(asc(spaces.pathLabel)).limit(parsed.data.limit);

    const normalizedQuery = parsed.data.q.toLocaleLowerCase("zh-CN");
    const results = [
      ...resourceResults.map((row) => ({
        type: "resource" as const,
        id: row.id,
        title: row.name,
        subtitle: [row.category, `${row.quantity}${row.unit}`].filter(Boolean).join(" · "),
        pathLabel: row.pathLabel,
        spaceId: row.spaceId,
        state: row.state,
        expiresAt: row.expiresAt,
      })),
      ...spaceResults.map((row) => ({
        type: "space" as const,
        id: row.id,
        title: row.name,
        subtitle: row.kind,
        pathLabel: row.pathLabel,
        parentId: row.parentId,
      })),
    ].sort((left, right) => {
      const leftName = left.title.toLocaleLowerCase("zh-CN");
      const rightName = right.title.toLocaleLowerCase("zh-CN");
      const leftRank = leftName === normalizedQuery ? 0 : leftName.startsWith(normalizedQuery) ? 1 : 2;
      const rightRank = rightName === normalizedQuery ? 0 : rightName.startsWith(normalizedQuery) ? 1 : 2;
      return leftRank - rightRank || left.title.localeCompare(right.title, "zh-CN");
    }).slice(0, parsed.data.limit);

    return NextResponse.json({ query: parsed.data.q, results });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "搜索暂不可用", 500);
  }
}
