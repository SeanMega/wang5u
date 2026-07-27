import { NextResponse } from "next/server";
import { undoResourceEvent, UndoEventError } from "@/lib/undo-event";
import { apiError, idSchema, validationError } from "@/lib/validation";

type Context = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: Context) {
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return validationError(id.error);
  try {
    return NextResponse.json(await undoResourceEvent(id.data));
  } catch (error) {
    if (error instanceof UndoEventError) return apiError(error.message, error.status);
    return apiError(error instanceof Error ? error.message : "撤销事件失败", 500);
  }
}
