import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  ACCESS_COOKIE_NAME,
  accessSessionMatches,
  isAccessProtectionEnabled,
  isApiPath,
  isPublicAccessPath,
  isSameOriginWrite,
} from "@/lib/security";

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function redirect(request: NextRequest, pathname: string): NextResponse {
  return noStore(NextResponse.redirect(new URL(pathname, request.url), 303));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname !== "/api/integrations/home-assistant/webhook" && !isSameOriginWrite(request)) {
    return noStore(NextResponse.json({ error: "拒绝跨来源写入请求" }, { status: 403 }));
  }

  if (!isAccessProtectionEnabled()) return NextResponse.next();

  const isAuthenticated = accessSessionMatches(request.cookies.get(ACCESS_COOKIE_NAME)?.value);

  if (pathname === "/login") {
    if (isAuthenticated) return redirect(request, "/");
    return NextResponse.next();
  }

  if (isPublicAccessPath(pathname)) return NextResponse.next();
  if (isAuthenticated) return NextResponse.next();

  if (isApiPath(pathname)) {
    return noStore(NextResponse.json({ error: "需要登录" }, { status: 401 }));
  }

  return redirect(request, "/login");
}

export const config = {
  matcher: "/:path*",
};
