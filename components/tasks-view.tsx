"use client";

import {
  AlertTriangle,
  Archive,
  Bot,
  CheckCircle2,
  Clock3,
  Inbox,
  LoaderCircle,
  MapPin,
  PackageMinus,
  Pencil,
  ShieldCheck,
  Sparkles,
  RotateCcw,
  X,
} from "lucide-react";
import Image from "next/image";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import { RecommendationActionDialog } from "@/components/recommendation-action-dialog";
import { ResourceEditorDialog } from "@/components/resource-editor-dialog";
import type {
  ConfirmationTask,
  InsightsData,
  ParsedObservation,
  ResourceItem,
  SpaceSummary,
} from "@/components/app-types";
import {
  resolveObservationStorageLocation,
  storageCellSpaces,
} from "@/lib/observation-location";

type TasksViewProps = {
  spaces: SpaceSummary[];
  onChanged: () => Promise<void>;
};

type TaskDraft = {
  action: Exclude<ParsedObservation["action"], "unknown">;
  resourceId: string;
  resourceName: string;
  brand: string;
  sizeLabel: string;
  quantity: string;
  quantityDelta: string;
  unit: string;
  targetSpaceId: string;
  producedAt: string;
  shelfLifeValue: string;
  shelfLifeUnit: "" | "day" | "month" | "year";
  expiresAt: string;
  acquiredAt: string;
  openedAt: string;
  storageCondition: string;
  openedShelfLifeDays: string;
  rawDateText: string;
  dateSource: "" | "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none";
  batchLabel: string;
};

type DirtyFields = {
  brand: boolean;
  sizeLabel: boolean;
  quantity: boolean;
  quantityDelta: boolean;
  unit: boolean;
  targetSpaceId: boolean;
  producedAt: boolean;
  shelfLifeValue: boolean;
  shelfLifeUnit: boolean;
  expiresAt: boolean;
  acquiredAt: boolean;
  openedAt: boolean;
  storageCondition: boolean;
  openedShelfLifeDays: boolean;
  rawDateText: boolean;
  dateSource: boolean;
  batchLabel: boolean;
};

const CLEAN_FIELDS: DirtyFields = {
  brand: false,
  sizeLabel: false,
  quantity: false,
  quantityDelta: false,
  unit: false,
  targetSpaceId: false,
  producedAt: false,
  shelfLifeValue: false,
  shelfLifeUnit: false,
  expiresAt: false,
  acquiredAt: false,
  openedAt: false,
  storageCondition: false,
  openedShelfLifeDays: false,
  rawDateText: false,
  dateSource: false,
  batchLabel: false,
};

type AiJobListItem = {
  id: string;
  kind: "text_observation" | "image_inventory";
  status: "pending" | "processing" | "retry_wait" | "blocked" | "failed" | "succeeded";
  attemptCount: number;
  maxAttempts: number;
  errorMessage: string | null;
  label: string;
  createdAt: string;
  canRetry: boolean;
};

type HaConversationCandidate = {
  id: string;
  sourceLabel: string;
  text: string;
  observedAt: string;
  suspicion: {
    score: number;
    suspected: boolean;
    reasons: string[];
    excludedReason: string | null;
  };
  ingestionStatus: "new" | "processing" | "imported" | "failed";
  observationId: string | null;
};

type HaHistoryPayload = {
  days: number;
  scope: "suspected" | "all";
  fetchedAt: string;
  rangeStart: string;
  counts: { all: number; suspected: number; visible: number };
  conversations: HaConversationCandidate[];
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "操作失败，请稍后重试");
  return payload;
}

const SHANGHAI_TIME_ZONE = "Asia/Shanghai";
const shanghaiCalendarDateFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: SHANGHAI_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: SHANGHAI_TIME_ZONE,
    month: "short",
    day: "numeric",
  }).format(new Date(value));
}

function formatShanghaiCalendarDate(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = shanghaiCalendarDateFormatter.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : "";
}

function datePayload(value: string) {
  return value ? new Date(`${value}T12:00:00+08:00`).toISOString() : null;
}

function imageAssetIdsFor(observation: ParsedObservation | null) {
  if (!observation) return [];
  return [...new Set([
    ...(observation.mediaAssetIds ?? []),
    ...(observation.mediaAssetId ? [observation.mediaAssetId] : []),
  ])];
}

function isImageObservation(observation: ParsedObservation | null) {
  return imageAssetIdsFor(observation).length > 0;
}

function shelfLifeLabel(value: number | null | undefined, unit: ParsedObservation["shelfLifeUnit"]) {
  if (value == null || !unit) return "未识别";
  if (unit === "day") return `${value} 天`;
  if (unit === "month") return `${value} 个月`;
  return `${value} 年`;
}

function ambiguityMessagesFor(observation: ParsedObservation | null) {
  const messages = observation?.ambiguities?.filter(Boolean) ?? [];
  if (observation?.dateSource === "ambiguous" && messages.length === 0) {
    return ["包装日期的含义不明确"];
  }
  return messages;
}

function observationFor(task: ConfirmationTask): ParsedObservation | null {
  return task.observation?.extractedData ?? null;
}

