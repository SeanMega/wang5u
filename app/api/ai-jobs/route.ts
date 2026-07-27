import { NextResponse } from "next/server";
import { z } from "zod";
import { listAiJobs } from "@/lib/ai-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  status: z.enum(["active", "failed", "all"]),
  limit: z.coerce.number().int().min(1).max(100),
}).strict();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsedQuery = querySchema.safeParse({
    status: url.searchParams.get("status") ?? "active",
    limit: url.searchParams.get("limit") ?? "50",
  });
  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: "status 只能是 active、failed 或 all，limit 必须是 1 到 100 之间的整数" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const jobs = await listAiJobs(parsedQuery.data.status, parsedQuery.data.limit);
    return NextResponse.json(
      { jobs },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "AI 任务列表暂时不可用" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
