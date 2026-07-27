export type ConfirmableAction = "create" | "move" | "adjust_quantity" | "add_quantity" | "consume_quantity" | "set_expiry";

export type ObservationEdits = {
  resourceId?: string;
  resourceName?: string;
  quantity?: number;
  quantityDelta?: number;
  unit?: string;
  targetSpaceId?: string | null;
  expiresAt?: string | null;
  acquiredAt?: string | null;
  openedAt?: string | null;
  batchLabel?: string | null;
};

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

  if (edits.resourceId !== undefined) scoped.resourceId = edits.resourceId;

  if (action === "create") {
    if (edits.resourceName !== undefined) scoped.resourceName = edits.resourceName;
    if (edits.quantity !== undefined) scoped.quantity = edits.quantity;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
    if (edits.targetSpaceId !== undefined) scoped.targetSpaceId = edits.targetSpaceId;
    if (edits.expiresAt !== undefined) scoped.expiresAt = edits.expiresAt;
  } else if (action === "move") {
    if (edits.targetSpaceId !== undefined) scoped.targetSpaceId = edits.targetSpaceId;
  } else if (action === "adjust_quantity") {
    if (edits.quantity !== undefined) scoped.quantity = edits.quantity;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
  } else if (action === "add_quantity") {
    if (edits.quantityDelta !== undefined) scoped.quantityDelta = edits.quantityDelta;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
    if (edits.expiresAt !== undefined) scoped.expiresAt = edits.expiresAt;
    if (edits.acquiredAt !== undefined) scoped.acquiredAt = edits.acquiredAt;
    if (edits.openedAt !== undefined) scoped.openedAt = edits.openedAt;
    if (edits.batchLabel !== undefined) scoped.batchLabel = edits.batchLabel;
  } else if (action === "consume_quantity") {
    if (edits.quantityDelta !== undefined) scoped.quantityDelta = edits.quantityDelta;
    if (edits.unit !== undefined) scoped.unit = edits.unit;
  } else if (action === "set_expiry") {
    if (edits.expiresAt !== undefined) scoped.expiresAt = edits.expiresAt;
  }

  return scoped;
}
