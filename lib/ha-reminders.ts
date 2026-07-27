import { createHash } from "node:crypto";

export const DEFAULT_REMINDER_TIME = "09:00";
export const DEFAULT_REMINDER_TIME_ZONE = "Asia/Shanghai";
export const DEFAULT_REMINDER_TIMEOUT_MS = 8_000;

export type ReminderSchedule = {
  hour: number;
  minute: number;
  label: string;
};

export type ReminderSummaryItem = {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  minStock: number;
  expiresAt: string | null;
  location: string | null;
};

export type HomeAssistantReminderSummary = {
  kind: "summary";
  generatedAt: string;
  warningDays: number;
  counts: {
    expired: number;
    expiringSoon: number;
    lowStock: number;
    pendingConfirmations: number;
  };
  expired: ReminderSummaryItem[];
  expiringSoon: ReminderSummaryItem[];
  lowStock: ReminderSummaryItem[];
};

export type HomeAssistantReminderConfig = {
  enabled: boolean;
  configured: boolean;
  baseUrl: string | null;
  token: string | null;
  notifyService: string | null;
  schedule: ReminderSchedule;
  timeZone: string;
  timeoutMs: number;
};

export function parseReminderSchedule(value = process.env.HOME_ASSISTANT_REMINDER_TIME) {
  const input = value?.trim() || DEFAULT_REMINDER_TIME;
  const match = /^(?:[01]\d|2[0-3]):[0-5]\d$/.exec(input);
  if (!match) throw new Error("HOME_ASSISTANT_REMINDER_TIME 必须使用 24 小时制 HH:MM");
  const [hour, minute] = input.split(":").map(Number);
  return { hour, minute, label: input } satisfies ReminderSchedule;
}

export function parseReminderTimeZone(value = process.env.HOME_ASSISTANT_REMINDER_TIME_ZONE) {
  const input = value?.trim() || DEFAULT_REMINDER_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: input }).format(new Date(0));
  } catch {
    throw new Error("HOME_ASSISTANT_REMINDER_TIME_ZONE 不是有效的 IANA 时区");
  }
  return input;
}

export function parseReminderTimeout(value = process.env.HOME_ASSISTANT_REMINDER_TIMEOUT_MS) {
  if (!value?.trim()) return DEFAULT_REMINDER_TIMEOUT_MS;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1_000 && parsed <= 30_000
    ? parsed
    : DEFAULT_REMINDER_TIMEOUT_MS;
}

export function normalizeNotifyService(value: string | undefined) {
  const input = value?.trim().toLowerCase();
  if (!input) return null;
  const service = input.startsWith("notify.") ? input.slice("notify.".length) : input;
  if (!/^[a-z0-9_]+$/.test(service)) {
    throw new Error("HOME_ASSISTANT_NOTIFY_SERVICE 不是有效的 notify 服务名");
  }
  return service;
}

export function readHomeAssistantReminderConfig(): HomeAssistantReminderConfig {
  const enabled = process.env.HOME_ASSISTANT_REMINDER_ENABLED?.trim().toLowerCase() !== "false";
  const baseUrl = process.env.HOME_ASSISTANT_URL?.trim() || null;
  const token = process.env.HOME_ASSISTANT_TOKEN?.trim() || null;
  const notifyService = normalizeNotifyService(process.env.HOME_ASSISTANT_NOTIFY_SERVICE);
  return {
    enabled,
    configured: Boolean(baseUrl && token && notifyService),
    baseUrl,
    token,
    notifyService,
    schedule: parseReminderSchedule(),
    timeZone: parseReminderTimeZone(),
    timeoutMs: parseReminderTimeout(),
  };
}

export function publicHomeAssistantReminderConfig() {
  try {
    const config = readHomeAssistantReminderConfig();
    return {
      enabled: config.enabled,
      configured: config.configured,
      notifyServiceConfigured: Boolean(config.notifyService),
      schedule: config.schedule.label,
      timeZone: config.timeZone,
      valid: true,
    };
  } catch {
    return {
      enabled: false,
      configured: false,
      notifyServiceConfigured: Boolean(process.env.HOME_ASSISTANT_NOTIFY_SERVICE?.trim()),
      schedule: DEFAULT_REMINDER_TIME,
      timeZone: DEFAULT_REMINDER_TIME_ZONE,
      valid: false,
    };
  }
}

