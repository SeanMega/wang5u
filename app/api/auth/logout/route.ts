import { NextResponse } from "next/server";
import { ACCESS_COOKIE_NAME, expiredAccessCookieOptions, isSameOriginWrite } from "@/lib/security";

export async function POST(request: Request) {
  if (!isSameOriginWrite(request)) {
    return NextResponse.json({ error: "拒绝跨来源退出请求" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const response = new NextResponse(null, { status: 303, headers: { Location: "/login" } });
  response.cookies.set(ACCESS_COOKIE_NAME, "", expiredAccessCookieOptions());
  response.headers.set("Cache-Control", "no-store");
  return response;
}
