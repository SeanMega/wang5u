import { NextResponse } from "next/server";
import { z } from "zod";
import { AiJobOperationError, retryAiJob } from "@/lib/ai-jobs";

export const runtime = "nodejs";

const jobIdSchema = z.string().uuid();

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!jobIdSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "无效的 AI 任务 ID" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const job = await retryAiJob(id);
    return NextResponse.json({
      job: {
        id: job.id,
        kind: job.jobKind,
        status: job.status,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        manualRetryCount: job.manualRetryCount,
        availableAt: job.availableAt,
        updatedAt: job.updatedAt,
      },
      message: "已加入重试队列",
    }, {
      status: 202,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AiJobOperationError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { error: "AI 任务暂时无法重试" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
