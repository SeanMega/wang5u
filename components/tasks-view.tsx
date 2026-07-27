"use client";

import {
  AlertTriangle,
  Bot,
  Check,
  Clock3,
  Inbox,
  LoaderCircle,
  PackageMinus,
  ShieldCheck,
  Sparkles,
  RotateCcw,
  X,
} from "lucide-react";
import Image from "next/image";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import type {
  ConfirmationTask,
  InsightsData,
  ParsedObservation,
  ResourceItem,
  SpaceSummary,
} from "@/components/app-types";

type TasksViewProps = {
  spaces: SpaceSummary[];
  onChanged: () => Promise<void>;
};

type TaskDraft = {
  resourceId: string;
  resourceName: string;
  quantity: string;
  quantityDelta: string;
  unit: string;
  targetSpaceId: string;
  expiresAt: string;
  acquiredAt: string;
  openedAt: string;
  batchLabel: string;
};

type DirtyFields = {
  quantity: boolean;
  quantityDelta: boolean;
  unit: boolean;
  targetSpaceId: boolean;
  expiresAt: boolean;
  acquiredAt: boolean;
  openedAt: boolean;
  batchLabel: boolean;
};

const CLEAN_FIELDS: DirtyFields = {
  quantity: false,
  quantityDelta: false,
  unit: false,
  targetSpaceId: false,
  expiresAt: false,
  acquiredAt: false,
  openedAt: false,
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

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(value));
}

function observationFor(task: ConfirmationTask): ParsedObservation | null {
  return task.observation?.extractedData ?? null;
}

function uniquelyMatchingSpace(spaces: SpaceSummary[], target: string | null | undefined) {
  if (!target) return undefined;
  const pathMatches = spaces.filter((space) => space.pathLabel === target);
  if (pathMatches.length === 1) return pathMatches[0];
  const nameMatches = spaces.filter((space) => space.name === target);
  return nameMatches.length === 1 ? nameMatches[0] : undefined;
}

function uniquelyMatchingResource(resources: ResourceItem[], name: string | null | undefined) {
  if (!name) return undefined;
  const matches = resources.filter((resource) => resource.name === name);
  return matches.length === 1 ? matches[0] : undefined;
}

