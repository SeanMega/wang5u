import { NextResponse } from "next/server";
import {
  ACCESS_COOKIE_NAME,
  accessCookieOptions,
  accessTokenMatches,
  deriveSessionValue,
  getConfiguredAccessToken,
  isSameOriginWrite,
} from "@/lib/security";

const MAX_LOGIN_BODY_BYTES = 4096;
const MAX_TOKEN_LENGTH = 512;

function redirectToLogin(request: Request, error = false): NextResponse {
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: error ? "/login?error=1" : "/login" },
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(request: Request) {
  if (!isSameOriginWrite(request)) {
    return NextResponse.json({ error: "拒绝跨来源登录请求" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const configured = getConfiguredAccessToken();
  if (!configured) {
    const response = new NextResponse(null, { status: 303, headers: { Location: "/" } });
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_LOGIN_BODY_BYTES) {
    return NextResponse.json({ error: "请求内容过大" }, { status: 413, headers: { "Cache-Control": "no-store" } });
  }

  let candidate = "";
  try {
    const form = await request.formData();
    const value = form.get("accessToken");
    candidate = typeof value === "string" ? value : "";
  } catch {
    return redirectToLogin(request, true);
  }

  const matches = accessTokenMatches(candidate);
  if (candidate.length > MAX_TOKEN_LENGTH || !matches) {
    return redirectToLogin(request, true);
  }

  const response = new NextResponse(null, { status: 303, headers: { Location: "/" } });
  response.cookies.set(ACCESS_COOKIE_NAME, deriveSessionValue(configured), accessCookieOptions());
  response.headers.set("Cache-Control", "no-store");
  return response;
}
