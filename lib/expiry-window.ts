const DAY_MS = 24 * 60 * 60 * 1_000;

export type ExpiryWindow = "expired" | "within7" | "within30" | null;

export function daysUntilExpiry(expiresAt: Date, now: Date) {
  return Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);
}

export function classifyExpiryWindow(expiresAt: Date, now: Date): ExpiryWindow {
  if (expiresAt.getTime() < now.getTime()) return "expired";
  const days = daysUntilExpiry(expiresAt, now);
  if (days <= 7) return "within7";
  if (days <= 30) return "within30";
  return null;
}
