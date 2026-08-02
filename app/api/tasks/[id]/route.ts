import { NextResponse } from "next/server";
import { z } from "zod";
import {
  acceptConfirmationTask,
  rejectConfirmationTask,
  TaskApplicationError,
} from "@/lib/apply-observation";

const nullableDateEdit = (message: string) => z.union([
  z.string().trim().refine((value) => !Number.isNaN(Date.parse(value)), message),
  z.null(),
]).optional();

export const taskObservationEditsSchema = z.object({
  action: z.enum(["create", "move", "adjust_quantity", "add_quantity", "consume_quantity", "set_expiry"]).optional(),
  resourceId: z.string().uuid().optional(),
  resourceName: z.string().trim().min(1).max(200).optional(),
  brand: z.string().trim().min(1).max(120).nullable().optional(),
  sizeLabel: z.string().trim().min(1).max(120).nullable().optional(),
  quantity: z.number().int().min(0).max(1_000_000).optional(),
  quantityDelta: z.number().int().min(1).max(1_000_000).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  targetSpaceId: z.string().uuid().nullable().optional(),
  expiresAt: nullableDateEdit("无效的保质期"),
  producedAt: nullableDateEdit("无效的生产日期"),
  shelfLifeValue: z.number().int().min(1).max(10_000).nullable().optional(),
  shelfLifeUnit: z.enum(["day", "month", "year"]).nullable().optional(),
  storageCondition: z.string().trim().min(1).max(500).nullable().optional(),
  openedShelfLifeDays: z.number().int().min(1).max(10_000).nullable().optional(),
  rawDateText: z.string().trim().min(1).max(2_000).nullable().optional(),
  dateSource: z.enum([
    "explicit_expiry",
    "produced_plus_shelf_life",
    "ambiguous",
    "none",
  ]).nullable().optional(),
  acquiredAt: nullableDateEdit("无效的购入日期"),
  openedAt: nullableDateEdit("无效的开封日期"),
  batchLabel: z.string().trim().max(120).nullable().optional(),
}).strict();

const requestSchema = z.object({
  action: z.enum(["accept", "reject"]),
  edits: taskObservationEditsSchema.optional(),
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