export function TasksView({ spaces, onChanged }: TasksViewProps) {
  const [tasks, setTasks] = useState<ConfirmationTask[]>([]);
  const [aiJobs, setAiJobs] = useState<AiJobListItem[]>([]);
  const [insights, setInsights] = useState<InsightsData | null>(null);
  const [availableSpaces, setAvailableSpaces] = useState<SpaceSummary[]>(spaces);
  const [availableResources, setAvailableResources] = useState<ResourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<ConfirmationTask | null>(null);
  const [draft, setDraft] = useState<TaskDraft>({
    resourceId: "",
    resourceName: "",
    quantity: "",
    quantityDelta: "",
    unit: "",
    targetSpaceId: "",
    expiresAt: "",
    acquiredAt: "",
    openedAt: "",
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

  const load = useCallback(async (preserveMessage = false) => {
    setLoading(true);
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
      setLoading(false);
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
  const failedAiJobs = aiJobs.filter((job) => job.status === "blocked" || job.status === "failed");
  const aiProcessing = aiJobs.filter((job) => ["pending", "processing", "retry_wait"].includes(job.status)).length;
  const recommendationCount = (insights?.declutter.length ?? 0) + (insights?.storageSuggestions.length ?? 0);
  const totalActionCount = tasks.length + attentionCount + failedAiJobs.length + recommendationCount;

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

  function editTask(task: ConfirmationTask) {
    const extracted = observationFor(task);
    const matchedSpace = extracted?.targetSpaceId
      ? availableSpaces.find((space) => space.id === extracted.targetSpaceId)
      : uniquelyMatchingSpace(availableSpaces, extracted?.targetSpaceName);
    const matchedResource = extracted?.resourceId
      ? availableResources.find((resource) => resource.id === extracted.resourceId)
      : uniquelyMatchingResource(availableResources, extracted?.resourceName);
    setDraft({
      resourceId: matchedResource?.id ?? "",
      resourceName: extracted?.resourceName ?? "",
      quantity: extracted?.quantity == null
        ? (extracted?.action === "adjust_quantity" && matchedResource ? String(matchedResource.quantity) : "")
        : String(extracted.quantity),
      unit: extracted?.unit ?? (extracted?.action === "adjust_quantity" ? matchedResource?.unit ?? "" : extracted?.action === "create" ? "件" : ""),
      targetSpaceId: matchedSpace?.id ?? "",
      expiresAt: extracted?.expiresAt?.slice(0, 10)
        ?? (extracted?.action === "set_expiry" ? matchedResource?.expiresAt?.slice(0, 10) ?? "" : ""),
      quantityDelta: extracted?.quantityDelta == null ? "" : String(extracted.quantityDelta),
      acquiredAt: extracted?.acquiredAt?.slice(0, 10) ?? "",
      openedAt: extracted?.openedAt?.slice(0, 10) ?? "",
      batchLabel: extracted?.batchLabel ?? "",
    });
    setDirtyFields(CLEAN_FIELDS);
    setSelectedTask(task);
  }

  async function resolveTask(action: "accept" | "reject", event?: FormEvent) {
    event?.preventDefault();
    if (!selectedTask || submitting) return;
    const extracted = observationFor(selectedTask);
    if (action === "accept" && extracted?.action !== "create" && !draft.resourceId) {
      setMessage("请选择这次变化对应的现有物品");
      return;
    }
    if (
      action === "accept"
      && (extracted?.action === "add_quantity" || extracted?.action === "consume_quantity")
      && (!Number.isInteger(Number(draft.quantityDelta)) || Number(draft.quantityDelta) <= 0)
    ) {
      setMessage("本次增加或消耗数量必须是大于 0 的整数");
      return;
    }
    if (action === "accept" && draft.acquiredAt && draft.openedAt && draft.openedAt < draft.acquiredAt) {
      setMessage("开封日不能早于购入日");
      return;
    }
    setSubmitting(true);
    setMessage(null);
    try {
      const edits: Record<string, unknown> | undefined = action === "accept" ? {} : undefined;
      if (edits && draft.resourceId) edits.resourceId = draft.resourceId;
      if (edits && extracted?.action === "create") {
        edits.resourceName = draft.resourceName.trim() || undefined;
      }
      if (edits && (extracted?.action === "create" || extracted?.action === "adjust_quantity")) {
        const preservesExisting = extracted.action === "create" && Boolean(draft.resourceId);
        if (!preservesExisting || extracted.quantity !== null || dirtyFields.quantity) {
          edits.quantity = draft.quantity === "" ? undefined : Number(draft.quantity);
        }
        if (!preservesExisting || extracted.unit !== null || dirtyFields.unit) {
          edits.unit = draft.unit.trim() || undefined;
        }
      }
      if (edits && (extracted?.action === "add_quantity" || extracted?.action === "consume_quantity")) {
        edits.quantityDelta = draft.quantityDelta === "" ? undefined : Number(draft.quantityDelta);
        edits.unit = draft.unit.trim() || undefined;
      }
      if (edits && (extracted?.action === "create" || extracted?.action === "move")) {
        const preservesExisting = extracted.action === "create" && Boolean(draft.resourceId);
        if (!preservesExisting || extracted.targetSpaceId || extracted.targetSpaceName || dirtyFields.targetSpaceId) {
          edits.targetSpaceId = draft.targetSpaceId || null;
        }
      }
      if (edits && (extracted?.action === "create" || extracted?.action === "set_expiry")) {
        const preservesExisting = extracted.action === "create" && Boolean(draft.resourceId);
        if (!preservesExisting || extracted.expiresAt || dirtyFields.expiresAt) {
          edits.expiresAt = draft.expiresAt ? new Date(`${draft.expiresAt}T12:00:00+08:00`).toISOString() : null;
        }
      }
      if (edits && extracted?.action === "add_quantity") {
        edits.expiresAt = draft.expiresAt ? new Date(`${draft.expiresAt}T12:00:00+08:00`).toISOString() : null;
        edits.acquiredAt = draft.acquiredAt ? new Date(`${draft.acquiredAt}T12:00:00+08:00`).toISOString() : null;
        edits.openedAt = draft.openedAt ? new Date(`${draft.openedAt}T12:00:00+08:00`).toISOString() : null;
        edits.batchLabel = draft.batchLabel.trim() || null;
      }
      const payload = await api<{ message?: string }>(`/api/tasks/${selectedTask.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action, edits }),
      });
      setSelectedTask(null);
      setMessage(payload.message || (action === "accept" ? "家庭状态已更新" : "已拒绝这条推断"));
      await Promise.all([load(true), onChanged()]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "处理任务失败");
    } finally {
      setSubmitting(false);
    }
  }

  const selectedObservation = selectedTask ? observationFor(selectedTask) : null;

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
          {totalActionCount === 0 && (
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
                  return (
                    <article className={`task-card risk-${task.riskLevel}`} key={task.id}>
                      <div className="task-card-heading">
                        <span className="risk-pill">{task.riskLevel === "high" ? "高风险" : task.riskLevel === "medium" ? "需确认" : "低风险"}</span>
                        <time>{formatDate(task.createdAt)}</time>
                      </div>
                      <h3>{task.title}</h3>
                      <p>{task.summary}</p>
                      {extracted?.mediaAssetId && <Image className="task-evidence" src={`/api/media/${extracted.mediaAssetId}`} alt="本次图片盘点证据" width={520} height={280} unoptimized />}
                      {task.observation?.rawText && <blockquote>“{task.observation.rawText}”</blockquote>}
                      {extracted && <div className="extraction-line"><span>{extracted.action}</span><strong>{extracted.resourceName || "未知物品"}</strong><span>{extracted.targetSpaceName || "位置待补充"}</span></div>}
                      <div className="task-actions">
                        <button type="button" className="ghost-button" onClick={() => void rejectTask(task)} disabled={submitting}><X size={16} /> 拒绝</button>
                        <button type="button" className="primary-action" onClick={() => editTask(task)}><Check size={16} /> 检查并确认</button>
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
                {insights.storageSuggestions.map((item) => <article key={item.id}><Sparkles size={20} /><h3>{item.title}</h3><p>{item.reason}</p></article>)}
                {insights.declutter.map((item) => <article key={item.id}><span className="score-badge">{item.score}</span><h3>{item.name}</h3><p>{item.reason}</p></article>)}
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
        title="确认家庭变化"
        description="请核对 AI 的理解。确认后才会修改正式的家庭资源状态。"
        onClose={() => setSelectedTask(null)}
        footer={<><button type="button" className="ghost-button" onClick={() => void resolveTask("reject")} disabled={submitting}>拒绝</button><button type="submit" form="task-confirm-form" className="primary-action" disabled={submitting}>{submitting ? "处理中…" : "确认更新"}</button></>}
      >
        <form id="task-confirm-form" className="form-grid two-column" onSubmit={(event) => void resolveTask("accept", event)}>
          {selectedObservation?.action === "create" && <label className="wide"><span>物品名称</span><input required value={draft.resourceName} onChange={(event) => setDraft((value) => ({ ...value, resourceName: event.target.value }))} /></label>}
          <label className="wide"><span>{selectedObservation?.action === "create" ? "关联现有物品（可选）" : "要更新的现有物品"}</span><select required={selectedObservation?.action !== "create"} value={draft.resourceId} onChange={(event) => setDraft((value) => ({ ...value, resourceId: event.target.value }))}><option value="">{selectedObservation?.action === "create" ? "作为新物品加入" : "请选择现有物品"}</option>{availableResources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name} · {resource.space?.pathLabel || "位置未知"}</option>)}</select></label>
          {(selectedObservation?.action === "create" || selectedObservation?.action === "adjust_quantity") && <label><span>确认后的总数量</span><input min="0" type="number" value={draft.quantity} onChange={(event) => { setDraft((value) => ({ ...value, quantity: event.target.value })); setDirtyFields((value) => ({ ...value, quantity: true })); }} /></label>}
          {(selectedObservation?.action === "create" || selectedObservation?.action === "adjust_quantity") && <label><span>单位</span><input value={draft.unit} onChange={(event) => { setDraft((value) => ({ ...value, unit: event.target.value })); setDirtyFields((value) => ({ ...value, unit: true })); }} /></label>}
          {(selectedObservation?.action === "add_quantity" || selectedObservation?.action === "consume_quantity") && <label><span>{selectedObservation.action === "add_quantity" ? "本次增加数量" : "本次消耗数量"}</span><input required min="1" type="number" value={draft.quantityDelta} onChange={(event) => { setDraft((value) => ({ ...value, quantityDelta: event.target.value })); setDirtyFields((value) => ({ ...value, quantityDelta: true })); }} /></label>}
          {(selectedObservation?.action === "add_quantity" || selectedObservation?.action === "consume_quantity") && <label><span>单位</span><input required value={draft.unit} onChange={(event) => { setDraft((value) => ({ ...value, unit: event.target.value })); setDirtyFields((value) => ({ ...value, unit: true })); }} /></label>}
          {(selectedObservation?.action === "create" || selectedObservation?.action === "move") && <label className="wide"><span>目标空间</span><select value={draft.targetSpaceId} onChange={(event) => { setDraft((value) => ({ ...value, targetSpaceId: event.target.value })); setDirtyFields((value) => ({ ...value, targetSpaceId: true })); }}><option value="">保持未知 / 稍后补充</option>{availableSpaces.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>}
          {(selectedObservation?.action === "create" || selectedObservation?.action === "set_expiry" || selectedObservation?.action === "add_quantity") && <label className={selectedObservation?.action === "add_quantity" ? "" : "wide"}><span>{selectedObservation?.action === "add_quantity" ? "本批次到期日" : "到期日"}</span><input type="date" value={draft.expiresAt} onChange={(event) => { setDraft((value) => ({ ...value, expiresAt: event.target.value })); setDirtyFields((value) => ({ ...value, expiresAt: true })); }} /></label>}
          {selectedObservation?.action === "add_quantity" && <label><span>批次标签（可选）</span><input maxLength={80} value={draft.batchLabel} onChange={(event) => { setDraft((value) => ({ ...value, batchLabel: event.target.value })); setDirtyFields((value) => ({ ...value, batchLabel: true })); }} placeholder="例如：7 月采购" /></label>}
          {selectedObservation?.action === "add_quantity" && <label><span>购入日（可选）</span><input type="date" value={draft.acquiredAt} onChange={(event) => { setDraft((value) => ({ ...value, acquiredAt: event.target.value })); setDirtyFields((value) => ({ ...value, acquiredAt: true })); }} /></label>}
          {selectedObservation?.action === "add_quantity" && <label><span>开封日（可选）</span><input type="date" value={draft.openedAt} onChange={(event) => { setDraft((value) => ({ ...value, openedAt: event.target.value })); setDirtyFields((value) => ({ ...value, openedAt: true })); }} /></label>}
        </form>
      </AppDialog>
    </div>
  );
}
