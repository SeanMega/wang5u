import { NextResponse } from "next/server";
import {
  getHouseholdNotificationStatus,
  markCurrentHouseholdNotificationsRead,
} from "@/lib/notifications";

export async function GET() {
  try {
    const status = await getHouseholdNotificationStatus();
    return NextResponse.json({
      totalCount: status.totalCount,
      unreadCount: status.unreadCount,
      unreadKeys: status.unreadKeys,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "提醒状态暂时不可用" },
      { status: 503 },
    );
  }
}

export async function POST() {
  try {
    const status = await markCurrentHouseholdNotificationsRead();
    return NextResponse.json({
      message: "当前提醒与建议已标为已阅",
      totalCount: status.totalCount,
      unreadCount: 0,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "无法更新已阅状态" },
      { status: 503 },
    );
  }
}
