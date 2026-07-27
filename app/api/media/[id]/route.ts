import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { mediaAssets } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { readStoredMedia, SUPPORTED_IMAGE_MIME_TYPES } from "@/lib/media";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const parsedId = z.string().uuid().safeParse((await params).id);
  if (!parsedId.success) {
    return NextResponse.json({ error: "无效的媒体 ID" }, { status: 400 });
  }

  const [asset] = await db.select().from(mediaAssets).where(and(
    eq(mediaAssets.id, parsedId.data),
    eq(mediaAssets.householdId, PHASE_ZERO_HOUSEHOLD_ID),
  )).limit(1);
  if (!asset) return NextResponse.json({ error: "媒体不存在" }, { status: 404 });
  if (!SUPPORTED_IMAGE_MIME_TYPES.includes(asset.mimeType as (typeof SUPPORTED_IMAGE_MIME_TYPES)[number])) {
    return NextResponse.json({ error: "不支持读取该媒体类型" }, { status: 415 });
  }

  try {
    const bytes = await readStoredMedia(asset.storageKey);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": asset.mimeType,
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `inline; filename="media-${asset.id}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return NextResponse.json({ error: "媒体文件已丢失" }, { status: 410 });
    }
    return NextResponse.json({ error: "媒体读取失败" }, { status: 500 });
  }
}
