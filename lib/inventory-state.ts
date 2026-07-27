/** Keep the stock state consistent whenever quantity changes. */
export function deriveInventoryState(
  quantity: number,
  requestedState?: string,
  previousState = "normal",
) {
  if (quantity === 0) return "depleted";
  const candidate = requestedState ?? previousState;
  return candidate === "depleted" ? "normal" : candidate;
}