export function zonedDateAndTime(now: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(now)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

export function isReminderScheduleDue(
  now: Date,
  schedule: ReminderSchedule,
  timeZone: string,
  completedLocalDates: Iterable<string>,
) {
  const local = zonedDateAndTime(now, timeZone);
  const completed = new Set(completedLocalDates);
  const afterScheduledTime = local.hour > schedule.hour
    || (local.hour === schedule.hour && local.minute >= schedule.minute);
  return {
    localDate: local.date,
    due: afterScheduledTime && !completed.has(local.date),
  };
}

export function reminderHasItems(summary: HomeAssistantReminderSummary) {
  const counts = summary.counts;
  return counts.expired > 0
    || counts.expiringSoon > 0
    || counts.lowStock > 0
    || counts.pendingConfirmations > 0;
}

function stableItems(items: ReminderSummaryItem[]) {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    minStock: item.minStock,
    expiresAt: item.expiresAt,
    location: item.location,
  })).sort((left, right) => left.id.localeCompare(right.id));
}

export function reminderSummaryHash(summary: HomeAssistantReminderSummary) {
  const canonical = {
    warningDays: summary.warningDays,
    counts: summary.counts,
    expired: stableItems(summary.expired),
    expiringSoon: stableItems(summary.expiringSoon),
    lowStock: stableItems(summary.lowStock),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function reminderDeliveryKey(localDate: string, summaryHash: string) {
  return `${localDate}:${summaryHash}`;
}

export function hasReminderBeenDelivered(
  deliveries: Iterable<{ localDate: string; summaryHash: string }>,
  localDate: string,
  summaryHash: string,
) {
  const expected = reminderDeliveryKey(localDate, summaryHash);
  return [...deliveries].some((entry) => reminderDeliveryKey(entry.localDate, entry.summaryHash) === expected);
}

function itemLine(item: ReminderSummaryItem, includeExpiry: boolean) {
  const details = [
    item.location,
    includeExpiry && item.expiresAt ? item.expiresAt.slice(0, 10) : null,
    `${item.quantity}${item.unit}`,
  ].filter(Boolean).join(" · ");
  return `• ${item.name}${details ? `（${details}）` : ""}`;
}

function itemSection(title: string, items: ReminderSummaryItem[], includeExpiry: boolean) {
  if (items.length === 0) return [];
  const visible = items.slice(0, 5);
  return [
    title,
    ...visible.map((item) => itemLine(item, includeExpiry)),
    ...(items.length > visible.length ? [`• 另有 ${items.length - visible.length} 项，请在忘无忧中查看`] : []),
  ];
}

export function formatHomeAssistantReminder(summary: HomeAssistantReminderSummary) {
  const { counts } = summary;
  const lines = [
    `已过期 ${counts.expired} · ${summary.warningDays} 天内到期 ${counts.expiringSoon} · 低库存 ${counts.lowStock} · 待确认 ${counts.pendingConfirmations}`,
    ...itemSection("\n已过期", summary.expired, true),
    ...itemSection(`\n${summary.warningDays} 天内到期`, summary.expiringSoon, true),
    ...itemSection("\n低库存", summary.lowStock, false),
  ];
  if (counts.pendingConfirmations > 0) {
    lines.push(`\n还有 ${counts.pendingConfirmations} 条输入等待确认。`);
  }
  return {
    title: "忘无忧 · 家庭提醒",
    message: lines.join("\n").slice(0, 4_000),
  };
}

export function sanitizeReminderError(error: unknown) {
  const raw = error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "Home Assistant reminder failed";
  let redacted = raw
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/\b(api[_ -]?key|access[_ -]?token|token|authorization|password|secret)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&#\s]+/gi, "$1[REDACTED]")
    .replace(/:\/\/([^/\s:@]+):([^@/\s]+)@/g, "://[REDACTED]@");
  for (const environmentName of [
    "HOME_ASSISTANT_TOKEN",
    "HOME_ASSISTANT_WEBHOOK_SECRET",
    "DATABASE_URL",
    "APP_ACCESS_TOKEN",
  ] as const) {
    const secret = process.env[environmentName];
    if (secret) redacted = redacted.replaceAll(secret, "[REDACTED]");
  }
  return redacted.slice(0, 500) || "Home Assistant reminder failed";
}

export async function sendHomeAssistantReminder(
  summary: HomeAssistantReminderSummary,
  localDate: string,
  config = readHomeAssistantReminderConfig(),
  request: typeof fetch = fetch,
) {
  if (!config.configured || !config.baseUrl || !config.token || !config.notifyService) {
    throw new Error("Home Assistant 主动提醒尚未配置");
  }
  let baseUrl: URL;
  try {
    baseUrl = new URL(config.baseUrl);
  } catch {
    throw new Error("HOME_ASSISTANT_URL 不是有效地址");
  }
  if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
    throw new Error("HOME_ASSISTANT_URL 必须使用 HTTP 或 HTTPS");
  }
  const notification = formatHomeAssistantReminder(summary);
  const response = await request(new URL(`/api/services/notify/${config.notifyService}`, baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...notification,
      data: {
        tag: `wangwuyou-reminder-${localDate}`,
        group: "wangwuyou-reminders",
      },
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Home Assistant notify 调用失败（HTTP ${response.status}）`);
  }
}
