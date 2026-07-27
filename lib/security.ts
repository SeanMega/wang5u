import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const ACCESS_COOKIE_NAME = "wangwuyou_session";

const SESSION_PURPOSE = "wangwuyou-access-session-v1";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const PUBLIC_EXACT_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/logout",
  "/api/health",
  "/api/integrations/home-assistant/webhook",
  "/favicon.ico",
  "/login",
  "/manifest.webmanifest",
  "/offline.html",
  "/sw.js",
]);

const PUBLIC_PATH_PREFIXES = ["/_next/static/", "/_next/image/", "/_next/webpack-hmr", "/icons/"];

export function getConfiguredAccessToken(): string | null {
  const token = process.env.APP_ACCESS_TOKEN;
  return token && token.trim().length > 0 ? token : null;
}

export function isAccessProtectionEnabled(): boolean {
  return getConfiguredAccessToken() !== null;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function constantTimeEqual(left: string, right: string): boolean {
  return timingSafeEqual(sha256(left), sha256(right));
}

export function accessTokenMatches(candidate: string): boolean {
  const configured = getConfiguredAccessToken();
  return configured !== null && constantTimeEqual(candidate, configured);
}

export function deriveSessionValue(token: string): string {
  return createHmac("sha256", token).update(SESSION_PURPOSE, "utf8").digest("base64url");
}

export function accessSessionMatches(candidate: string | undefined): boolean {
  const configured = getConfiguredAccessToken();
  if (!configured || !candidate) return false;
  return constantTimeEqual(candidate, deriveSessionValue(configured));
}

export function accessCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function expiredAccessCookieOptions() {
  return {
    ...accessCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  };
}

export function isPublicAccessPath(pathname: string): boolean {
  return PUBLIC_EXACT_PATHS.has(pathname) || PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function isWriteMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

function addOrigin(origins: Set<string>, value: string | null | undefined): void {
  if (!value) return;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") origins.add(parsed.origin);
  } catch {
    // Invalid proxy or environment headers are not trusted as origins.
  }
}

export function trustedRequestOrigins(request: Request): Set<string> {
  const origins = new Set<string>();
  addOrigin(origins, process.env.APP_ORIGIN);
  for (const value of process.env.APP_ALLOWED_ORIGINS?.split(",") ?? []) {
    addOrigin(origins, value.trim());
  }

  // Development stays convenient without configuration. Production never
  // derives trust from Host/X-Forwarded-* because direct clients can forge
  // those headers unless every upstream proxy is tightly controlled.
  if (origins.size === 0 && process.env.NODE_ENV !== "production") {
    addOrigin(origins, request.url);
  }
  return origins;
}

export function isSameOriginWrite(request: Request): boolean {
  if (!isWriteMethod(request.method)) return true;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;

  const origin = request.headers.get("origin");
  if (!origin || origin === "null") return false;

  try {
    const normalizedOrigin = new URL(origin).origin;
    if (trustedRequestOrigins(request).has(normalizedOrigin)) return true;

    // Sec-Fetch-Site is a forbidden browser header. A browser only sends
    // "same-origin" when the page and API really share an origin, including
    // installations reached through a NAS reverse proxy whose public URL is
    // not visible inside the container. Non-browser clients and requests with
    // "none" still require an explicit configured origin.
    return fetchSite === "same-origin";
  } catch {
    return false;
  }
}
