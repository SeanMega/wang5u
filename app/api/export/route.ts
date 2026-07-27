import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  confirmationTasks,
  householdSettings,
  households,
  mediaAssets,
  observations,
  resourceBatches,
  resourceEvents,
  resources,
  spaces,
} from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";

export async function GET() {
  try {
    const [household, settings, spaceRows, resourceRows, batchRows, eventRows, observationRows, taskRows, mediaRows] = await Promise.all([
      db.select().from(households).where(eq(households.id, PHASE_ZERO_HOUSEHOLD_ID)).limit(1),
      db.select().from(householdSettings).where(eq(householdSettings.householdId, PHASE_ZERO_HOUSEHOLD_ID)).limit(1),
      db.select().from(spaces).where(eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(spaces.createdAt)),
      db.select().from(resources).where(eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(resources.createdAt)),
      db.select().from(resourceBatches).where(eq(resourceBatches.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(resourceBatches.createdAt)),
      db.select().from(resourceEvents).where(eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(resourceEvents.occurredAt)),
      db.select().from(observations).where(eq(observations.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(observations.createdAt)),
      db.select().from(confirmationTasks).where(eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID)).orderBy(asc(confirmationTasks.createdAt)),
      db.select().from(mediaAssets).where(and(eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID))).orderBy(asc(mediaAssets.createdAt)),
    ]);

    const exportedAt = new Date();
    const filename = `wangwuyou-${exportedAt.toISOString().slice(0, 10)}.json`;
    return NextResponse.json({
      format: "wangwuyou.household-export",
      version: 1,
      exportedAt: exportedAt.toISOString(),
      household: household[0] ?? null,
      settings: settings[0] ?? null,
      spaces: spaceRows,
      resources: resourceRows,
      resourceBatches: batchRows,
      events: eventRows,
      observations: observationRows,
      confirmationTasks: taskRows,
      mediaAssets: mediaRows.map(({ storageKey, ...asset }) => ({ ...asset, storedLocally: Boolean(storageKey) })),
    }, {
      headers: {
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "导出失败" }, { status: 500 });
  }
}
