export type SpaceKind = "home" | "room" | "cabinet" | "drawer" | "shelf" | "box" | "refrigerator" | "freezer" | "other";
export type FloorKey = "1f" | "2f";

export type SpaceSummary = {
  id: string;
  parentId?: string | null;
  name: string;
  kind: string;
  pathLabel?: string;
  resourceCount: number;
  childCount?: number;
  needsAttention?: number;
  floorKey?: FloorKey | null;
  mapX?: number | null;
  mapY?: number | null;
  layoutColumns?: number | null;
  layoutOrder?: number | null;
  layoutSpan?: number | null;
};

export type ResourceItem = {
  id: string;
  currentSpaceId: string | null;
  spaceName?: string | null;
  pathLabel?: string | null;
  name: string;
  brand?: string | null;
  category: string | null;
  quantity: number;
  unit: string;
  state: string;
  confidence: number;
  lastConfirmedAt: string | null;
  expiresAt: string | null;
  purchasePriceCents?: number | null;
  estimatedValueCents?: number | null;
  currency?: string;
  acquiredAt?: string | null;
  lastUsedAt?: string | null;
  useCount?: number;
  sizeLabel?: string | null;
  notes?: string | null;
  tags?: string[];
  minStock?: number | null;
  batchTracked?: boolean;
  archivedAt?: string | null;
  isLowStock?: boolean;
  space?: { id: string; name: string; pathLabel: string } | null;
  events?: Array<{
    id: string;
    eventType: string;
    summary: string;
    occurredAt: string;
    source?: string;
    payload?: Record<string, unknown>;
    canUndo?: boolean;
  }>;
};

export type RecentEvent = {
  id: string;
  eventType: string;
  resourceName: string | null;
  occurredAt: string;
  summary: string;
};

export type DashboardData = {
  householdName: string;
  spaces: SpaceSummary[];
  recentEvents: RecentEvent[];
  pendingConfirmations: number;
  pendingInputs: number;
  expiringSoon: number;
  notificationUnreadCount: number;
  totalResources: number;
  aiConfigured: boolean;
  homeMap: {
    floors: Array<{ key: FloorKey; label: string; imageUrl: string }>;
    markers: SpaceSummary[];
  };
};

export type ParsedObservation = {
  action: "create" | "move" | "adjust_quantity" | "add_quantity" | "consume_quantity" | "set_expiry" | "unknown";
  resourceId?: string;
  targetSpaceId?: string;
  resourceName: string | null;
  quantity: number | null;
  quantityDelta?: number | null;
  unit: string | null;
  targetSpaceName: string | null;
  expiresAt: string | null;
  acquiredAt?: string | null;
  openedAt?: string | null;
  batchLabel?: string | null;
  confidence: number;
  riskLevel: "low" | "medium" | "high";
  needsConfirmation: boolean;
  explanation: string;
  mediaAssetId?: string;
  mediaAssetIds?: string[];
  brand?: string | null;
  sizeLabel?: string | null;
  producedAt?: string | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: "day" | "month" | "year" | null;
  storageCondition?: string | null;
  openedShelfLifeDays?: number | null;
  rawDateText?: string | null;
  dateSource?: "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none" | null;
  ambiguities?: string[] | null;
};

export type ConfirmationTask = {
  id: string;
  observationId: string | null;
  title: string;
  summary: string;
  riskLevel: "low" | "medium" | "high";
  status: "open" | "resolved" | "dismissed";
  createdAt: string;
  resolution?: Record<string, unknown> | null;
  resolvedAt?: string | null;
  updatedAt?: string;
  observation?: {
    id: string;
    rawText: string | null;
    status: string;
    extractedData: ParsedObservation | null;
  } | null;
};

export type InsightsData = {
  generatedAt: string;
  value: {
    totalEstimatedValueCents: number;
    pricedResourceCount: number;
    totalResourceCount: number;
    currency: string;
    byCurrency: Array<{ currency: string; valueCents: number; count: number }>;
    byCategory: Array<{ category: string; valueCents: number; count: number }>;
  };
  expiry: {
    expired: ResourceItem[];
    within7Days: ResourceItem[];
    within30Days: ResourceItem[];
  };
  lowStock: Array<ResourceItem & { reason?: string }>;
  declutter: Array<{
    id: string;
    name: string;
    score: number;
    recommendation: "sell" | "donate" | "recycle";
    reason: string;
    factors: string[];
    factorDetails: Array<{
      key: string;
      label: string;
      weight: number;
      value: number | string | null;
    }>;
    estimatedValueCents?: number | null;
    currency: string;
    pathLabel?: string | null;
  }>;
  storageSuggestions: Array<{
    id: string;
    type: "unlocated" | "expiry_storage" | "category_consolidation" | "bulky_low_use";
    title: string;
    reason: string;
    factors: string[];
    resourceIds: string[];
    targetSpaceId: string | null;
    targetSpaceName: string | null;
  }>;
};

export type SearchResult = {
  type: "resource" | "space";
  id: string;
  title: string;
  subtitle?: string | null;
  pathLabel?: string | null;
  spaceId?: string | null;
  state?: string | null;
  parentId?: string | null;
  quantity?: number;
  unit?: string;
  expiresAt?: string | null;
};
