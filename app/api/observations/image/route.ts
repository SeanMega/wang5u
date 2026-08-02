import { NextResponse } from "next/server";
import { and, eq, inArray, isNull } from "drizzle-orm";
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
import { storageCellSpaces } from "@/lib/observation-location";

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
    return NextResponse.json({ error: "请拍摄或选择商品正面照片" }, { status: 400 });
  }
  const dateImageValue = formData.get("dateImage");
  if (dateImageValue !== null && !(dateImageValue instanceof File)) {
    return NextResponse.json({ error: "日期特写图片无效" }, { status: 400 });
  }
  const dateImage = dateImageValue instanceof File && dateImageValue.size > 0 ? dateImageValue : null;
  const uploads = [
    { file: image, captureRole: "product_front" },
    ...(dateImage ? [{ file: dateImage, captureRole: "date_closeup" }] : []),
  ] as const;
  if (uploads.some(({ file }) => file.size > MAX_IMAGE_BYTES)) {
    return NextResponse.json({ error: "每张图片不能超过 10 MB" }, { status: 413 });
  }
  const contextValue = formData.get("context");
  const context = typeof contextValue === "string" ? contextValue.trim() : "";
  if (context.length > 500) {
    return NextResponse.json({ error: "位置或盘点说明不能超过 500 字" }, { status: 400 });
  }
  const targetSpaceValue = formData.get("targetSpaceId");
  if (typeof targetSpaceValue !== "string" || !targetSpaceValue.trim()) {
    return NextResponse.json({ error: "请选择物品实际存放的具体储物格" }, { status: 400 });
  }
  const parsedTargetSpaceId = z.string().uuid().safeParse(targetSpaceValue.trim());
  if (!parsedTargetSpaceId.success) {
    return NextResponse.json({ error: "盘点空间 ID 无效" }, { status: 400 });
  }
  const activeSpaces = await db
    .select({
      id: spaces.id,
      parentId: spaces.parentId,
      name: spaces.name,
      kind: spaces.kind,
      pathLabel: spaces.pathLabel,
    })
    .from(spaces)
    .where(and(
      eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(spaces.archivedAt),
    ));
  const targetSpace = storageCellSpaces(activeSpaces)
    .find((space) => space.id === parsedTargetSpaceId.data);
  if (!targetSpace) {
    return NextResponse.json({ error: "请选择房间和家具下面的具体储物格" }, { status: 422 });
  }
  const targetSpaceId = targetSpace.id;

  const createdAssets: Array<{
    asset: typeof mediaAssets.$inferSelect;
    stored: Awaited<ReturnType<typeof storeImageFile>>;
  }> = [];
  try {
    for (const upload of uploads) {
      const stored = await storeImageFile(upload.file);
      try {
        const [asset] = await db.insert(mediaAssets).values({
          householdId: PHASE_ZERO_HOUSEHOLD_ID,
          kind: "image",
          storageKey: stored.storageKey,
          originalFilename: stored.originalFilename,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          sha256: stored.sha256,
          metadata: { analysisStatus: "pending", captureRole: upload.captureRole },
        }).returning();
        createdAssets.push({ asset, stored });
      } catch (error) {
        await removeStoredMedia(stored.storageKey).catch(() => undefined);
        throw error;
      }
    }
  } catch (error) {
    if (createdAssets.length > 0) {
      await db.delete(mediaAssets)
        .where(inArray(mediaAssets.id, createdAssets.map(({ asset }) => asset.id)))
        .catch(() => undefined);
      await Promise.all(createdAssets.map(({ stored }) => removeStoredMedia(stored.storageKey).catch(() => undefined)));
    }
    return errorResponse(error);
  }

  const primaryAsset = createdAssets[0]!.asset;
  const dateAsset = createdAssets[1]?.asset;

  let job: Awaited<ReturnType<typeof enqueueImageInventoryJob>>["job"];
  try {
    ({ job } = await enqueueImageInventoryJob(
      primaryAsset.id,
      context || undefined,
      targetSpaceId,
      dateAsset?.id,
    ));
  } catch (error) {
    await db.delete(mediaAssets)
      .where(inArray(mediaAssets.id, createdAssets.map(({ asset }) => asset.id)))
      .catch(() => undefined);
    await Promise.all(createdAssets.map(({ stored }) => removeStoredMedia(stored.storageKey).catch(() => undefined)));
    return errorResponse(error);
  }

  return NextResponse.json({
    asset: {
      id: primaryAsset.id,
      mimeType: primaryAsset.mimeType,
      byteSize: primaryAsset.byteSize,
      sha256: primaryAsset.sha256,
      url: `/api/media/${primaryAsset.id}`,
    },
    assets: createdAssets.map(({ asset }) => ({
      id: asset.id,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: asset.sha256,
      captureRole: asset.id === primaryAsset.id ? "product_front" : "date_closeup",
      url: `/api/media/${asset.id}`,
    })),
    jobId: job.id,
    status: "pending",
    message: "照片已安全保存，AI 会识别物品与日期；结果将在待办中确认",
  }, { status: 202 });
}