function uniquelyMatchingResource(resources: ResourceItem[], name: string | null | undefined) {
  if (!name) return undefined;
  const matches = resources.filter((resource) => resource.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}

function declutterActionLabel(recommendation: InsightsData["declutter"][number]["recommendation"]) {
  if (recommendation === "sell") return "出售";
  if (recommendation === "recycle") return "回收";
  return "赠送";
}

function declutterArchiveLabel(recommendation: InsightsData["declutter"][number]["recommendation"]) {
  if (recommendation === "sell") return "已出售并归档";
  if (recommendation === "recycle") return "已回收并归档";
  return "已赠出并归档";
}

export function TasksView({ spaces, onChanged }: TasksViewProps) {
  const [tasks, setTasks] = useState<ConfirmationTask[]>([]);
  const [aiJobs, setAiJobs] = useState<AiJobListItem[]>([]);
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [availableSpaces, setAvailableSpaces] = useState<SpaceSummary[]>(spaces);
  const [availableResources, setAvailableResources] = useState<ResourceItem[]>([]);
  const [taskSpaceSelections, setTaskSpaceSelections] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<ConfirmationTask | null>(null);
  const [selectedStorageSuggestion, setSelectedStorageSuggestion] = useState<InsightsData["storageSuggestions"][number] | null>(null);
  const [selectedDeclutterSuggestion, setSelectedDeclutterSuggestion] = useState<InsightsData["declutter"][number] | null>(null);
  const [draft, setDraft] = useState<TaskDraft>({
    action: "create",
    resourceId: "",
    resourceName: "",
    brand: "",
    sizeLabel: "",
    quantity: "",
    quantityDelta: "",
    unit: "",
    targetSpaceId: "",
    producedAt: "",
    shelfLifeValue: "",
    shelfLifeUnit: "",
    expiresAt: "",
    acquiredAt: "",
    openedAt: "",
    storageCondition: "",
    openedShelfLifeDays: "",
    rawDateText: "",
    dateSource: "",
    batchLabel: "",
  });
  const [dirtyFields, setDirtyFields] = useState<DirtyFields>(CLEAN_FIELDS);
  const [submitting, setSubmitting] = useState(false);
  const [haDays, setHaDays] = useState(7);
  const [haScope, setHaScope] = useState<"suspected" | "all">("suspected");
  const [haHistory, setHaHistory] = useState<HaHistoryPayload | null>(null);
  const [haSelected, setHaSelected] = useState<Set<string>>(new Set());
  const [haLoading, setHaLoading] = useState(false);
  const notificationsRead = useRef(false);

  const load = useCallback(async (preserveMessage = false, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [taskPayload, insightPayload, spacePayload, resourcePayload, aiJobPayload] = await Promise.all([
        api<{ tasks: ConfirmationTask[] }>("/api/tasks?status=open"),
        api<InsightsData>("/api/insights"),
        api<{ spaces: SpaceSummary[] }>("/api/spaces"),
        api<{ resources: ResourceItem[] }>("/api/resources?limit=500"),
        api<{ jobs: AiJobListItem[] }>("/api/ai-jobs?status=active&limit=50"),
      ]);
      setTasks(taskPayload.tasks);
      setInsights(insightPayload);
      setAvailableSpaces(spacePayload.spaces);
      setAvailableResources(resourcePayload.resources);
      setAiJobs(aiJobPayload.jobs);
      if (!preserveMessage) setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "暂时无法读取任务");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const attentionCount = useMemo(() => {
    if (!insights) return 0;
    return insights.expiry.expired.length + insights.expiry.within7Days.length + insights.expiry.within30Days.length + insights.lowStock.length;
  }, [insights]);
  const storageSpaces = useMemo(() => storageCellSpaces(availableSpaces), [availableSpaces]);
  const storageSpaceIds = useMemo(() => new Set(storageSpaces.map((space) => space.id)), [storageSpaces]);
  const failedAiJobs = aiJobs.filter((job) => job.status === "blocked" || job.status === "failed");
  const aiProcessing = aiJobs.filter((job) => ["pending", "processing", "retry_wait"].includes(job.status)).length;
  const imageProcessing = aiJobs.filter((job) => (
    job.kind === "image_inventory" && ["pending", "processing", "retry_wait"].includes(job.status)
  )).length;
  const recommendationCount = (insights?.declutter.length ?? 0) + (insights?.storageSuggestions.length ?? 0);
  const totalActionCount = tasks.length + attentionCount + failedAiJobs.length + recommendationCount;
  const selectedObservation = selectedTask ? observationFor(selectedTask) : null;
  const selectedTaskIsImage = isImageObservation(selectedObservation);
  const selectedTaskAmbiguities = ambiguityMessagesFor(selectedObservation);
  const selectedTaskHasFoodFields = selectedTaskIsImage && (
    draft.action === "create" || draft.action === "add_quantity"
  );
  const selectedDeclutterResource = selectedDeclutterSuggestion
    ? availableResources.find((resource) => resource.id === selectedDeclutterSuggestion.id) ?? null
    : null;

  useEffect(() => {
    if (aiProcessing === 0) return;
    const timer = window.setInterval(() => void load(true, true), 2_000);
    return () => window.clearInterval(timer);
  }, [aiProcessing, load]);

  useEffect(() => {
    if (!insights || notificationsRead.current) return;
    notificationsRead.current = true;
    void api<{ unreadCount: number }>("/api/notifications", { method: "POST" })
      .then(() => onChanged())
      .catch((error) => {
        notificationsRead.current = false;
        setMessage(error instanceof Error ? error.message : "无法更新提醒已阅状态");
      });
  }, [insights, onChanged]);

  async function deleteExpiredResource(resource: ResourceItem) {
    if (submitting || !window.confirm(`删除已过期的“${resource.name}”？物品会进入归档，历史仍可恢复。`)) return;
    setSubmitting(true);
    setMessage(null);
    try {
      await api(`/api/resources/${resource.id}/expiry-action`, {
        method: "POST",
        body: JSON.stringify({
          action: "discarded",
          note: "通过过期提醒删除物品",
        }),
      });
      setMessage(`已删除“${resource.name}”，可在归档物品中恢复`);
      notificationsRead.current = false;
      await Promise.all([load(true), onChanged()]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "删除过期物品失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function refreshRecommendations() {
    await Promise.all([load(true), onChanged()]);
  }

  function taskStorageSelection(task: ConfirmationTask) {
    if (Object.prototype.hasOwnProperty.call(taskSpaceSelections, task.id)) {
      return taskSpaceSelections[task.id];
    }
    const extracted = observationFor(task);
    if (extracted?.targetSpaceId && storageSpaceIds.has(extracted.targetSpaceId)) {
      return extracted.targetSpaceId;
    }
    const resolved = resolveObservationStorageLocation(
      task.observation?.rawText ?? "",
      extracted?.targetSpaceName ?? null,
      availableSpaces,
    );
    return resolved?.spaceId && storageSpaceIds.has(resolved.spaceId) ? resolved.spaceId : "";
  }

  function draftForTask(task: ConfirmationTask, targetSpaceId = taskStorageSelection(task)): TaskDraft {
    const extracted = observationFor(task);
    const imageTask = isImageObservation(extracted);
    const matchedResource = extracted?.resourceId
      ? availableResources.find((resource) => resource.id === extracted.resourceId)
      : uniquelyMatchingResource(availableResources, extracted?.resourceName);
    const action = extracted?.action === "unknown" || !extracted?.action ? "create" : extracted.action;
    return {
      action,
      resourceId: matchedResource?.id ?? "",
      resourceName: extracted?.resourceName ?? "",
      brand: extracted?.brand ?? "",
      sizeLabel: extracted?.sizeLabel ?? "",
      quantity: extracted?.quantity == null
        ? (extracted?.action === "adjust_quantity" && matchedResource
            ? String(matchedResource.quantity)
            : (imageTask && action === "create" ? "1" : ""))
        : String(extracted.quantity),
      unit: extracted?.unit ?? (
        extracted?.action === "adjust_quantity" || (imageTask && action === "add_quantity")
          ? matchedResource?.unit ?? "件"
          : action === "create" ? "件" : ""
      ),
      targetSpaceId: action === "create" || action === "move" ? targetSpaceId : "",
      producedAt: formatShanghaiCalendarDate(extracted?.producedAt),
      shelfLifeValue: extracted?.shelfLifeValue == null ? "" : String(extracted.shelfLifeValue),
      shelfLifeUnit: extracted?.shelfLifeUnit ?? "",
      expiresAt: formatShanghaiCalendarDate(extracted?.expiresAt)
        || (extracted?.action === "set_expiry" ? formatShanghaiCalendarDate(matchedResource?.expiresAt) : ""),
      quantityDelta: extracted?.quantityDelta == null
        ? (imageTask && action === "add_quantity" ? String(extracted?.quantity ?? 1) : "")
        : String(extracted.quantityDelta),
      acquiredAt: formatShanghaiCalendarDate(extracted?.acquiredAt),
      openedAt: formatShanghaiCalendarDate(extracted?.openedAt),
      storageCondition: extracted?.storageCondition ?? "",
      openedShelfLifeDays: extracted?.openedShelfLifeDays == null ? "" : String(extracted.openedShelfLifeDays),
      rawDateText: extracted?.rawDateText ?? "",
      dateSource: extracted?.dateSource ?? "",
      batchLabel: extracted?.batchLabel ?? "",
    };
  }

  function validateTaskDraft(value: TaskDraft) {
    if (value.action === "create" && !value.resourceId && !value.resourceName.trim()) {
      return "请补充要记录的物品名称";
    }
    if (value.action !== "create" && !value.resourceId) {
      return "请选择这次变化对应的现有物品";
    }
    if ((value.action === "create" || value.action === "move") && !value.targetSpaceId) {
      return "请选择物品实际存放的储物格";
    }
    if (
      (value.action === "create" || value.action === "move")
      && !storageSpaceIds.has(value.targetSpaceId)
    ) {
      return "所选存放地点已不可用，请重新选择";
    }
    if (
      (value.action === "add_quantity" || value.action === "consume_quantity")
      && (!Number.isInteger(Number(value.quantityDelta)) || Number(value.quantityDelta) <= 0)
    ) {
      return "本次增加或消耗数量必须是大于 0 的整数";
    }
    if (value.acquiredAt && value.openedAt && value.openedAt < value.acquiredAt) {
      return "开封日不能早于购入日";
    }
    const hasShelfLifeValue = value.shelfLifeValue.trim() !== "";
    const hasShelfLifeUnit = value.shelfLifeUnit !== "";
    if (hasShelfLifeValue !== hasShelfLifeUnit) {
      return "保质期数值和单位需要同时填写或同时留空";
    }
    if (
      hasShelfLifeValue
      && (!Number.isInteger(Number(value.shelfLifeValue)) || Number(value.shelfLifeValue) <= 0)
    ) {
      return "保质期必须是大于 0 的整数";
    }
    if (
      value.openedShelfLifeDays
      && (!Number.isInteger(Number(value.openedShelfLifeDays)) || Number(value.openedShelfLifeDays) <= 0)
    ) {
      return "开封后保质天数必须是大于 0 的整数";
    }
    if (value.producedAt && value.expiresAt && value.expiresAt < value.producedAt) {
      return "到期日不能早于生产日";
    }
    return null;
  }

  function editsForTask(task: ConfirmationTask, value: TaskDraft, changed: DirtyFields) {
    const extracted = observationFor(task);
    const imageTask = isImageObservation(extracted);
    const photoFoodAction = imageTask && (value.action === "create" || value.action === "add_quantity");
    const edits: Record<string, unknown> = { action: value.action };
    if (value.resourceId) edits.resourceId = value.resourceId;
    if (value.action === "create") {
      edits.resourceName = value.resourceName.trim() || undefined;
      if (imageTask) {
        const preservesExisting = Boolean(value.resourceId);
        if (!preservesExisting || extracted?.brand != null || changed.brand) {
          edits.brand = value.brand.trim() || null;
        }
        if (!preservesExisting || extracted?.sizeLabel != null || changed.sizeLabel) {
          edits.sizeLabel = value.sizeLabel.trim() || null;
        }
      }
    }
    if (value.action === "create" || value.action === "adjust_quantity") {
      const preservesExisting = value.action === "create" && Boolean(value.resourceId);
      if (!preservesExisting || extracted?.quantity != null || changed.quantity) {
        edits.quantity = value.quantity === "" ? undefined : Number(value.quantity);
      }
      if (!preservesExisting || extracted?.unit != null || changed.unit) {
        edits.unit = value.unit.trim() || undefined;
      }
    }
    if (value.action === "add_quantity" || value.action === "consume_quantity") {
      edits.quantityDelta = value.quantityDelta === "" ? undefined : Number(value.quantityDelta);
      edits.unit = value.unit.trim() || undefined;
    }
    if (value.action === "create" || value.action === "move") {
      // Location is required for these actions. Never turn an unselected
      // control into an explicit null that silently discards an inferred place.
      edits.targetSpaceId = value.targetSpaceId;
    }
    if (value.action === "create" || value.action === "set_expiry") {
      const preservesExisting = value.action === "create" && Boolean(value.resourceId);
      if (!preservesExisting || extracted?.expiresAt || changed.expiresAt) {
        edits.expiresAt = datePayload(value.expiresAt);
      }
    }
    if (value.action === "add_quantity") {
      edits.expiresAt = datePayload(value.expiresAt);
      edits.acquiredAt = datePayload(value.acquiredAt);
      edits.openedAt = datePayload(value.openedAt);
      edits.batchLabel = value.batchLabel.trim() || null;
    }
    if (photoFoodAction) {
      edits.producedAt = datePayload(value.producedAt);
      edits.shelfLifeValue = value.shelfLifeValue === "" ? null : Number(value.shelfLifeValue);
      edits.shelfLifeUnit = value.shelfLifeUnit || null;
      edits.storageCondition = value.storageCondition.trim() || null;
      edits.openedShelfLifeDays = value.openedShelfLifeDays === ""
        ? null
        : Number(value.openedShelfLifeDays);
      edits.rawDateText = value.rawDateText.trim() || null;
      edits.dateSource = value.dateSource || null;
      edits.batchLabel = value.batchLabel.trim() || null;
      if (value.action === "create") {
        edits.acquiredAt = datePayload(value.acquiredAt);
        edits.openedAt = datePayload(value.openedAt);
      }
    }
    return edits;
  }

  function editTask(task: ConfirmationTask) {
    setDraft(draftForTask(task));
    setDirtyFields(CLEAN_FIELDS);
    setSelectedTask(task);
  }

  async function submitTask(
    task: ConfirmationTask,
    action: "accept" | "reject",
    value: TaskDraft,
    changed: DirtyFields,
    closeDialog: boolean,
  ) {
    if (submitting) return;
    if (action === "accept") {
      const issue = validateTaskDraft(value);
      if (issue) {
        setMessage(issue);
        return;
      }
    }
    setSubmitting(true);
    setMessage(null);
    try {
      const payload = await api<{ message?: string }>(`/api/tasks/${task.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          action,
          edits: action === "accept" ? editsForTask(task, value, changed) : undefined,
        }),
      });
      if (closeDialog) setSelectedTask(null);
      setTaskSpaceSelections((current) => {
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      setMessage(payload.message || (action === "accept" ? "家庭状态已更新" : "已拒绝这条推断"));
      await Promise.all([load(true), onChanged()]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "处理任务失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function resolveTask(action: "accept" | "reject", event?: FormEvent) {
    event?.preventDefault();
    if (!selectedTask || submitting) return;
    await submitTask(selectedTask, action, draft, dirtyFields, true);
  }

  async function rejectTask(task: ConfirmationTask) {
    if (submitting || !window.confirm(`拒绝“${task.title}”？这不会修改家庭资源。`)) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const payload = await api<{ message?: string }>(`/api/tasks/${task.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "reject" }),
      });
      setMessage(payload.message || "已拒绝这条推断");
      await Promise.all([load(true), onChanged()]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "处理任务失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function retryAiJob(job: AiJobListItem) {
    if (submitting || !job.canRetry) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const payload = await api<{ message?: string }>(`/api/ai-jobs/${job.id}/retry`, { method: "POST" });
      setMessage(payload.message || "已重新加入 AI 处理队列");
      await load(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "重试失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function scanHaHistory() {
    if (haLoading) return;
    setHaLoading(true);
    setMessage(null);
    try {
      const payload = await api<HaHistoryPayload>(`/api/integrations/home-assistant/conversations?days=${haDays}&scope=${haScope}`);
      setHaHistory(payload);
      setHaSelected(new Set());
      setMessage(payload.conversations.length > 0
        ? `已在本机筛选出 ${payload.conversations.length} 条对话，请勾选需要导入的内容`
        : "本次范围内没有符合条件的对话");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法扫描 Home Assistant 历史");
    } finally {
      setHaLoading(false);
    }
  }

  async function importHaHistory() {
    if (haLoading || haSelected.size === 0) return;
    setHaLoading(true);
    setMessage(null);
    try {
      const payload = await api<{ message?: string; imported: number; duplicates: number; failed: number }>("/api/integrations/home-assistant/conversations", {
        method: "POST",
        body: JSON.stringify({ days: haDays, selectedIds: [...haSelected] }),
      });
      const refreshed = await api<HaHistoryPayload>(`/api/integrations/home-assistant/conversations?days=${haDays}&scope=${haScope}`);
      setHaHistory(refreshed);
      setHaSelected(new Set());
      await Promise.all([load(true), onChanged()]);
      setMessage(`${payload.message || "导入完成"}：新增 ${payload.imported}，重复 ${payload.duplicates}，失败 ${payload.failed}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "导入历史对话失败");
    } finally {
      setHaLoading(false);
    }
  }

  return (
    <div className="content-stack">
      {message && <div className="notice" role="status">{message}</div>}

      {loading ? (
        <div className="center-state"><LoaderCircle className="spin" /><p>正在整理家庭待办…</p></div>
      ) : (
        <>
          {aiProcessing > 0 && (
            <div className="notice" role="status" aria-live="polite">
              <LoaderCircle className="spin" size={18} />
              {imageProcessing > 0
                ? `正在识别 ${imageProcessing} 组照片，结果会自动出现在下方…`
                : `正在处理 ${aiProcessing} 条智能记录…`}
            </div>
          )}

          {totalActionCount === 0 && aiProcessing === 0 && (
            <div className="empty-state"><ShieldCheck size={28} /><h2>家里暂时没有待办</h2><p>临期、低库存和需要确认的记录会直接出现在这里。</p></div>
          )}

          {attentionCount > 0 && insights && (
            <section>
              <div className="section-heading"><h2>现在处理</h2><span className="muted">{attentionCount} 项</span></div>
              <div className="insight-list">
                {insights.expiry.expired.map((item) => <article key={`expired-${item.id}`}><AlertTriangle /><span><strong>{item.name}</strong><small>已过期 · {item.pathLabel || item.spaceName || "位置未知"}</small></span><button type="button" className="danger-button" disabled={submitting} onClick={() => void deleteExpiredResource(item)}>删除</button></article>)}
                {insights.expiry.within7Days.map((item) => <article key={`seven-${item.id}`}><Clock3 /><span><strong>{item.name}</strong><small>7 天内到期 · {item.quantity} {item.unit}</small></span></article>)}
                {insights.expiry.within30Days.map((item) => <article key={`thirty-${item.id}`}><Clock3 /><span><strong>{item.name}</strong><small>30 天内到期 · {item.quantity} {item.unit}</small></span></article>)}
                {insights.lowStock.map((item) => <article key={`stock-${item.id}`}><PackageMinus /><span><strong>{item.name}</strong><small>{item.reason || `当前 ${item.quantity} ${item.unit}`}</small></span></article>)}
              </div>
            </section>
          )}

          {tasks.length > 0 && (
            <section>
              <div className="section-heading"><h2>需要确认</h2><span className="muted">{tasks.length} 项</span></div>
              <div className="task-list">
                {tasks.map((task) => {
                  const extracted = observationFor(task);
                  const imageTask = isImageObservation(extracted);
                  const evidenceAssetIds = imageAssetIdsFor(extracted);
                  const hasStorageAction = extracted?.action === "create" || extracted?.action === "move";
                  const selectedSpaceId = hasStorageAction ? taskStorageSelection(task) : "";
                  const matchedResource = extracted?.resourceId
                    ? availableResources.find((resource) => resource.id === extracted.resourceId)
                    : uniquelyMatchingResource(availableResources, extracted?.resourceName);
                  const supportsQuickConfirm = hasStorageAction || (
                    imageTask && extracted?.action === "add_quantity"
                  );
                  const quickDraft = supportsQuickConfirm ? draftForTask(task, selectedSpaceId) : null;
                  const quickIssue = quickDraft ? validateTaskDraft(quickDraft) : null;
                  const ambiguities = ambiguityMessagesFor(extracted);
                  const ambiguityIssue = imageTask && ambiguities.length > 0
                    ? "日期识别有疑问，请先编辑确认"
                    : null;
                  const quickBlockIssue = quickIssue || ambiguityIssue;
                  const selectedStorageSpace = selectedSpaceId
                    ? storageSpaces.find((space) => space.id === selectedSpaceId)
                    : undefined;
                  const locationLabel = selectedStorageSpace?.pathLabel
                    || selectedStorageSpace?.name
                    || matchedResource?.space?.pathLabel
                    || matchedResource?.pathLabel
                    || extracted?.targetSpaceName
                    || "未识别";
                  const quantityValue = extracted?.action === "add_quantity"
                    ? extracted.quantityDelta ?? extracted.quantity
                    : extracted?.quantity;
                  const quantityLabel = quantityValue == null
                    ? "未识别"
                    : `${quantityValue} ${extracted?.unit || matchedResource?.unit || "件"}`;
                  return (
                    <article className={`task-card risk-${task.riskLevel}`} key={task.id}>
                      <div className="task-card-heading">
                        <span className="risk-pill">{task.riskLevel === "high" ? "高风险" : task.riskLevel === "medium" ? "需确认" : "低风险"}</span>
                        <time>{formatDate(task.createdAt)}</time>
                      </div>
                      <h3>{task.title}</h3>
                      <p>{task.summary}</p>
                      {evidenceAssetIds.length > 0 && (
                        <div className="task-evidence-grid">
                          {evidenceAssetIds.map((assetId, index) => (
                            <Image
                              className="task-evidence"
                              src={`/api/media/${assetId}`}
                              alt={evidenceAssetIds.length > 1
                                ? (index === 0 ? "商品正面照片" : "包装日期特写照片")
                                : "本次图片盘点证据"}
                              width={520}
                              height={280}
                              unoptimized
                              key={assetId}
                            />
                          ))}
                        </div>
                      )}
                      {imageTask && extracted ? (
                        <div className="settings-card task-food-facts" aria-label="照片识别结果">
                          <div className="setting-row"><span>物品名称</span><strong>{extracted.resourceName || "未识别"}</strong></div>
                          <div className="setting-row"><span>数量</span><strong>{quantityLabel}</strong></div>
                          <div className="setting-row"><span>存放位置</span><strong>{locationLabel}</strong></div>
                          <div className="setting-row"><span>生产日</span><strong>{formatShanghaiCalendarDate(extracted.producedAt) || "未识别"}</strong></div>
                          <div className="setting-row"><span>保质期</span><strong>{shelfLifeLabel(extracted.shelfLifeValue, extracted.shelfLifeUnit)}</strong></div>
                          <div className="setting-row">
                            <span>到期日</span>
                            <strong>
                              {formatShanghaiCalendarDate(extracted.expiresAt) || "未识别"}
                              {extracted.dateSource === "produced_plus_shelf_life" ? " · 程序推算" : ""}
                            </strong>
                          </div>
                          <div className="setting-row"><span>批次</span><strong>{extracted.batchLabel || "未识别"}</strong></div>
                        </div>
                      ) : (
                        <>
                          {task.observation?.rawText && <blockquote>“{task.observation.rawText}”</blockquote>}
                          {extracted && <div className="extraction-line"><span>{extracted.action}</span><strong>{extracted.resourceName || "未知物品"}</strong><span>{extracted.targetSpaceName || "位置待补充"}</span></div>}
                        </>
                      )}
                      {imageTask && extracted?.rawDateText && <blockquote>包装日期原文：“{extracted.rawDateText}”</blockquote>}
                      {ambiguities.length > 0 && (
                        <div className="notice error-notice task-ambiguity-notice" role="alert">
                          <AlertTriangle size={18} />
                          <span>日期识别有疑问：{ambiguities.join("；")}。请编辑后再确认入库。</span>
                        </div>
                      )}
                      {hasStorageAction && (
                        <div className={`task-location-picker ${selectedSpaceId ? "" : "missing"}`}>
                          <label htmlFor={`task-location-${task.id}`}>
                            <span><MapPin size={18} />存放地点</span>
                            <select
                              id={`task-location-${task.id}`}
                              required
                              value={selectedSpaceId}
                              disabled={submitting}
                              aria-describedby={`task-location-help-${task.id}`}
                              onChange={(event) => setTaskSpaceSelections((current) => ({
                                ...current,
                                [task.id]: event.target.value,
                              }))}
                            >
                              <option value="">请选择房间 / 家具 / 储物格</option>
                              {storageSpaces.map((space) => (
                                <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>
                              ))}
                            </select>
                          </label>
                          <small id={`task-location-help-${task.id}`}>
                            {selectedStorageSpace
                              ? <><CheckCircle2 size={15} />确认后存入：{selectedStorageSpace.pathLabel || selectedStorageSpace.name}</>
                              : <><AlertTriangle size={15} />{extracted?.targetSpaceName
                                  ? `${imageTask ? "识别结果" : "对话"}提到“${extracted.targetSpaceName}”，请选择对应的具体储物格。`
                                  : `${imageTask ? "照片" : "对话"}中没有明确地点，请选择具体储物格后确认。`}</>}
                          </small>
                        </div>
                      )}
                      {quickDraft && quickBlockIssue && (
                        <p className="task-confirm-hint">{quickBlockIssue}，可以进入“{imageTask ? "编辑识别结果" : "修改其他内容"}”补充。</p>
                      )}
                      <div className="task-actions">
                        <button type="button" className="ghost-button" onClick={() => void rejectTask(task)} disabled={submitting}><X size={16} /> {imageTask ? "不记录" : "拒绝"}</button>
                        <button type="button" className="ghost-button" onClick={() => editTask(task)} disabled={submitting}><Pencil size={16} /> {imageTask ? "编辑识别结果" : "修改其他内容"}</button>
                        {quickDraft && (
                          <button
                            type="button"
                            className="primary-action"
                            disabled={submitting || Boolean(quickBlockIssue)}
                            title={quickBlockIssue || undefined}
                            onClick={() => void submitTask(task, "accept", quickDraft, CLEAN_FIELDS, false)}
                          >
                            {submitting ? <LoaderCircle className="spin" size={17} /> : <CheckCircle2 size={17} />}
                            {submitting ? (imageTask ? "入库中…" : "确认中…") : (imageTask ? "确认入库" : "确认记录")}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          {failedAiJobs.length > 0 && (
            <section>
              <div className="section-heading"><h2>输入失败</h2><span className="muted">{failedAiJobs.length} 项</span></div>
              <div className="task-list">
                {failedAiJobs.map((job) => (
                  <article className="task-card risk-high" key={job.id}>
                    <div className="task-card-heading"><span className="risk-pill"><Bot size={13} /> {job.kind === "image_inventory" ? "图片" : "文字"}</span><time>{formatDate(job.createdAt)}</time></div>
                    <h3>{job.label}</h3>
                    <p>{job.status === "blocked" ? "AI 尚未配置，原始记录已安全保存" : job.errorMessage || "AI 处理失败"}</p>
                    {job.canRetry && <div className="task-actions"><button type="button" className="ghost-button" disabled={submitting} onClick={() => void retryAiJob(job)}><RotateCcw size={16} /> 重新处理</button></div>}
                  </article>
                ))}
              </div>
            </section>
          )}

          {recommendationCount > 0 && insights && (
            <section>
              <div className="section-heading"><h2>可以顺手优化</h2><span className="muted">{recommendationCount} 项建议</span></div>
              <div className="recommendation-grid">
                {insights.storageSuggestions.map((item) => {
                  const linkedResourceCount = item.resourceIds.filter((resourceId) => (
                    availableResources.some((resource) => resource.id === resourceId)
                  )).length;
                  return (
                    <article className="recommendation-card" key={item.id}>
                      <Sparkles size={20} />
                      <h3>{item.title}</h3>
                      <p>{item.reason}</p>
                      <small>{item.targetSpaceName ? `建议位置：${item.targetSpaceName}` : "打开后选择具体储物格"}</small>
                      <div className="recommendation-card-actions">
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={linkedResourceCount === 0}
                          onClick={() => setSelectedStorageSuggestion(item)}
                        >
                          <MapPin size={17} />
                          {linkedResourceCount > 1 ? `设置 ${linkedResourceCount} 件` : "设置位置"}
                        </button>
                      </div>
                    </article>
                  );
                })}
                {insights.declutter.map((item) => {
                  const resourceAvailable = availableResources.some((resource) => resource.id === item.id);
                  return (
                    <article className="recommendation-card" key={item.id}>
                      <Archive size={20} />
                      <span className="score-badge">{item.score}</span>
                      <h3>{item.name}</h3>
                      <p>{item.reason}</p>
                      <small>建议动作：{declutterActionLabel(item.recommendation)}</small>
                      <div className="recommendation-card-actions">
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={!resourceAvailable}
                          onClick={() => setSelectedDeclutterSuggestion(item)}
                        >
                          <Pencil size={17} /> 查看并处理
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          <details className="advanced-tools">
            <summary>高级输入工具{aiProcessing > 0 ? ` · ${aiProcessing} 项处理中` : ""}</summary>
            <section className="settings-help">
              <h2>小爱历史对话</h2>
              <p className="privacy-note"><ShieldCheck size={17} />只有主动扫描并勾选的内容才会导入。</p>
              <div className="integration-toolbar">
                <label><span>最近天数</span><input type="number" min="1" max="30" value={haDays} onChange={(event) => setHaDays(Math.min(30, Math.max(1, Number(event.target.value) || 1)))} /></label>
                <label><span>显示范围</span><select value={haScope} onChange={(event) => setHaScope(event.target.value as "suspected" | "all")}><option value="suspected">仅疑似物品记录</option><option value="all">全部近期对话</option></select></label>
                <button type="button" className="secondary-button" disabled={haLoading} onClick={() => void scanHaHistory()}>{haLoading ? <LoaderCircle className="spin" size={17} /> : <Inbox size={17} />}{haLoading ? "正在扫描…" : "主动扫描"}</button>
              </div>
              {haHistory && (
                <div className="history-inbox">
                  <div className="history-inbox-summary">
                    <span>读取 {haHistory.counts.all} 条 · 疑似 {haHistory.counts.suspected} 条 · 显示 {haHistory.counts.visible} 条</span>
                    {haHistory.conversations.some((item) => item.ingestionStatus === "new") && <button type="button" onClick={() => {
                      const selectable = haHistory.conversations.filter((item) => item.ingestionStatus === "new").map((item) => item.id);
                      setHaSelected((current) => current.size === selectable.length ? new Set() : new Set(selectable));
                    }}>{haSelected.size > 0 ? "取消全选" : "选择全部新记录"}</button>}
                  </div>
                  <div className="history-conversation-list">
                    {haHistory.conversations.map((conversation) => {
                      const selectable = conversation.ingestionStatus === "new" || conversation.ingestionStatus === "failed";
                      return (
                        <label className={selectable ? "history-conversation" : "history-conversation imported"} key={conversation.id}>
                          <input type="checkbox" disabled={!selectable} checked={haSelected.has(conversation.id)} onChange={(event) => setHaSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(conversation.id); else next.delete(conversation.id);
                            return next;
                          })} />
                          <span><strong>{conversation.sourceLabel}</strong><p>{conversation.text}</p><small>{new Date(conversation.observedAt).toLocaleString("zh-CN")} · {conversation.suspicion.reasons.join("、") || conversation.suspicion.excludedReason || "未命中疑似规则"}</small></span>
                          <i>{conversation.ingestionStatus === "imported" ? "已导入" : conversation.ingestionStatus === "processing" ? "处理中" : conversation.ingestionStatus === "failed" ? "可重试" : `评分 ${conversation.suspicion.score}`}</i>
                        </label>
                      );
                    })}
                    {haHistory.conversations.length === 0 && <div className="empty-inline">当前范围没有可显示的历史对话。</div>}
                  </div>
                  <button type="button" className="primary-action" disabled={haLoading || haSelected.size === 0} onClick={() => void importHaHistory()}>{haLoading ? "正在导入…" : `导入已选 ${haSelected.size} 条`}</button>
                </div>
              )}
            </section>
          </details>
        </>
      )}

      <AppDialog
        open={selectedTask !== null}
        title={selectedTaskIsImage ? "编辑识别结果" : "编辑并确认"}
        description={selectedTaskIsImage
          ? "核对照片里的物品、数量和日期，确认后才会入库。"
          : "可以修改 AI 识别的操作、物品、数量和位置，保存后才会更新家庭状态。"}
        onClose={() => setSelectedTask(null)}
        footer={<><button type="button" className="ghost-button" onClick={() => void resolveTask("reject")} disabled={submitting}>{selectedTaskIsImage ? "不记录" : "拒绝"}</button><button type="submit" form="task-confirm-form" className="primary-action" disabled={submitting}>{submitting ? (selectedTaskIsImage ? "入库中…" : "保存中…") : (selectedTaskIsImage ? "确认入库" : "保存并确认")}</button></>}
      >
        {selectedTaskIsImage && selectedTaskAmbiguities.length > 0 && (
          <div className="notice error-notice" role="alert">
            <AlertTriangle size={18} />
            <span>日期识别有疑问：{selectedTaskAmbiguities.join("；")}。请根据照片修正下方字段。</span>
          </div>
        )}
        <form id="task-confirm-form" className="form-grid two-column" onSubmit={(event) => void resolveTask("accept", event)}>
          <label className="wide"><span>这次要做什么</span><select value={draft.action} onChange={(event) => setDraft((value) => ({ ...value, action: event.target.value as TaskDraft["action"] }))}><option value="create">新增物品</option><option value="move">移动位置</option><option value="adjust_quantity">设置总数量</option><option value="add_quantity">增加库存</option><option value="consume_quantity">消耗库存</option><option value="set_expiry">设置保质期</option></select></label>
          {draft.action === "create" && <label className="wide"><span>物品名称</span><input required value={draft.resourceName} onChange={(event) => setDraft((value) => ({ ...value, resourceName: event.target.value }))} /></label>}
          <label className="wide"><span>{draft.action === "create" ? "关联现有物品（可选）" : "要更新的现有物品"}</span><select required={draft.action !== "create"} value={draft.resourceId} onChange={(event) => setDraft((value) => ({ ...value, resourceId: event.target.value }))}><option value="">{draft.action === "create" ? "作为新物品加入" : "请选择现有物品"}</option>{availableResources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name} · {resource.space?.pathLabel || "位置未知"}</option>)}</select></label>
          {selectedTaskHasFoodFields && draft.action === "create" && <label><span>品牌（可选）</span><input value={draft.brand} onChange={(event) => { setDraft((value) => ({ ...value, brand: event.target.value })); setDirtyFields((value) => ({ ...value, brand: true })); }} /></label>}
          {selectedTaskHasFoodFields && draft.action === "create" && <label><span>包装规格（可选）</span><input value={draft.sizeLabel} onChange={(event) => { setDraft((value) => ({ ...value, sizeLabel: event.target.value })); setDirtyFields((value) => ({ ...value, sizeLabel: true })); }} placeholder="例如：250 mL" /></label>}
          {(draft.action === "create" || draft.action === "adjust_quantity") && <label><span>确认后的总数量</span><input min="0" type="number" value={draft.quantity} onChange={(event) => { setDraft((value) => ({ ...value, quantity: event.target.value })); setDirtyFields((value) => ({ ...value, quantity: true })); }} /></label>}
          {(draft.action === "create" || draft.action === "adjust_quantity") && <label><span>单位</span><input value={draft.unit} onChange={(event) => { setDraft((value) => ({ ...value, unit: event.target.value })); setDirtyFields((value) => ({ ...value, unit: true })); }} /></label>}
          {(draft.action === "add_quantity" || draft.action === "consume_quantity") && <label><span>{draft.action === "add_quantity" ? "本次增加数量" : "本次消耗数量"}</span><input required min="1" type="number" value={draft.quantityDelta} onChange={(event) => { setDraft((value) => ({ ...value, quantityDelta: event.target.value })); setDirtyFields((value) => ({ ...value, quantityDelta: true })); }} /></label>}
          {(draft.action === "add_quantity" || draft.action === "consume_quantity") && <label><span>单位</span><input required value={draft.unit} onChange={(event) => { setDraft((value) => ({ ...value, unit: event.target.value })); setDirtyFields((value) => ({ ...value, unit: true })); }} /></label>}
          {(draft.action === "create" || draft.action === "move") && <label className="wide"><span>存放地点</span><select required value={draft.targetSpaceId} onChange={(event) => { setDraft((value) => ({ ...value, targetSpaceId: event.target.value })); setDirtyFields((value) => ({ ...value, targetSpaceId: true })); }}><option value="" disabled>请选择房间 / 家具 / 储物格</option>{storageSpaces.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>}
          {selectedTaskHasFoodFields && <label><span>生产日（可选）</span><input type="date" value={draft.producedAt} onChange={(event) => { setDraft((value) => ({ ...value, producedAt: event.target.value })); setDirtyFields((value) => ({ ...value, producedAt: true })); }} /></label>}
          {selectedTaskHasFoodFields && <label><span>保质期数值（可选）</span><input min="1" max="10000" type="number" value={draft.shelfLifeValue} onChange={(event) => { setDraft((value) => ({ ...value, shelfLifeValue: event.target.value })); setDirtyFields((value) => ({ ...value, shelfLifeValue: true })); }} placeholder="例如：7" /></label>}
          {selectedTaskHasFoodFields && <label><span>保质期单位</span><select value={draft.shelfLifeUnit} onChange={(event) => { setDraft((value) => ({ ...value, shelfLifeUnit: event.target.value as TaskDraft["shelfLifeUnit"] })); setDirtyFields((value) => ({ ...value, shelfLifeUnit: true })); }}><option value="">未识别</option><option value="day">天</option><option value="month">月</option><option value="year">年</option></select></label>}
          {(draft.action === "create" || draft.action === "set_expiry" || draft.action === "add_quantity") && <label className={draft.action === "add_quantity" || selectedTaskHasFoodFields ? "" : "wide"}><span>{draft.action === "add_quantity" ? "本批次到期日" : draft.dateSource === "produced_plus_shelf_life" ? "到期日（程序推算）" : "到期日"}</span><input type="date" value={draft.expiresAt} onChange={(event) => { setDraft((value) => ({ ...value, expiresAt: event.target.value, dateSource: event.target.value ? "explicit_expiry" : (value.dateSource === "explicit_expiry" ? "none" : value.dateSource) })); setDirtyFields((value) => ({ ...value, expiresAt: true, dateSource: true })); }} /></label>}
          {(draft.action === "add_quantity" || selectedTaskHasFoodFields) && <label><span>批次（可选）</span><input maxLength={120} value={draft.batchLabel} onChange={(event) => { setDraft((value) => ({ ...value, batchLabel: event.target.value })); setDirtyFields((value) => ({ ...value, batchLabel: true })); }} placeholder="包装批号或采购批次" /></label>}
          {(draft.action === "add_quantity" || selectedTaskHasFoodFields) && <label><span>购入日（可选）</span><input type="date" value={draft.acquiredAt} onChange={(event) => { setDraft((value) => ({ ...value, acquiredAt: event.target.value })); setDirtyFields((value) => ({ ...value, acquiredAt: true })); }} /></label>}
          {(draft.action === "add_quantity" || selectedTaskHasFoodFields) && <label><span>开封日（可选）</span><input type="date" value={draft.openedAt} onChange={(event) => { setDraft((value) => ({ ...value, openedAt: event.target.value })); setDirtyFields((value) => ({ ...value, openedAt: true })); }} /></label>}
          {selectedTaskHasFoodFields && <label><span>储存条件（可选）</span><input value={draft.storageCondition} onChange={(event) => { setDraft((value) => ({ ...value, storageCondition: event.target.value })); setDirtyFields((value) => ({ ...value, storageCondition: true })); }} placeholder="例如：0–4℃ 冷藏" /></label>}
          {selectedTaskHasFoodFields && <label><span>开封后保质天数（可选）</span><input min="1" max="10000" type="number" value={draft.openedShelfLifeDays} onChange={(event) => { setDraft((value) => ({ ...value, openedShelfLifeDays: event.target.value })); setDirtyFields((value) => ({ ...value, openedShelfLifeDays: true })); }} /></label>}
          {selectedTaskHasFoodFields && <label className="wide"><span>日期依据</span><select value={draft.dateSource} onChange={(event) => { setDraft((value) => ({ ...value, dateSource: event.target.value as TaskDraft["dateSource"] })); setDirtyFields((value) => ({ ...value, dateSource: true })); }}><option value="">未识别</option><option value="explicit_expiry">包装明确标注到期日</option><option value="produced_plus_shelf_life">生产日 + 保质期推算</option><option value="ambiguous">日期含义仍有疑问</option><option value="none">包装未标明日期</option></select></label>}
          {selectedTaskHasFoodFields && <label className="wide"><span>包装日期原文（可选）</span><textarea rows={2} maxLength={2000} value={draft.rawDateText} onChange={(event) => { setDraft((value) => ({ ...value, rawDateText: event.target.value })); setDirtyFields((value) => ({ ...value, rawDateText: true })); }} placeholder="照片上可见的生产日、保质期或到期日原文" /></label>}
        </form>
      </AppDialog>

      <RecommendationActionDialog
        suggestion={selectedStorageSuggestion}
        resources={availableResources}
        spaces={availableSpaces}
        onClose={() => setSelectedStorageSuggestion(null)}
        onSaved={refreshRecommendations}
      />

      <ResourceEditorDialog
        resource={selectedDeclutterResource}
        spaces={availableSpaces}
        onClose={() => setSelectedDeclutterSuggestion(null)}
        onSaved={refreshRecommendations}
        recommendationNote={selectedDeclutterSuggestion
          ? `断舍离建议：${selectedDeclutterSuggestion.reason}`
          : null}
        allowArchive
        archiveActionLabel={selectedDeclutterSuggestion
          ? declutterArchiveLabel(selectedDeclutterSuggestion.recommendation)
          : null}
        archiveReason={selectedDeclutterSuggestion
          ? `根据断舍离建议已${declutterActionLabel(selectedDeclutterSuggestion.recommendation)}：${selectedDeclutterSuggestion.reason}`.slice(0, 500)
          : null}
      />
    </div>
  );
}
