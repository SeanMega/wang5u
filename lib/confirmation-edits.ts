export type ConfirmableAction = "create" | "move" | "adjust_quantity" | "add_quantity" | "consume_quantity" | "set_expiry";
export type ShelfLifeUnit = "day" | "month" | "year";
export type FoodDateSource = "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none";

export type ObservationEdits = {
  action?: ConfirmableAction;
  resourceId?: string;
  resourceName?: string;
  brand?: string | null;
  sizeLabel?: string | null;
  quantity?: number;
  quantityDelta?: number;
  unit?: string;
  targetSpaceId?: string | null;
  expiresAt?: string | null;
  producedAt?: string | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: ShelfLifeUnit | null;
  storageCondition?: string | null;
  openedShelfLifeDays?: number | null;
  rawDateText?: string | null;
  dateSource?: FoodDateSource | null;
  acquiredAt?: string | null;
  openedAt?: string | null;
  batchLabel?: string | null;
};

function retainBatchMetadata(edits: ObservationEdits, scoped: ObservationEdits) {
  if (edits.expiresAt !== undefined) scoped.expiresAt = edits.expiresAt;
  if (edits.producedAt !== undefined) scoped.producedAt = edits.producedAt;
  if (edits.shelfLifeValue !== undefined) scoped.shelfLifeValue = edits.shelfLifeValue;
  if (edits.shelfLifeUnit !== undefined) scoped.shelfLifeUnit = edits.shelfLifeUnit;
  if (edits.storageCondition !== undefined) scoped.storageCondition = edits.storageCondition;
  if (edits.openedShelfLifeDays !== undefined) scoped.openedShelfLifeDays = edits.openedShelfLifeDays;
  if (edits.rawDateText !== undefined) scoped.rawDateText = edits.rawDateText;
  if (edits.dateSource !== undefined) scoped.dateSource = edits.dateSource;
  if (edits.acquiredAt !== undefined) scoped.acquiredAt = edits.acquiredAt;
  if (edits.openedAt !== undefined) scoped.openedAt = edits.openedAt;
  if (edits.batchLabel !== undefined) scoped.batchLabel = edits.batchLabel;
}

/**
 * Confirmation forms can outlive a frontend deployment. Keep the server safe
 * when an older client submits fields that do not belong to the inferred
 * action instead of allowing those fields to overwrite unrelated facts.
 */
export function scopeObservationEdits(
  action: ConfirmableAction,
  edits: ObservationEdits,
): ObservationEdits {
  const scoped: ObservationEdits = {};

  if (edits.action !== undefined) scoped.action = edits.action;
  if (edits.resourceId !== undefined) scoped.resourceId = edits.resourceId;

  if (action === "create") {
    if (edits.resourceName !== undefined) scoped.resourceName = edits.resourceName;
    if (edits.brand !== undefined) scoped.brand = edits.brand;
    if (edits.sizeLabel !== undefined) scoped.sizeLabel = edits.sizeLabel;
    if (edits.quantity !== undefined) scoped.quantity = edits.quantity;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
    if (edits.targetSpaceId !== undefined) scoped.targetSpaceId = edits.targetSpaceId;
    retainBatchMetadata(edits, scoped);
  } else if (action === "move") {
    if (edits.targetSpaceId !== undefined) scoped.targetSpaceId = edits.targetSpaceId;
  } else if (action === "adjust_quantity") {
    if (edits.quantity !== undefined) scoped.quantity = edits.quantity;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
  } else if (action === "add_quantity") {
    if (edits.quantityDelta !== undefined) scoped.quantityDelta = edits.quantityDelta;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
    retainBatchMetadata(edits, scoped);
  } else if (action === "consume_quantity") {
    if (edits.quantityDelta !== undefined) scoped.quantityDelta = edits.quantityDelta;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
  } else if (action === "set_expiry") {
    if (edits.expiresAt !== undefined) scoped.expiresAt = edits.expiresAt;
  }

  return scoped;
}
