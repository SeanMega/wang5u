import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NextRequest } from "next/server";
import { POST as login } from "../app/api/auth/login/route.ts";
import { POST as logout } from "../app/api/auth/logout/route.ts";
import { proxy } from "../proxy.ts";
import {
  ACCESS_COOKIE_NAME,
  accessCookieOptions,
  accessSessionMatches,
  accessTokenMatches,
  constantTimeEqual,
  deriveSessionValue,
  isPublicAccessPath,
  isSameOriginWrite,
} from "../lib/security.ts";

async function withAccessToken(value, callback) {
  const previous = process.env.APP_ACCESS_TOKEN;
  try {
    if (value === undefined) delete process.env.APP_ACCESS_TOKEN;
    else process.env.APP_ACCESS_TOKEN = value;
    await callback();
  } finally {
    if (previous === undefined) delete process.env.APP_ACCESS_TOKEN;
    else process.env.APP_ACCESS_TOKEN = previous;
  }
}

async function withOrigins(origin, additional, callback) {
  const previousOrigin = process.env.APP_ORIGIN;
  const previousAdditional = process.env.APP_ALLOWED_ORIGINS;
  try {
    if (origin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = origin;
    if (additional === undefined) delete process.env.APP_ALLOWED_ORIGINS;
    else process.env.APP_ALLOWED_ORIGINS = additional;
    await callback();
  } finally {
    if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previousOrigin;
    if (previousAdditional === undefined) delete process.env.APP_ALLOWED_ORIGINS;
    else process.env.APP_ALLOWED_ORIGINS = previousAdditional;
  }
}

test("access token comparison and derived session do not expose the original token", async () => {
  await withAccessToken("test-family-secret", () => {
    assert.equal(constantTimeEqual("same", "same"), true);
    assert.equal(constantTimeEqual("same", "different"), false);
    assert.equal(accessTokenMatches("test-family-secret"), true);
    assert.equal(accessTokenMatches("wrong"), false);

    const session = deriveSessionValue("test-family-secret");
    assert.notEqual(session, "test-family-secret");
    assert.equal(session.includes("test-family-secret"), false);
    assert.equal(accessSessionMatches(session), true);
    assert.equal(accessSessionMatches("wrong"), false);
  });
});

test("cookie policy is HttpOnly, strict same-site and Secure in production", () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    assert.deepEqual(accessCookieOptions(), {
      httpOnly: true,
      sameSite: "strict",
      secure: true,
      path: "/",
      maxAge: 2_592_000,
    });
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("write requests require a fixed configured origin and ignore forged proxy headers", async () => {
  await withOrigins("http://localhost:3100", "https://home.example.com", () => {
    const sameOrigin = new Request("http://localhost:3100/api/spaces", {
      method: "POST",
      headers: { origin: "http://localhost:3100" },
    });
    assert.equal(isSameOriginWrite(sameOrigin), true);

    const allowedProxyOrigin = new Request("http://app:3100/api/spaces", {
      method: "PATCH",
      headers: { origin: "https://home.example.com" },
    });
    assert.equal(isSameOriginWrite(allowedProxyOrigin), true);

    const nasSameOrigin = new Request("http://app:3100/api/spaces", {
      method: "POST",
      headers: {
        origin: "https://nas-family.example",
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(isSameOriginWrite(nasSameOrigin), true);

    const forged = new Request("http://localhost:3100/api/spaces", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
      },
    });
    assert.equal(isSameOriginWrite(forged), false);

    const crossOrigin = new Request("http://localhost:3100/api/spaces", {
      method: "DELETE",
      headers: { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(isSameOriginWrite(crossOrigin), false);
    assert.equal(isSameOriginWrite(new Request("http://localhost:3100/api/spaces", { method: "POST" })), false);
    assert.equal(isSameOriginWrite(new Request("http://localhost:3100/api/spaces")), true);
  });
});

test("public whitelist is minimal and includes health, PWA assets and exact HA webhook", () => {
  assert.equal(isPublicAccessPath("/api/health"), true);
  assert.equal(isPublicAccessPath("/api/integrations/home-assistant/webhook"), true);
  assert.equal(isPublicAccessPath("/api/integrations/home-assistant"), false);
  assert.equal(isPublicAccessPath("/api/integrations/home-assistant/webhook/extra"), false);
  assert.equal(isPublicAccessPath("/sw.js"), true);
  assert.equal(isPublicAccessPath("/icons/icon-192.png"), true);
  assert.equal(isPublicAccessPath("/_next/static/chunks/app.js"), true);
  assert.equal(isPublicAccessPath("/_next/data/private.json"), false);
  assert.equal(isPublicAccessPath("/api/spaces"), false);
  assert.equal(isPublicAccessPath("/floorplan/downstairs-all-lights.webp"), false);
});

test("proxy is login-free when disabled and protects pages and ordinary APIs when enabled", async () => {
  await withAccessToken(undefined, () => {
    const response = proxy(new NextRequest("http://localhost:3100/api/spaces"));
    assert.equal(response.headers.get("x-middleware-next"), "1");
  });

  await withAccessToken("test-family-secret", () => {
    const apiResponse = proxy(new NextRequest("http://localhost:3100/api/spaces"));
    assert.equal(apiResponse.status, 401);
    assert.deepEqual(apiResponse.headers.get("cache-control"), "no-store");

    const pageResponse = proxy(new NextRequest("http://localhost:3100/"));
    assert.equal(pageResponse.status, 303);
    assert.equal(pageResponse.headers.get("location"), "http://localhost:3100/login");

    const healthResponse = proxy(new NextRequest("http://localhost:3100/api/health"));
    assert.equal(healthResponse.headers.get("x-middleware-next"), "1");

    const session = deriveSessionValue("test-family-secret");
    const authenticated = proxy(new NextRequest("http://localhost:3100/api/spaces", {
      headers: { cookie: `${ACCESS_COOKIE_NAME}=${session}` },
    }));
    assert.equal(authenticated.headers.get("x-middleware-next"), "1");
  });
});

test("proxy rejects cross-origin writes but leaves the exact HA webhook to its own secret", async () => {
  await withAccessToken(undefined, () => {
    const blocked = proxy(new NextRequest("http://localhost:3100/api/spaces", {
      method: "POST",
      headers: { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
    }));
    assert.equal(blocked.status, 403);

    const webhook = proxy(new NextRequest("http://localhost:3100/api/integrations/home-assistant/webhook", {
      method: "POST",
      headers: { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
    }));
    assert.equal(webhook.headers.get("x-middleware-next"), "1");
  });
});

test("login and logout set and clear only the derived HttpOnly cookie", async () => {
  await withAccessToken("test-family-secret", async () => {
    const success = await login(new Request("http://localhost:3100/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://localhost:3100",
      },
      body: new URLSearchParams({ accessToken: "test-family-secret" }),
    }));
    assert.equal(success.status, 303);
    assert.equal(success.headers.get("location"), "/");
    const cookie = success.headers.get("set-cookie") ?? "";
    assert.match(cookie, new RegExp(`^${ACCESS_COOKIE_NAME}=`));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=strict/i);
    assert.equal(cookie.includes("test-family-secret"), false);
    assert.equal(await success.text(), "");

    const failure = await login(new Request("http://localhost:3100/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://localhost:3100",
      },
      body: new URLSearchParams({ accessToken: "wrong-secret" }),
    }));
    assert.equal(failure.status, 303);
    assert.equal(failure.headers.get("location"), "/login?error=1");
    assert.equal(failure.headers.has("set-cookie"), false);

    const cleared = await logout(new Request("http://localhost:3100/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3100" },
    }));
    assert.equal(cleared.status, 303);
    assert.equal(cleared.headers.get("location"), "/login");
    assert.match(cleared.headers.get("set-cookie") ?? "", /Max-Age=0/i);
  });
});

test("configuration and responses never expose the access token to client-side settings", async () => {
  const [environment, loginRoute, proxySource, configSource] = await Promise.all([
    readFile(".env.example", "utf8"),
    readFile("app/api/auth/login/route.ts", "utf8"),
    readFile("proxy.ts", "utf8"),
    readFile("next.config.ts", "utf8"),
  ]);
  assert.match(environment, /APP_ACCESS_TOKEN=/);
  assert.doesNotMatch(environment, /NEXT_PUBLIC_APP_ACCESS_TOKEN/);
  assert.doesNotMatch(`${loginRoute}\n${proxySource}`, /localStorage|console\.(?:log|error|warn)/);
  assert.match(configSource, /Content-Security-Policy/);
  assert.match(configSource, /frame-ancestors 'none'/);
  assert.match(configSource, /X-Content-Type-Options/);
});
