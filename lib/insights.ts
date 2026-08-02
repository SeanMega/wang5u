import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import { resourceEvents, resources, spaces } from "@/db/schema";
import { db } from "@/lib/db";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";
import { effectiveExpirySnoozes } from "@/lib/resource-actions";
import { classifyExpiryWindow, daysUntilExpiry } from "@/lib/expiry-window";
import {
  insightStorageCellById,
  isStoredInRefrigerator,
  mostCommonStorageCell,
  preferredGeneralStorageCell,
  preferredRefrigeratorCell,
} from "@/lib/insight-storage-targets";

const DAY_MS = 24 * 60 * 60 * 1_000;

function ageInDays(date: Date | null, now: Date) {
  return date ? Math.floor((now.getTime() - date.getTime()) / DAY_MS) : null;
}

function includesAny(value: string | null | undefined, words: string[]) {
  const normalized = value?.toLocaleLowerCase() ?? "";
  return words.some((word) => normalized.includes(word.toLocaleLowerCase()));
}

function normalizedResourceName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
}

export async function getHouseholdInsights(now = new Date()) {
  const [resourceRows, spaceRows, expiryReminderEvents] = await Promise.all([
    db
      .select()
      .from(resources)
      .where(and(
        eq(resources.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(resources.archivedAt),
      ))
      .orderBy(asc(resources.name)),
    db
      .select()
      .from(spaces)
      .where(and(
        eq(spaces.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        isNull(spaces.archivedAt),
      )),
    db
      .select({
        id: resourceEvents.id,
        resourceId: resourceEvents.resourceId,
        eventType: resourceEvents.eventType,
        payload: resourceEvents.payload,
        occurredAt: resourceEvents.occurredAt,
        createdAt: resourceEvents.createdAt,
      })
      .from(resourceEvents)
      .where(and(
        eq(resourceEvents.householdId, PHASE_ZERO_HOUSEHOLD_ID),
        or(eq(resourceEvents.eventType, "expiry"), eq(resourceEvents.eventType, "undo")),
      ))
      .orderBy(desc(resourceEvents.occurredAt), desc(resourceEvents.createdAt)),
  ]);

  const spaceById = new Map(spaceRows.map((space) => [space.id, space]));
  const activeExpirySnoozes = effectiveExpirySnoozes(expiryReminderEvents, now);
  const currencyValues = new Map<string, { valueCents: number; count: number }>();
  let pricedResourceCount = 0;

  for (const resource of resourceRows) {
    if (resource.estimatedValueCents === null) continue;
    const currency = resource.currency || "CNY";
    const aggregateValue = resource.estimatedValueCents * resource.quantity;
    const previous = currencyValues.get(currency) ?? { valueCents: 0, count: 0 };
    previous.valueCents += aggregateValue;
    previous.count += 1;
    currencyValues.set(currency, previous);
    pricedResourceCount += 1;
  }

  const currency = [...currencyValues.entries()]
    .sort((left, right) => right[1].count - left[1].count || right[1].valueCents - left[1].valueCents)[0]?.[0]
    ?? "CNY";
  const totalEstimatedValueCents = currencyValues.get(currency)?.valueCents ?? 0;
  const categoryValues = new Map<string, { valueCents: number; count: number }>();
  for (const resource of resourceRows) {
    if (resource.estimatedValueCents === null || (resource.currency || "CNY") !== currency) continue;
    const category = resource.category?.trim() || "未分类";
    const previous = categoryValues.get(category) ?? { valueCents: 0, count: 0 };
    previous.valueCents += resource.estimatedValueCents * resource.quantity;
    previous.count += 1;
    categoryValues.set(category, previous);
  }
  const toExpiryItem = (resource: typeof resources.$inferSelect) => {
    const days = daysUntilExpiry(resource.expiresAt!, now);
    const isExpired = resource.expiresAt!.getTime() < now.getTime();
    return {
      ...resource,
      expiresAt: resource.expiresAt!.toISOString(),
      daysUntilExpiry: days,
      spaceId: resource.currentSpaceId,
      spaceName: resource.currentSpaceId ? spaceById.get(resource.currentSpaceId)?.pathLabel ?? null : null,
      pathLabel: resource.currentSpaceId ? spaceById.get(resource.currentSpaceId)?.pathLabel ?? null : null,
      reason: isExpired
        ? `已过期 ${Math.max(0, Math.abs(days))} 天`
        : `距到期还有 ${days} 天`,
    };
  };

  const allExpiringResources = resourceRows
    .filter((resource) => resource.expiresAt !== null && !activeExpirySnoozes.has(resource.id))
    .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime());
  // Multiple purchases of the same household item may still exist as legacy
  // resource rows. Show only the most urgent expiry state for that name; once
  // it is handled, the next batch/resource naturally becomes visible.
  const seenExpiryNames = new Set<string>();
  const expiringResources = allExpiringResources.filter((resource) => {
    const key = normalizedResourceName(resource.name);
    if (seenExpiryNames.has(key)) return false;
    seenExpiryNames.add(key);
    return true;
  });
  const expired = expiringResources
    .filter((resource) => classifyExpiryWindow(resource.expiresAt!, now) === "expired")
    .map(toExpiryItem);
  const within7Days = expiringResources
    .filter((resource) => classifyExpiryWindow(resource.expiresAt!, now) === "within7")
    .map(toExpiryItem);
  const within30Days = expiringResources
    .filter((resource) => classifyExpiryWindow(resource.expiresAt!, now) === "within30")
    .map(toExpiryItem);

  const lowStock = resourceRows
    .filter((resource) => resource.minStock > 0 && resource.quantity <= resource.minStock)
    .map((resource) => ({
      ...resource,
      suggestedPurchaseQuantity: Math.max(resource.minStock - resource.quantity, 1),
      spaceId: resource.currentSpaceId,
      spaceName: resource.currentSpaceId ? spaceById.get(resource.currentSpaceId)?.pathLabel ?? null : null,
      pathLabel: resource.currentSpaceId ? spaceById.get(resource.currentSpaceId)?.pathLabel ?? null : null,
      reason: resource.quantity < resource.minStock
        ? `库存低于最低储备 ${resource.minStock}${resource.unit}`
        : `库存已到达最低储备线 ${resource.minStock}${resource.unit}`,
    }));

  const declutter = resourceRows.flatMap((resource) => {
    const factorDetails: Array<{ key: string; label: string; weight: number; value: number | string | null }> = [];
    const daysSinceLastUse = ageInDays(resource.lastUsedAt, now);
    const ownedDays = ageInDays(resource.acquiredAt ?? resource.createdAt, now) ?? 0;

    if (daysSinceLastUse !== null && daysSinceLastUse >= 365) {
      factorDetails.push({ key: "unused_365", label: `已 ${daysSinceLastUse} 天未使用`, weight: 45, value: daysSinceLastUse });
    } else if (daysSinceLastUse !== null && daysSinceLastUse >= 180) {
      factorDetails.push({ key: "unused_180", label: `已 ${daysSinceLastUse} 天未使用`, weight: 30, value: daysSinceLastUse });
    } else if (resource.lastUsedAt === null && ownedDays >= 180) {
      factorDetails.push({ key: "never_used", label: "长期持有但没有使用记录", weight: 35, value: null });
    }

    if (resource.useCount === 0) {
      factorDetails.push({ key: "zero_use_count", label: "使用次数为 0", weight: 25, value: 0 });
    } else if (resource.useCount <= 2 && ownedDays >= 180) {
      factorDetails.push({ key: "low_use_count", label: `仅记录 ${resource.useCount} 次使用`, weight: 15, value: resource.useCount });
    }
    if (ownedDays >= 730) factorDetails.push({ key: "owned_2y", label: `已持有约 ${Math.floor(ownedDays / 365)} 年`, weight: 10, value: ownedDays });
    if (resource.quantity > 1) factorDetails.push({ key: "duplicate", label: `同类物品有 ${resource.quantity}${resource.unit}`, weight: 10, value: resource.quantity });
    if (resource.state === "damaged") factorDetails.push({ key: "damaged", label: "物品状态为已损坏", weight: 40, value: resource.state });

    const score = Math.min(100, factorDetails.reduce((sum, factor) => sum + factor.weight, 0));
    if (score < 40 || factorDetails.length < 2) return [];
    const estimatedValueCents = resource.estimatedValueCents;
    const recommendation = resource.state === "damaged"
      ? "recycle"
      : estimatedValueCents !== null && estimatedValueCents >= 10_000
        ? "sell"
        : "donate";
    const recommendationLabel = recommendation === "sell" ? "出售" : recommendation === "recycle" ? "回收处理" : "赠送/捐赠";

    return [{
      id: resource.id,
      name: resource.name,
      score,
      recommendation,
      estimatedValueCents,
      currency: resource.currency || currency,
      factors: factorDetails.map((factor) => factor.label),
      factorDetails,
      reason: `${factorDetails.map((factor) => factor.label).join("；")}，建议优先${recommendationLabel}。`,
    }];
  }).sort((a, b) => b.score - a.score);

  const storageSuggestions: Array<{
    id: string;
    type: "unlocated" | "expiry_storage" | "category_consolidation" | "bulky_low_use";
    title: string;
    reason: string;
    factors: string[];
    resourceIds: string[];
    targetSpaceId: string | null;
    targetSpaceName: string | null;
  }> = [];

  const fridgeTarget = preferredRefrigeratorCell(spaceRows);
  const generalStorageTarget = preferredGeneralStorageCell(spaceRows);

  for (const resource of resourceRows.filter((item) => item.currentSpaceId === null)) {
    const foodLike = includesAny(`${resource.category} ${resource.name}`, ["食品", "饮料", "牛奶", "蔬菜", "水果"]);
    const target = foodLike ? fridgeTarget : generalStorageTarget;
    storageSuggestions.push({
      id: `unlocated:${resource.id}`,
      type: "unlocated",
      title: `为“${resource.name}”选择固定位置`,
      reason: "该物品尚未绑定储物空间，固定位置可降低寻找成本。",
      factors: ["当前位置为空", foodLike ? "食品类建议优先冷藏" : "建议归入通用储物空间"],
      resourceIds: [resource.id],
      targetSpaceId: target?.id ?? null,
      targetSpaceName: target?.pathLabel ?? null,
    });
  }

  if (fridgeTarget) {
    for (const resource of expiringResources.filter((item) => {
      const days = daysUntilExpiry(item.expiresAt!, now);
      return days >= 0 && days <= 30 && !isStoredInRefrigerator(item.currentSpaceId, spaceRows)
        && includesAny(`${item.category} ${item.name}`, ["食品", "饮料", "牛奶", "蔬菜", "水果"]);
    })) {
      storageSuggestions.push({
        id: `expiry:${resource.id}`,
        type: "expiry_storage",
        title: `将“${resource.name}”放入${fridgeTarget.name}`,
        reason: `该物品 ${daysUntilExpiry(resource.expiresAt!, now)} 天内到期，当前不在冰箱。`,
        factors: ["30 天内到期", "食品/饮料类", "当前不在冰箱"],
        resourceIds: [resource.id],
        targetSpaceId: fridgeTarget.id,
        targetSpaceName: fridgeTarget.pathLabel,
      });
    }
  }

  const byCategory = new Map<string, typeof resourceRows>();
  for (const resource of resourceRows) {
    if (!resource.category || !resource.currentSpaceId) continue;
    const group = byCategory.get(resource.category) ?? [];
    group.push(resource);
    byCategory.set(resource.category, group);
  }
  for (const [category, group] of byCategory) {
    const counts = new Map<string, number>();
    for (const resource of group) counts.set(resource.currentSpaceId!, (counts.get(resource.currentSpaceId!) ?? 0) + 1);
    if (counts.size < 3) continue;
    const target = mostCommonStorageCell(counts, spaceRows);
    storageSuggestions.push({
      id: `category:${category}`,
      type: "category_consolidation",
      title: `集中收纳“${category}”类物品`,
      reason: `该类物品分散在 ${counts.size} 个空间，建议以${target?.name ?? "一个固定空间"}为主存放。`,
      factors: [`物品数 ${group.length}`, `分散空间数 ${counts.size}`, "按类别就近集中"],
      resourceIds: group.map((resource) => resource.id),
      targetSpaceId: target?.id ?? null,
      targetSpaceName: target?.pathLabel ?? null,
    });
  }

  for (const resource of resourceRows.filter((item) => (
    item.sizeLabel
    && item.useCount <= 2
    && generalStorageTarget
    && item.currentSpaceId !== generalStorageTarget.id
  ))) {
    storageSuggestions.push({
      id: `bulky:${resource.id}`,
      type: "bulky_low_use",
      title: `调整“${resource.name}”的收纳位置`,
      reason: `该物品体积标注为“${resource.sizeLabel}”且使用频率低，可让出高频储物位。`,
      factors: [`体积：${resource.sizeLabel}`, `使用次数：${resource.useCount}`, "低频大件适合次要储物位"],
      resourceIds: [resource.id],
      targetSpaceId: generalStorageTarget!.id,
      targetSpaceName: generalStorageTarget!.pathLabel,
    });
  }

  const safeStorageSuggestions = storageSuggestions.map((suggestion) => {
    const target = insightStorageCellById(suggestion.targetSpaceId, spaceRows);
    return {
      ...suggestion,
      targetSpaceId: target?.id ?? null,
      targetSpaceName: target?.pathLabel ?? null,
    };
  });

  return {
    generatedAt: now.toISOString(),
    value: {
      totalEstimatedValueCents,
      currency,
      byCurrency: [...currencyValues.entries()]
        .map(([code, values]) => ({ currency: code, ...values }))
        .sort((left, right) => right.valueCents - left.valueCents),
      pricedResourceCount,
      totalResourceCount: resourceRows.length,
      coveragePercent: resourceRows.length === 0 ? 0 : Math.round((pricedResourceCount / resourceRows.length) * 100),
      valuationBasis: "estimated unit value × quantity",
      byCategory: [...categoryValues.entries()]
        .map(([category, values]) => ({ category, ...values }))
        .sort((a, b) => b.valueCents - a.valueCents),
    },
    expiry: { expired, within7Days, within30Days },
    lowStock,
    declutter,
    storageSuggestions: safeStorageSuggestions,
  };
}
