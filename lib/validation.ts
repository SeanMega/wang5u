import { NextResponse } from "next/server";
import { z } from "zod";

export const idSchema = z.string().uuid("ID 格式无效");
export const shortTextSchema = z.string().trim().min(1, "不能为空").max(120, "最多 120 个字符");
export const optionalTextSchema = z.string().trim().max(2000, "最多 2000 个字符").nullable().optional();
export const nonNegativeIntegerSchema = z.number().int().min(0).max(2_000_000_000);
export const isoDateSchema = z.string().trim().refine(
  (value) => !Number.isNaN(Date.parse(value)),
  "日期格式无效",
).transform((value) => new Date(value));

const nullableDateSchema = z.union([isoDateSchema, z.null()]);
const nullableShortTextSchema = z.union([z.string().trim().max(120), z.null()]);
const floorKeySchema = z.enum(["1f", "2f"]);
const mapCoordinateSchema = z.number().int().min(0).max(10_000);

function validateFloorplanPlacement(
  value: { floorKey?: "1f" | "2f" | null; mapX?: number | null; mapY?: number | null },
  context: z.RefinementCtx,
) {
  const fields = [value.floorKey, value.mapX, value.mapY];
  const supplied = fields.filter((field) => field !== undefined);
  if (supplied.length === 0) return;
  if (supplied.length !== 3 || (supplied.some((field) => field === null) && !supplied.every((field) => field === null))) {
    context.addIssue({
      code: "custom",
      path: ["floorKey"],
      message: "楼层与地图坐标必须同时填写或同时清除",
    });
  }
}

export const optionalNullableDateSchema = nullableDateSchema.optional();

export const resourceBatchCreateSchema = z.object({
  quantity: z.number().int().min(1).max(2_000_000_000),
  unit: z.string().trim().min(1).max(20).optional(),
  label: nullableShortTextSchema.optional(),
  expiresAt: optionalNullableDateSchema,
  acquiredAt: optionalNullableDateSchema,
  openedAt: optionalNullableDateSchema,
  // Safe default: the first batch preserves any existing unbatched stock as a
  // separate "initial inventory" batch. Set this only when describing/replacing
  // the whole existing quantity rather than receiving additional stock.
  replaceUnbatchedQuantity: z.boolean().optional().default(false),
  note: z.string().trim().max(500).optional(),
}).strict();

export const resourceBatchUpdateSchema = z.object({
  quantity: nonNegativeIntegerSchema.optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  label: nullableShortTextSchema.optional(),
  expiresAt: optionalNullableDateSchema,
  acquiredAt: optionalNullableDateSchema,
  openedAt: optionalNullableDateSchema,
  note: z.string().trim().max(500).optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== "note"), "至少提供一个要修改的批次字段");

export const resourceBatchConsumeSchema = z.object({
  quantity: z.number().int().min(1).max(2_000_000_000),
  unit: z.string().trim().min(1).max(20).optional(),
  batchId: idSchema.optional(),
  strategy: z.enum(["fefo"]).optional().default("fefo"),
  usedAt: isoDateSchema.optional(),
  note: z.string().trim().max(500).optional(),
}).strict();

export const spaceCreateSchema = z.object({
  name: shortTextSchema,
  kind: z.string().trim().min(1).max(40).default("cabinet"),
  parentId: idSchema.nullable().optional().default(null),
  floorKey: floorKeySchema.nullable().optional().default(null),
  mapX: mapCoordinateSchema.nullable().optional().default(null),
  mapY: mapCoordinateSchema.nullable().optional().default(null),
}).strict().superRefine(validateFloorplanPlacement);

export const spaceUpdateSchema = z.object({
  name: shortTextSchema.optional(),
  kind: z.string().trim().min(1).max(40).optional(),
  parentId: idSchema.nullable().optional(),
  floorKey: floorKeySchema.nullable().optional(),
  mapX: mapCoordinateSchema.nullable().optional(),
  mapY: mapCoordinateSchema.nullable().optional(),
}).strict()
  .refine((value) => Object.keys(value).length > 0, "至少提供一个要修改的字段")
  .superRefine(validateFloorplanPlacement);

export const resourceCreateSchema = z.object({
  name: shortTextSchema,
  currentSpaceId: idSchema.nullable().optional().default(null),
  category: nullableShortTextSchema.optional(),
  quantity: nonNegativeIntegerSchema.optional().default(1),
  unit: z.string().trim().min(1).max(20).optional().default("件"),
  state: z.string().trim().min(1).max(40).optional().default("normal"),
  confidence: z.number().int().min(0).max(100).optional().default(100),
  expiresAt: nullableDateSchema.optional(),
  purchasePriceCents: nonNegativeIntegerSchema.nullable().optional(),
  estimatedValueCents: nonNegativeIntegerSchema.nullable().optional(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "货币代码应为 3 个字母").transform((value) => value.toUpperCase()).optional().default("CNY"),
  acquiredAt: nullableDateSchema.optional(),
  sizeLabel: nullableShortTextSchema.optional(),
  notes: optionalTextSchema,
  tags: z.array(z.string().trim().min(1).max(40)).max(20).transform((values) => [...new Set(values)]).optional().default([]),
  minStock: z.union([nonNegativeIntegerSchema, z.null()]).transform((value) => value ?? 0).optional().default(0),
}).strict();

export const resourceUpdateSchema = z.object({
  name: shortTextSchema.optional(),
  currentSpaceId: idSchema.nullable().optional(),
  category: nullableShortTextSchema.optional(),
  quantity: nonNegativeIntegerSchema.optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  state: z.string().trim().min(1).max(40).optional(),
  confidence: z.number().int().min(0).max(100).optional(),
  expiresAt: nullableDateSchema.optional(),
  purchasePriceCents: nonNegativeIntegerSchema.nullable().optional(),
  estimatedValueCents: nonNegativeIntegerSchema.nullable().optional(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "货币代码应为 3 个字母").transform((value) => value.toUpperCase()).optional(),
  acquiredAt: nullableDateSchema.optional(),
  sizeLabel: nullableShortTextSchema.optional(),
  notes: optionalTextSchema,
  tags: z.array(z.string().trim().min(1).max(40)).max(20).transform((values) => [...new Set(values)]).optional(),
  minStock: z.union([nonNegativeIntegerSchema, z.null()]).transform((value) => value ?? 0).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "至少提供一个要修改的字段");

export function validationError(error: z.ZodError) {
  return NextResponse.json({
    error: "输入内容有误",
    issues: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  }, { status: 400 });
}

export function apiError(error: string, status: 400 | 404 | 409 | 500 = 400) {
  return NextResponse.json({ error }, { status });
}

export async function parseJson<T extends z.ZodType>(request: Request, schema: T) {
  const body: unknown = await request.json().catch(() => null);
  return schema.safeParse(body);
}
