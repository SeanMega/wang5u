import { calculateExpiryDate } from "@/lib/food-date";
import type { ImageInventoryResult, ParsedObservation } from "@/lib/minimax";

export type ImageCandidateResource = {
  id: string;
  name: string;
  currentSpaceId: string | null;
  unit: string;
  brand: string | null;
  sizeLabel: string | null;
};

function normalizedLabel(value: string | null | undefined) {
  return value?.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN") ?? "";
}

function metadataCompatible(
  candidate: ImageInventoryResult["candidates"][number],
  resource: ImageCandidateResource,
) {
  const candidateBrand = normalizedLabel(candidate.brand);
  const resourceBrand = normalizedLabel(resource.brand);
  if (candidateBrand && resourceBrand && candidateBrand !== resourceBrand) return false;
  const candidateSize = normalizedLabel(candidate.sizeLabel);
  const resourceSize = normalizedLabel(resource.sizeLabel);
  return !(candidateSize && resourceSize && candidateSize !== resourceSize);
}

export function uniquelyMatchingImageResource(
  candidate: ImageInventoryResult["candidates"][number],
  currentResources: ImageCandidateResource[],
  targetSpaceId?: string,
) {
  const candidateName = normalizedLabel(candidate.resourceName);
  const matches = currentResources.filter((resource) => (
    normalizedLabel(resource.name) === candidateName
    && metadataCompatible(candidate, resource)
    && (!targetSpaceId || resource.currentSpaceId === targetSpaceId)
  ));
  return matches.length === 1 ? matches[0] : null;
}

export function prepareImageInventoryCandidate(
  candidate: ImageInventoryResult["candidates"][number],
  currentResources: ImageCandidateResource[],
  targetSpaceId?: string,
): ParsedObservation {
  let expiresAt = candidate.expiresAt;
  let dateSource = candidate.dateSource;
  let explanation = candidate.explanation;

  if (
    !expiresAt
    && candidate.producedAt
    && candidate.shelfLifeValue
    && candidate.shelfLifeUnit
    && candidate.dateSource === "produced_plus_shelf_life"
  ) {
    const calculated = calculateExpiryDate(
      candidate.producedAt.slice(0, 10),
      candidate.shelfLifeValue,
      candidate.shelfLifeUnit,
    );
    if (calculated) {
      expiresAt = calculated.toISOString();
      dateSource = "produced_plus_shelf_life";
      explanation = `${explanation}；到期日由程序根据生产日期和包装标示保质期计算，请核对。`;
    }
  } else if (expiresAt && !dateSource) {
    dateSource = "explicit_expiry";
  }

  const existing = uniquelyMatchingImageResource(candidate, currentResources, targetSpaceId);
  if (existing) {
    return {
      ...candidate,
      action: "add_quantity",
      resourceId: existing.id,
      targetSpaceId,
      quantity: null,
      quantityDelta: candidate.quantity ?? 1,
      unit: candidate.unit ?? existing.unit,
      expiresAt,
      dateSource,
      confidence: Math.min(candidate.confidence, 0.95),
      needsConfirmation: true,
      explanation: `${explanation}；已匹配同一存放格内的现有物品，确认后新增一个批次。`,
    };
  }

  return {
    ...candidate,
    action: "create",
    targetSpaceId,
    quantity: candidate.quantity ?? 1,
    quantityDelta: null,
    unit: candidate.unit ?? "件",
    expiresAt,
    dateSource,
    needsConfirmation: true,
    explanation,
  };
}
