import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const textRequestSchema = z.object({
  type: z.literal("text"),
  text: z.string().trim().min(1).max(2_000),
}).strict();

const queryRequestSchema = z.object({
  type: z.literal("query"),
  mode: z.enum(["resource", "summary"]).default("resource"),
  query: z.string().trim().max(200).optional(),
}).strict();

export const homeAssistantWebhookRequestSchema = z.discriminatedUnion("type", [
  textRequestSchema,
  queryRequestSchema,
]).superRefine((request, context) => {
  if (request.type === "query" && request.mode === "resource" && !request.query) {
    context.addIssue({
      code: "custom",
      path: ["query"],
      message: "物品查询需要 query",
    });
  }
});

export type HomeAssistantWebhookRequest = z.infer<typeof homeAssistantWebhookRequestSchema>;

export const idempotencyKeySchema = z.string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, "幂等键只能包含字母、数字、点、下划线、冒号或连字符");

export function hashWebhookRequest(request: HomeAssistantWebhookRequest) {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

export function isHomeAssistantWebhookConfigured() {
  return Boolean(process.env.HOME_ASSISTANT_WEBHOOK_SECRET?.trim());
}

export function isHomeAssistantOutboundConfigured() {
  return Boolean(process.env.HOME_ASSISTANT_URL?.trim() && process.env.HOME_ASSISTANT_TOKEN?.trim());
}

export function readWebhookSecret(headers: Headers) {
  const direct = headers.get("x-ha-webhook-secret")?.trim();
  if (direct) return direct;
  const authorization = headers.get("authorization")?.trim();
  if (authorization?.toLowerCase().startsWith("bearer ")) return authorization.slice(7).trim();
  return "";
}

export function secretsMatch(provided: string, expected: string) {
  if (!provided || !expected) return false;
  const providedHash = createHash("sha256").update(provided).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedHash, expectedHash);
}

export type ReminderResource = {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  minStock: number;
  expiresAt: Date | null;
  pathLabel: string | null;
};

export function buildReminderSummary(
  resourceRows: ReminderResource[],
  pendingConfirmations: number,
  warningDays: number,
  now = new Date(),
  lowStockEnabled = true,
  timeZone = "Asia/Shanghai",
) {
  const dateKey = (value: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(value);
    const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  };
  const today = dateKey(now);
  const [year, month, day] = today.split("-").map(Number);
  const warningDate = new Date(Date.UTC(year, month - 1, day + warningDays));
  const deadline = `${warningDate.getUTCFullYear()}-${String(warningDate.getUTCMonth() + 1).padStart(2, "0")}-${String(warningDate.getUTCDate()).padStart(2, "0")}`;
  const expired = resourceRows.filter((row) => row.expiresAt && dateKey(row.expiresAt) < today);
  const expiringSoon = resourceRows.filter((row) => (
    row.expiresAt && dateKey(row.expiresAt) >= today && dateKey(row.expiresAt) <= deadline
  ));
  const lowStock = lowStockEnabled
    ? resourceRows.filter((row) => row.minStock > 0 && row.quantity <= row.minStock)
    : [];
  const serialize = (row: ReminderResource) => ({
    id: row.id,
    name: row.name,
    quantity: row.quantity,
    unit: row.unit,
    minStock: row.minStock,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    location: row.pathLabel,
  });

  return {
    kind: "summary" as const,
    generatedAt: now.toISOString(),
    warningDays,
    counts: {
      expired: expired.length,
      expiringSoon: expiringSoon.length,
      lowStock: lowStock.length,
      pendingConfirmations,
    },
    expired: expired.slice(0, 20).map(serialize),
    expiringSoon: expiringSoon.slice(0, 20).map(serialize),
    lowStock: lowStock.slice(0, 20).map(serialize),
  };
}

export type HomeAssistantConnectionStatus = "not_configured" | "not_checked" | "connected" | "unreachable";

export async function checkHomeAssistantConnection(performCheck: boolean) {
  const baseUrl = process.env.HOME_ASSISTANT_URL?.trim();
  const token = process.env.HOME_ASSISTANT_TOKEN?.trim();
  const configured = Boolean(baseUrl && token);
  if (!configured) return { configured: false, status: "not_configured" as const };
  if (!performCheck) return { configured: true, status: "not_checked" as const };

  try {
    const url = new URL(baseUrl as string);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { configured: true, status: "unreachable" as const };
    }
    const response = await fetch(new URL("/api/", url), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3_000),
      cache: "no-store",
    });
    return { configured: true, status: response.ok ? "connected" as const : "unreachable" as const };
  } catch {
    return { configured: true, status: "unreachable" as const };
  }
}
