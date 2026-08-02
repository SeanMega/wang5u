import { NextResponse } from "next/server";
import { and, asc, count, desc, eq, isNull } from "drizzle-orm";
import { confirmationTasks, households, resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { isMiniMaxConfigured } from "@/lib/minimax";
import { countActiveAiJobs } from "@/lib/ai-jobs";
import { getHouseholdNotificationStatus } from "@/lib/notifications";
import { spaceTreeLevel } from "@/lib/space-hierarchy";

export async function GET() {
  try {
    const [household] = await db.select().from(households).where(eq(households.id, PHASE_ZERO_HOUSEHOLD_ID)).limit(1);
    const [allSpaceRows, directResourceCounts] = await Promise.all([
      db.select({
        id: spaces.id,
        parentId: spaces.parentId,
        name: spaces.name,
        kind: spaces.kind,
        pathLabel: spaces.pathLabel,
        floorKey: spaces.floorKey,
        mapX: spaces.mapX,
        mapY: spaces.mapY,
        createdAt: spaces.createdAt,
      }).from(spaces).where(and(
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )).orderBy(asc(spaces.createdAt)),
      db.select({ spaceId: resources.currentSpaceId, value: count() }).from(resources).where(and(
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(resources.archivedAt),
      )).groupBy(resources.currentSpaceId),
    ]);
    const spaceById = new Map(allSpaceRows.map((space) => [space.id, space]));
    const resourceCountBySpace = new Map<string, number>();
    for (const row of directResourceCounts) {
      if (!row.spaceId) continue;
      let currentSpaceId: string | null = row.spaceId;
      const visited = new Set<string>();
      while (currentSpaceId && !visited.has(currentSpaceId)) {
        visited.add(currentSpaceId);
        resourceCountBySpace.set(currentSpaceId, (resourceCountBySpace.get(currentSpaceId) ?? 0) + Number(row.value));
        currentSpaceId = spaceById.get(currentSpaceId)?.parentId ?? null;
      }
    }
    const spaceRows = allSpaceRows.filter((space) => space.parentId === null);

    const [{ value: totalResources }] = await db
      .select({ value: count() })
      .from(resources)
      .where(and(eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID), isNull(resources.archivedAt)));

    const [{ value: pendingConfirmations }] = await db
      .select({ value: count() })
      .from(confirmationTasks)
      .where(and(eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID), eq(confirmationTasks.status, "open")));

    const [notifications, pendingInputs] = await Promise.all([
      getHouseholdNotificationStatus(),
      countActiveAiJobs(),
    ]);

    const events = await db
      .select({
        id: resourceEvents.id,
        eventType: resourceEvents.eventType,
        resourceName: resources.name,
        occurredAt: resourceEvents.occurredAt,
        summary: resourceEvents.summary,
      })
      .from(resourceEvents)
      .leftJoin(resources, eq(resourceEvents.resourceId, resources.id))
      .where(eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID))
      .orderBy(desc(resourceEvents.occurredAt))
      .limit(6);

    return NextResponse.json({
      householdName: household?.name ?? "我的家",
      spaces: spaceRows.map((space) => ({
        id: space.id,
        name: space.name,
        kind: space.kind,
        resourceCount: resourceCountBySpace.get(space.id) ?? 0,
        needsAttention: 0,
      })),
      recentEvents: events,
      pendingConfirmations: Number(pendingConfirmations),
      pendingInputs,
      expiringSoon: notifications.insights.expiry.expired.length
        + notifications.insights.expiry.within7Days.length
        + notifications.insights.expiry.within30Days.length,
      notificationUnreadCount: notifications.unreadCount,
      totalResources: Number(totalResources),
      aiConfigured: isMiniMaxConfigured(),
      homeMap: {
        floors: [
          { key: "1f", label: "楼下 · 1F", imageUrl: "/floorplan/downstairs-all-lights.webp" },
          { key: "2f", label: "楼上 · 2F", imageUrl: "/floorplan/upstairs-all-lights.webp" },
        ],
        markers: allSpaceRows
          .filter((space) => (
            spaceTreeLevel(space, allSpaceRows) === "furniture"
            && space.floorKey
            && space.mapX !== null
            && space.mapY !== null
          ))
          .map((space) => ({
            id: space.id,
            parentId: space.parentId,
            name: space.name,
            kind: space.kind,
            pathLabel: space.pathLabel,
            floorKey: space.floorKey,
            mapX: space.mapX,
            mapY: space.mapY,
            resourceCount: resourceCountBySpace.get(space.id) ?? 0,
          })),
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "dashboard unavailable" }, { status: 503 });
  }
}
