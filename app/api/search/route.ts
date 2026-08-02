import { NextResponse } from "next/server";
import { and, asc, eq, gt, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { scoreSearchFields } from "@/lib/fuzzy-search";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { apiError, validationError } from "@/lib/validation";

const querySchema = z.object({
  q: z.string().trim().min(1, "请输入搜索词").max(120),
  type: z.enum(["all", "resource", "space"]).default("all"),
  inStock: z.enum(["true", "false"]).default("false"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return validationError(parsed.error);
  try {
    const resourceResults = parsed.data.type === "space" ? [] : await db.select({
      id: resources.id,
      name: resources.name,
      brand: resources.brand,
      category: resources.category,
      quantity: resources.quantity,
      unit: resources.unit,
      state: resources.state,
      expiresAt: resources.expiresAt,
      notes: resources.notes,
      tags: resources.tags,
      spaceId: spaces.id,
      spaceName: spaces.name,
      pathLabel: spaces.pathLabel,
    }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(resources.archivedAt),
      parsed.data.inStock === "true" ? gt(resources.quantity, 0) : undefined,
      parsed.data.inStock === "true" ? ne(resources.state, "depleted") : undefined,
    )).orderBy(asc(resources.name));

    const spaceResults = parsed.data.type === "resource" ? [] : await db.select({
      id: spaces.id,
      name: spaces.name,
      kind: spaces.kind,
      pathLabel: spaces.pathLabel,
      parentId: spaces.parentId,
    }).from(spaces).where(and(
      eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(spaces.archivedAt),
    )).orderBy(asc(spaces.pathLabel));

    const allResults = [
      ...resourceResults.flatMap((row) => {
        const score = scoreSearchFields(parsed.data.q, [
          { value: row.name, weight: 0 },
          { value: row.brand, weight: 70 },
          { value: row.category, weight: 90 },
          ...(row.tags ?? []).map((tag) => ({ value: tag, weight: 110 })),
          { value: row.pathLabel, weight: 130 },
          { value: row.notes, weight: 160, fuzzy: false },
        ]);
        if (score == null) return [];
        return [{
          score,
          result: {
            type: "resource" as const,
            id: row.id,
            title: row.name,
            subtitle: [row.category, `${row.quantity}${row.unit}`].filter(Boolean).join(" · "),
            pathLabel: row.pathLabel,
            spaceId: row.spaceId,
            state: row.state,
            quantity: row.quantity,
            unit: row.unit,
            expiresAt: row.expiresAt,
          },
        }];
      }),
      ...spaceResults.flatMap((row) => {
        const score = scoreSearchFields(parsed.data.q, [
          { value: row.name, weight: 0 },
          { value: row.pathLabel, weight: 80 },
          { value: row.kind, weight: 120, fuzzy: false },
        ]);
        if (score == null) return [];
        return [{
          score,
          result: {
            type: "space" as const,
            id: row.id,
            title: row.name,
            subtitle: row.kind,
            pathLabel: row.pathLabel,
            parentId: row.parentId,
          },
        }];
      }),
    ].sort((left, right) => {
      return left.score - right.score
        || Number(left.result.type === "space") - Number(right.result.type === "space")
        || left.result.title.localeCompare(right.result.title, "zh-CN")
        || left.result.id.localeCompare(right.result.id);
    });
    const results = allResults.slice(0, parsed.data.limit).map(({ result }) => result);

    return NextResponse.json({ query: parsed.data.q, total: allResults.length, results });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "搜索暂不可用", 500);
  }
}
