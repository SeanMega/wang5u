import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { confirmationTasks, observations } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";

const statusSchema = z.enum(["open", "resolved", "dismissed", "all"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsedStatus = statusSchema.safeParse(url.searchParams.get("status") ?? "open");
  if (!parsedStatus.success) {
    return NextResponse.json({ error: "status 只能是 open、resolved、dismissed 或 all" }, { status: 400 });
  }

  try {
    const conditions = [eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID)];
    if (parsedStatus.data !== "all") conditions.push(eq(confirmationTasks.status, parsedStatus.data));

    const rows = await db
      .select({
        id: confirmationTasks.id,
        observationId: confirmationTasks.observationId,
        title: confirmationTasks.title,
        summary: confirmationTasks.summary,
        riskLevel: confirmationTasks.riskLevel,
        status: confirmationTasks.status,
        resolution: confirmationTasks.resolution,
        createdAt: confirmationTasks.createdAt,
        resolvedAt: confirmationTasks.resolvedAt,
        updatedAt: confirmationTasks.updatedAt,
        observation: {
          id: observations.id,
          rawText: observations.rawText,
          status: observations.status,
          extractedData: observations.extractedData,
        },
      })
      .from(confirmationTasks)
      .leftJoin(observations, eq(confirmationTasks.observationId, observations.id))
      .where(and(...conditions))
      .orderBy(
        sql`CASE ${confirmationTasks.riskLevel} WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END`,
        desc(confirmationTasks.createdAt),
      );

    return NextResponse.json({ tasks: rows });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "任务列表暂时不可用" },
      { status: 503 },
    );
  }
}
