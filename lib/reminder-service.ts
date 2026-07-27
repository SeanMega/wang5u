import { and, count, desc, eq, isNull, or } from "drizzle-orm";
import {
  confirmationTasks,
  householdSettings,
  households,
  resourceEvents,
  resources,
  spaces,
} from "@/db/schema";
import { db } from "@/lib/db";
import { buildReminderSummary } from "@/lib/ha";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { effectiveExpirySnoozes } from "@/lib/resource-actions";

export async function getHouseholdReminderSummary(
  now = new Date(),
  overrides: { warningDays?: number; lowStockEnabled?: boolean } = {},
) {
  const [resourceRows, pendingRows, settingRows, expiryEvents, householdRows] = await Promise.all([
    db.select({
      id: resources.id,
      name: resources.name,
      quantity: resources.quantity,
      unit: resources.unit,
      minStock: resources.minStock,
      expiresAt: resources.expiresAt,
      pathLabel: spaces.pathLabel,
    }).from(resources).leftJoin(spaces, eq(resources.currentSpaceId, spaces.id)).where(and(
      eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      isNull(resources.archivedAt),
    )),
    db.select({ value: count() }).from(confirmationTasks).where(and(
      eq(confirmationTasks.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      eq(confirmationTasks.status, "open"),
    )),
    db.select({
      expiryWarningDays: householdSettings.expiryWarningDays,
      lowStockEnabled: householdSettings.lowStockEnabled,
    }).from(householdSettings).where(
      eq(householdSettings.householdId, PHASE_ZERO_HOUSEHOLD_ID),
    ).limit(1),
    db.select({
      id: resourceEvents.id,
      resourceId: resourceEvents.resourceId,
      eventType: resourceEvents.eventType,
      payload: resourceEvents.payload,
      occurredAt: resourceEvents.occurredAt,
      createdAt: resourceEvents.createdAt,
    }).from(resourceEvents).where(and(
      eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
      or(eq(resourceEvents.eventType, "expiry"), eq(resourceEvents.eventType, "undo")),
    )).orderBy(desc(resourceEvents.occurredAt), desc(resourceEvents.createdAt)),
    db.select({ timezone: households.timezone }).from(households).where(
      eq(households.id, PHASE_ZERO_HOUSEHOLD_ID),
    ).limit(1),
  ]);

  const snoozed = effectiveExpirySnoozes(expiryEvents, now);
  const reminderRows = resourceRows.map((resource) => (
    snoozed.has(resource.id) ? { ...resource, expiresAt: null } : resource
  ));

  return buildReminderSummary(
    reminderRows,
    Number(pendingRows[0]?.value ?? 0),
    overrides.warningDays ?? settingRows[0]?.expiryWarningDays ?? 7,
    now,
    overrides.lowStockEnabled ?? settingRows[0]?.lowStockEnabled ?? true,
    householdRows[0]?.timezone ?? "Asia/Shanghai",
  );
}

export async function isHomeAssistantIntegrationEnabled() {
  const rows = await db.select({ enabled: householdSettings.homeAssistantEnabled })
    .from(householdSettings)
    .where(eq(householdSettings.householdId, PHASE_ZERO_HOUSEHOLD_ID))
    .limit(1);
  return rows[0]?.enabled ?? false;
}
