import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { resourceEvents, resources } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { isUndoableEventType } from "@/lib/resource-actions";
import { apiError, idSchema, validationError } from "@/lib/validation";

const querySchema = z.object({
  resourceId: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return validationError(parsed.error);

  try {
    let latestEventId: string | null = null;
    if (parsed.data.resourceId) {
      const [resource] = await db.select({ id: resources.id }).from(resources).where(and(
        eq(resources.id, parsed.data.resourceId),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      )).limit(1);
      if (!resource) return apiError("物品不存在", 404);
      const [latestEvent] = await db.select({ id: resourceEvents.id }).from(resourceEvents).where(and(
        eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        eq(resourceEvents.resourceId, resource.id),
      )).orderBy(desc(resourceEvents.createdAt)).limit(1);
      latestEventId = latestEvent?.id ?? null;
    }

    const conditions = [eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID)];
    if (parsed.data.resourceId) conditions.push(eq(resourceEvents.resourceId, parsed.data.resourceId));
    const rows = await db.select({
      event: resourceEvents,
      resource: { id: resources.id, name: resources.name },
    }).from(resourceEvents)
      .leftJoin(resources, and(
        eq(resourceEvents.resourceId, resources.id),
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      ))
      .where(and(...conditions))
      .orderBy(desc(resourceEvents.occurredAt), desc(resourceEvents.createdAt))
      .limit(parsed.data.limit + 1)
      .offset(parsed.data.offset);

    const hasMore = rows.length > parsed.data.limit;
    const page = rows.slice(0, parsed.data.limit);
    return NextResponse.json({
      events: page.map(({ event, resource }) => ({
        ...event,
        resource: resource?.id ? resource : null,
        canUndo: Boolean(
          parsed.data.resourceId
          && event.id === latestEventId
          && isUndoableEventType(event.eventType),
        ),
      })),
      pagination: {
        limit: parsed.data.limit,
        offset: parsed.data.offset,
        hasMore,
        nextOffset: hasMore ? parsed.data.offset + parsed.data.limit : null,
      },
    });
  } catch (error) {
    return apiError(error instanceof Error ? error.message : "读取事件历史失败", 500);
  }
}
