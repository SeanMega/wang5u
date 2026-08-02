import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";

export const observationStatus = pgEnum("observation_status", [
  "pending",
  "processing",
  "awaiting_confirmation",
  "accepted",
  "rejected",
  "failed",
]);

export const taskStatus = pgEnum("task_status", ["open", "resolved", "dismissed"]);

export const households = pgTable("households", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("Asia/Shanghai"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const spaces = pgTable("spaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").references((): AnyPgColumn => spaces.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("cabinet"),
  pathLabel: text("path_label").notNull(),
  floorKey: text("floor_key"),
  mapX: integer("map_x"),
  mapY: integer("map_y"),
  layoutColumns: integer("layout_columns"),
  layoutOrder: integer("layout_order"),
  layoutSpan: integer("layout_span"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("spaces_household_idx").on(table.householdId),
  index("spaces_parent_idx").on(table.parentId),
  index("spaces_household_floor_idx").on(table.householdId, table.floorKey),
]);

export const resources = pgTable("resources", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  currentSpaceId: uuid("current_space_id").references(() => spaces.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  brand: text("brand"),
  category: text("category"),
  quantity: integer("quantity").notNull().default(1),
  unit: text("unit").notNull().default("件"),
  state: text("state").notNull().default("normal"),
  confidence: integer("confidence").notNull().default(100),
  lastConfirmedAt: timestamp("last_confirmed_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  purchasePriceCents: integer("purchase_price_cents"),
  estimatedValueCents: integer("estimated_value_cents"),
  currency: text("currency").notNull().default("CNY"),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  useCount: integer("use_count").notNull().default(0),
  sizeLabel: text("size_label"),
  notes: text("notes"),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  minStock: integer("min_stock").notNull().default(0),
  // When enabled, quantity and expiresAt are projections of active batches.
  // They must only be changed through the batch inventory service.
  batchTracked: boolean("batch_tracked").notNull().default(false),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("resources_household_idx").on(table.householdId),
  index("resources_space_idx").on(table.currentSpaceId),
  index("resources_name_idx").on(table.name),
]);

export const resourceBatches = pgTable("resource_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  label: text("label"),
  quantity: integer("quantity").notNull(),
  unit: text("unit").notNull(),
  producedAt: timestamp("produced_at", { withTimezone: true }),
  shelfLifeValue: integer("shelf_life_value"),
  shelfLifeUnit: text("shelf_life_unit"),
  openedShelfLifeDays: integer("opened_shelf_life_days"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  acquiredAt: timestamp("acquired_at", { withTimezone: true }),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  storageCondition: text("storage_condition"),
  rawDateText: text("raw_date_text"),
  dateSource: text("date_source"),
  source: text("source").notNull().default("manual"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("resource_batches_household_idx").on(table.householdId),
  index("resource_batches_resource_idx").on(table.resourceId),
  index("resource_batches_expiry_idx").on(table.expiresAt),
  check(
    "resource_batches_shelf_life_value_positive",
    sql`${table.shelfLifeValue} IS NULL OR ${table.shelfLifeValue} > 0`,
  ),
  check(
    "resource_batches_shelf_life_unit_supported",
    sql`${table.shelfLifeUnit} IS NULL OR ${table.shelfLifeUnit} IN ('day', 'month', 'year')`,
  ),
  check(
    "resource_batches_opened_shelf_life_days_positive",
    sql`${table.openedShelfLifeDays} IS NULL OR ${table.openedShelfLifeDays} > 0`,
  ),
]);

export const observations = pgTable("observations", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  rawText: text("raw_text"),
  extractedData: jsonb("extracted_data"),
  modelProvider: text("model_provider"),
  modelName: text("model_name"),
  aiJobId: uuid("ai_job_id").references((): AnyPgColumn => aiJobs.id, { onDelete: "set null" }),
  candidateIndex: integer("candidate_index"),
  status: observationStatus("status").notNull().default("pending"),
  errorMessage: text("error_message"),
  observedAt: timestamp("observed_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
}, (table) => [
  index("observations_household_idx").on(table.householdId),
  index("observations_household_observed_idx").on(table.householdId, table.observedAt),
  index("observations_ai_job_idx").on(table.aiJobId),
  uniqueIndex("observations_ai_job_candidate_unique").on(table.aiJobId, table.candidateIndex),
]);

export const integrationIngestions = pgTable("integration_ingestions", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  externalIdHash: text("external_id_hash").notNull(),
  sourceLabel: text("source_label").notNull(),
  status: text("status").notNull().default("processing"),
  observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
  errorMessage: text("error_message"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("integration_ingestions_provider_message_unique")
    .on(table.householdId, table.provider, table.externalIdHash),
  index("integration_ingestions_household_status_idx")
    .on(table.householdId, table.status, table.occurredAt),
  index("integration_ingestions_observation_idx").on(table.observationId),
]);

export const resourceEvents = pgTable("resource_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "set null" }),
  observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  summary: text("summary").notNull(),
  payload: jsonb("payload").notNull().default({}),
  source: text("source").notNull().default("manual"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("events_household_time_idx").on(table.householdId, table.occurredAt),
  index("events_resource_idx").on(table.resourceId),
]);

export const confirmationTasks = pgTable("confirmation_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  observationId: uuid("observation_id").references(() => observations.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  riskLevel: text("risk_level").notNull().default("medium"),
  status: taskStatus("status").notNull().default("open"),
  resolution: jsonb("resolution").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (table) => [index("tasks_household_status_idx").on(table.householdId, table.status)]);

export const mediaAssets = pgTable("media_assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "set null" }),
  observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
  kind: text("kind").notNull().default("image"),
  storageKey: text("storage_key").notNull(),
  originalFilename: text("original_filename"),
  mimeType: text("mime_type").notNull(),
  byteSize: integer("byte_size"),
  width: integer("width"),
  height: integer("height"),
  sha256: text("sha256"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("media_assets_household_idx").on(table.householdId),
  index("media_assets_resource_idx").on(table.resourceId),
  index("media_assets_observation_idx").on(table.observationId),
  index("media_assets_sha256_idx").on(table.sha256),
  uniqueIndex("media_assets_storage_key_unique").on(table.storageKey),
]);

export const mediaAssetResourceLinks = pgTable("media_asset_resource_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  mediaAssetId: uuid("media_asset_id").notNull().references(() => mediaAssets.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("media_asset_resource_links_unique").on(table.mediaAssetId, table.resourceId),
  index("media_asset_resource_links_resource_idx").on(table.resourceId),
]);

export const aiJobs = pgTable("ai_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  observationId: uuid("observation_id").references(() => observations.id, { onDelete: "cascade" }),
  mediaAssetId: uuid("media_asset_id").references(() => mediaAssets.id, { onDelete: "cascade" }),
  jobKind: text("job_kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  manualRetryCount: integer("manual_retry_count").notNull().default(0),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  leaseToken: uuid("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  result: jsonb("result").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  index("ai_jobs_claim_idx").on(table.status, table.availableAt, table.leaseExpiresAt),
  index("ai_jobs_household_created_idx").on(table.householdId, table.createdAt),
  uniqueIndex("ai_jobs_observation_unique").on(table.observationId),
  uniqueIndex("ai_jobs_media_asset_unique").on(table.mediaAssetId),
]);

export const homeAssistantWebhookEvents = pgTable("home_assistant_webhook_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  idempotencyKey: text("idempotency_key").notNull(),
  requestKind: text("request_kind").notNull(),
  requestHash: text("request_hash").notNull(),
  status: text("status").notNull().default("processing"),
  responseStatus: integer("response_status"),
  responseBody: jsonb("response_body").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("ha_webhook_household_idempotency_unique").on(table.householdId, table.idempotencyKey),
  index("ha_webhook_created_idx").on(table.createdAt),
]);

export const householdSettings = pgTable("household_settings", {
  householdId: uuid("household_id").primaryKey().references(() => households.id, { onDelete: "cascade" }),
  aiProvider: text("ai_provider").notNull().default("minimax"),
  aiModel: text("ai_model").notNull().default("MiniMax-M3"),
  confirmationMode: text("confirmation_mode").notNull().default("risk_based"),
  expiryWarningDays: integer("expiry_warning_days").notNull().default(7),
  lowStockEnabled: boolean("low_stock_enabled").notNull().default(true),
  homeAssistantEnabled: boolean("home_assistant_enabled").notNull().default(false),
  homeAssistantUrl: text("home_assistant_url"),
  nasBackupEnabled: boolean("nas_backup_enabled").notNull().default(false),
  nasBackupPath: text("nas_backup_path"),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationReads = pgTable("notification_reads", {
  householdId: uuid("household_id").notNull().references(() => households.id, { onDelete: "cascade" }),
  notificationKey: text("notification_key").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("notification_reads_household_key_unique").on(table.householdId, table.notificationKey),
  index("notification_reads_household_read_idx").on(table.householdId, table.readAt),
]);
