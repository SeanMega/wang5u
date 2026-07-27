import { NextResponse } from "next/server";
import { z } from "zod";
import {
  acceptConfirmationTask,
  rejectConfirmationTask,
  TaskApplicationError,
} from "@/lib/apply-observation";

const editsSchema = z.object({
  resourceId: z.string().uuid().optional(),
  resourceName: z.string().trim().min(1).max(200).optional(),
  quantity: z.number().int().min(0).max(1_000_000).optional(),
  quantityDelta: z.number().int().min(1).max(1_000_000).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  targetSpaceId: z.string().uuid().nullable().optional(),
  expiresAt: z.union([
    z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), "无效的保质期"),
    z.null(),
  ]).optional(),
  acquiredAt: z.union([
    z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), "无效的购入日期"),
    z.null(),
  ]).optional(),
  openedAt: z.union([
    z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), "无效的开封日期"),
    z.null(),
  ]).optional(),
  batchLabel: z.string().trim().max(120).nullable().optional(),
}).strict();

const requestSchema = z.object({
  action: z.enum(["accept", "reject"]),
  edits: editsSchema.optional(),
}).strict();

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "无效的任务 ID" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "请求参数无效", details: z.treeifyError(parsed.error) },
      { status: 400 },
    );
  }

  try {
    const result = parsed.data.action === "accept"
      ? await acceptConfirmationTask(id, parsed.data.edits)
      : await rejectConfirmationTask(id);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof TaskApplicationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "任务处理失败" },
      { status: 500 },
    );
  }
}
