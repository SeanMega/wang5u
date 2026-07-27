import { and, eq, inArray } from "drizzle-orm";
import { notificationReads } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { getHouseholdInsights } from "@/lib/insights";

type HouseholdInsights = Awaited<ReturnType<typeof getHouseholdInsights>>;

function expiryDate(value: string | Date | null) {
  if (!value) return "unknown";
  return new Date(value).toISOString().slice(0, 10);
}

export function currentNotificationKeys(insights: HouseholdInsights): string[] {
  const keys = [
    ...insights.expiry.expired.map((item) => `expiry:expired:${item.id}:${expiryDate(item.expiresAt)}`),
    ...insights.expiry.within7Days.map((item) => `expiry:within7:${item.id}:${expiryDate(item.expiresAt)}`),
    ...insights.expiry.within30Days.map((item) => `expiry:within30:${item.id}:${expiryDate(item.expiresAt)}`),
    ...insights.lowStock.map((item) => `stock:low:${item.id}:${item.quantity}`),
    ...insights.declutter.map((item) => `declutter:${item.id}:${item.score}`),
    ...insights.storageSuggestions.map((item) => `storage:${item.id}`),
  ];
  return [...new Set(keys)].sort();
}

export async function getHouseholdNotificationStatus(
  now = new Date(),
  suppliedInsights?: HouseholdInsights,
) {
  const insights = suppliedInsights ?? await getHouseholdInsights(now);
  const keys = currentNotificationKeys(insights);
  if (keys.length === 0) {
    return { insights, keys, readKeys: [], unreadKeys: [], totalCount: 0, unreadCount: 0 };
  }
  const rows = await db.select({ key: notificationReads.notificationKey })
    .from(notificationReads)
    .where(and(
      eq(notificationReads.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      inArray(notificationReads.notificationKey, keys),
    ));
  const read = new Set(rows.map((row) => row.key));
  const unreadKeys = keys.filter((key) => !read.has(key));
  return {
    insights,
    keys,
    readKeys: [...read],
    unreadKeys,
    totalCount: keys.length,
    unreadCount: unreadKeys.length,
  };
}

export async function markCurrentHouseholdNotificationsRead(now = new Date()) {
  const status = await getHouseholdNotificationStatus(now);
  if (status.keys.length > 0) {
    await db.insert(notificationReads)
      .values(status.keys.map((notificationKey) => ({
        householdId: PHASE_ZERO_HOUSEHOLD_ID,
        notificationKey,
        readAt: now,
      })))
      .onConflictDoUpdate({
        target: [notificationReads.householdId, notificationReads.notificationKey],
        set: { readAt: now },
      });
  }
  return { ...status, readKeys: status.keys, unreadKeys: [], unreadCount: 0 };
}
