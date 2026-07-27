import { NextResponse } from "next/server";
import { z } from "zod";
import { createTextObservation } from "@/lib/observation-service";

const requestSchema = z.object({ text: z.string().trim().min(1).max(2000) });

export async function POST(request: Request) {
  const parsedRequest = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsedRequest.success) return NextResponse.json({ error: "请输入需要记录的内容" }, { status: 400 });

  const result = await createTextObservation(parsedRequest.data.text);
  return NextResponse.json(result.body, { status: result.status });
}
