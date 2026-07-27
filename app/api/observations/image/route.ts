import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { mediaAssets, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import {
  enqueueImageInventoryJob,
} from "@/lib/ai-jobs";
import {
  MAX_IMAGE_BYTES,
  MediaValidationError,
  removeStoredMedia,
  storeImageFile,
} from "@/lib/media";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof MediaValidationError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json({ error: "图片盘点暂时不可用" }, { status: 500 });
}

export async function POST(request: Request) {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "请使用 multipart/form-data 上传图片" }, { status: 400 });
  }

  const image = formData.get("image");
  if (!(image instanceof File)) {
    return NextResponse.json({ error: "请选择需要盘点的图片" }, { status: 400 });
  }
  if (image.size > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: "图片不能超过 10 MB" }, { status: 413 });
  }
  const contextValue = formData.get("context");
  const context = typeof contextValue === "string" ? contextValue.trim() : "";
  if (context.length > 500) {
    return NextResponse.json({ error: "位置或盘点说明不能超过 500 字" }, { status: 400 });
  }
  const targetSpaceValue = formData.get("targetSpaceId");
  let targetSpaceId: string | undefined;
  if (typeof targetSpaceValue === "string" && targetSpaceValue.trim()) {
    const parsedTargetSpaceId = z.string().uuid().safeParse(targetSpaceValue.trim());
    if (!parsedTargetSpaceId.success) {
      return NextResponse.json({ error: "盘点空间 ID 无效" }, { status: 400 });
    }
    const [targetSpace] = await db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(
        eq(spaces.id, parsedTargetSpaceId.data),
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      ))
      .limit(1);
    if (!targetSpace) {
      return NextResponse.json({ error: "盘点空间不存在或已归档" }, { status: 404 });
    }
    targetSpaceId = targetSpace.id;
  }

  let stored: Awaited<ReturnType<typeof storeImageFile>>;
  try {
    stored = await storeImageFile(image);
  } catch (error) {
    return errorResponse(error);
  }

  let asset: typeof mediaAssets.$inferSelect;
  try {
    [asset] = await db.insert(mediaAssets).values({
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      kind: "image",
      storageKey: stored.storageKey,
      originalFilename: stored.originalFilename,
      mimeType: stored.mimeType,
      byteSize: stored.byteSize,
      sha256: stored.sha256,
      metadata: { analysisStatus: "pending" },
    }).returning();
  } catch (error) {
    await removeStoredMedia(stored.storageKey);
    return errorResponse(error);
  }

  let job: Awaited<ReturnType<typeof enqueueImageInventoryJob>>["job"];
  try {
    ({ job } = await enqueueImageInventoryJob(asset.id, context || undefined, targetSpaceId));
  } catch (error) {
    await db.delete(mediaAssets).where(eq(mediaAssets.id, asset.id)).catch(() => undefined);
    await removeStoredMedia(stored.storageKey).catch(() => undefined);
    return errorResponse(error);
  }

  return NextResponse.json({
    asset: {
      id: asset.id,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: asset.sha256,
      url: `/api/media/${asset.id}`,
    },
    jobId: job.id,
    status: "pending",
    message: "图片已安全保存，AI 将在后台识别；候选会出现在任务页",
  }, { status: 202 });
}
