import { NextResponse } from "next/server";
import { getHouseholdInsights } from "@/lib/insights";

export async function GET() {
  try {
    return NextResponse.json(await getHouseholdInsights());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "洞察暂时不可用" },
      { status: 503 },
    );
  }
}
