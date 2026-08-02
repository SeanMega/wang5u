"use client";

import { Archive, CalendarClock, LoaderCircle, Minus, Save } from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import type { ResourceItem, SpaceSummary } from "@/components/app-types";
import { spaceTreeLevel } from "@/lib/space-hierarchy";

type ResourceEditorDialogProps = {
  resource: ResourceItem | null;
  spaces: SpaceSummary[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  initialSpaceId?: string | null;
  recommendationNote?: string | null;
  allowArchive?: boolean;
  archiveActionLabel?: string | null;
  archiveReason?: string | null;
};

type Draft = {
  name: string;
  currentSpaceId: string;
  category: string;
  quantity: string;
  unit: string;
  expiresAt: string;
  acquiredAt: string;
  purchasePrice: string;
  estimatedValue: string;
  notes: string;
  minStock: string;
};

type BatchItem = {
  id: string;
  label: string | null;
  quantity: number;
  unit: string;
  producedAt?: string | null;
  shelfLifeValue?: number | null;
  shelfLifeUnit?: "day" | "month" | "year" | null;
  openedShelfLifeDays?: number | null;
  expiresAt: string | null;
  storageCondition?: string | null;
  rawDateText?: string | null;
  dateSource?: BatchDateSource | null;
  archivedAt: string | null;
};

type BatchDateSource = "explicit_expiry" | "produced_plus_shelf_life" | "ambiguous" | "none";

type BatchDraft = {
  producedAt: string;
  shelfLifeValue: string;
  shelfLifeUnit: "" | "day" | "month" | "year";
  openedShelfLifeDays: string;
  expiresAt: string;
  storageCondition: string;
  rawDateText: string;
  dateSource: "" | BatchDateSource;
};

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function dateInput(value?: string | null) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Map(
    shanghaiDateFormatter
      .formatToParts(date)
      .filter((part) => part.type === "year" || part.type === "month" || part.type === "day")
      .map((part) => [part.type, part.value]),
  );
  const year = parts.get("year");
  const month = parts.get("month");
  const day = parts.get("day");
  return year && month && day ? `${year}-${month}-${day}` : "";
}

function datePayload(value: string) {
  return value ? new Date(`${value}T12:00:00+08:00`).toISOString() : null;
}

function batchDraft(batch: BatchItem): BatchDraft {
  return {
    producedAt: dateInput(batch.producedAt),
    shelfLifeValue: batch.shelfLifeValue == null ? "" : String(batch.shelfLifeValue),
    shelfLifeUnit: batch.shelfLifeUnit ?? "",
    openedShelfLifeDays: batch.openedShelfLifeDays == null ? "" : String(batch.openedShelfLifeDays),
    expiresAt: dateInput(batch.expiresAt),
    storageCondition: batch.storageCondition ?? "",
    rawDateText: batch.rawDateText ?? "",
    dateSource: batch.dateSource ?? "",
  };
}

function batchSourceLabel(source?: BatchDateSource | null) {
  if (source === "explicit_expiry") return "包装明确标注";
  if (source === "produced_plus_shelf_life") return "生产日期推算";
  if (source === "ambiguous") return "日期含义待确认";
  if (source === "none") return "包装未提供";
  return "来源未记录";
}

function shelfLifeLabel(batch: BatchItem) {
  if (batch.shelfLifeValue == null || !batch.shelfLifeUnit) return null;
  const unit = batch.shelfLifeUnit === "day" ? "天" : batch.shelfLifeUnit === "month" ? "个月" : "年";
  return `${batch.shelfLifeValue}${unit}`;
}

function resourceDraft(resource: ResourceItem, initialSpaceId?: string | null): Draft {
  return {
    name: resource.name,
    currentSpaceId: initialSpaceId ?? resource.currentSpaceId ?? "",
    category: resource.category ?? "",
    quantity: String(resource.quantity),
    unit: resource.unit,
    expiresAt: dateInput(resource.expiresAt),
    acquiredAt: dateInput(resource.acquiredAt),
    purchasePrice: resource.purchasePriceCents == null ? "" : String(resource.purchasePriceCents / 100),
    estimatedValue: resource.estimatedValueCents == null ? "" : String(resource.estimatedValueCents / 100),
    notes: resource.notes ?? "",
    minStock: resource.minStock == null ? "" : String(resource.minStock),
  };
}

async function api<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "操作失败");
  return payload;
}

export function ResourceEditorDialog({
  resource,
  spaces,
  onClose,
  onSaved,
  initialSpaceId,
  recommendationNote,
  allowArchive,
  archiveActionLabel,
  archiveReason,
}: ResourceEditorDialogProps) {
  if (!resource) return null;
  return (
    <ResourceEditorContent
      key={`${resource.id}:${initialSpaceId ?? ""}:${archiveActionLabel ?? ""}`}
      resource={resource}
      spaces={spaces}
      onClose={onClose}
      onSaved={onSaved}
      initialSpaceId={initialSpaceId}
      recommendationNote={recommendationNote}
      allowArchive={allowArchive}
      archiveActionLabel={archiveActionLabel}
      archiveReason={archiveReason}
    />
  );
}

function ResourceEditorContent({
  resource,
  spaces,
  onClose,
  onSaved,
  initialSpaceId,
  recommendationNote,
  allowArchive = false,
  archiveActionLabel,
  archiveReason,
}: Omit<ResourceEditorDialogProps, "resource"> & { resource: ResourceItem }) {
  const [draft, setDraft] = useState<Draft>(() => resourceDraft(resource, initialSpaceId));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [batches, setBatches] = useState<BatchItem[]>([]);
  const [batchDrafts, setBatchDrafts] = useState<Record<string, BatchDraft>>({});
  const [batchLoading, setBatchLoading] = useState(resource.batchTracked);

  const loadBatches = useCallback(async () => {
    if (!resource.batchTracked) return;
    setBatchLoading(true);
    try {
      const payload = await api<{ batches: BatchItem[] }>(`/api/resources/${resource.id}/batches`);
      setBatches(payload.batches);
      setBatchDrafts(Object.fromEntries(payload.batches.map((batch) => [batch.id, batchDraft(batch)])));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "批次信息读取失败");
    } finally {
      setBatchLoading(false);
    }
  }, [resource.batchTracked, resource.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadBatches(), 0);
    return () => window.clearTimeout(timer);
  }, [loadBatches]);

  const cells = useMemo(
    () => spaces
      .filter((space) => spaceTreeLevel(space, spaces) === "cell")
      .sort((left, right) => (left.pathLabel || left.name).localeCompare(right.pathLabel || right.name, "zh-CN")),
    [spaces],
  );

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft.name.trim() || !draft.currentSpaceId || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const payload: Record<string, unknown> = {
        name: draft.name.trim(),
        currentSpaceId: draft.currentSpaceId,
        category: draft.category.trim() || null,
        acquiredAt: datePayload(draft.acquiredAt),
        purchasePriceCents: draft.purchasePrice === "" ? null : Math.round(Number(draft.purchasePrice) * 100),
        estimatedValueCents: draft.estimatedValue === "" ? null : Math.round(Number(draft.estimatedValue) * 100),
        notes: draft.notes.trim() || null,
        minStock: draft.minStock === "" ? 0 : Number(draft.minStock),
      };
      if (!resource.batchTracked) {
        payload.quantity = Number(draft.quantity);
        payload.unit = draft.unit.trim() || "件";
        payload.expiresAt = datePayload(draft.expiresAt);
      }
      await api(`/api/resources/${resource.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      await onSaved();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function decrementOne() {
    if (resource.quantity <= 0 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/resources/${resource.id}/use`, {
        method: "POST",
        body: JSON.stringify({
          quantityUsed: 1,
          decrementStock: true,
          note: "通过手机物品详情一键使用；批次库存按先到期先使用",
        }),
      });
      await onSaved();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "记录使用失败");
    } finally {
      setBusy(false);
    }
  }

  async function archiveResource() {
    if (
      busy
      || !window.confirm(`归档“${resource.name}”？物品会从当前清单隐藏，但历史会保留且可以恢复。`)
    ) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/resources/${resource.id}`, {
        method: "DELETE",
        body: JSON.stringify({ reason: archiveReason || "通过断舍离建议归档" }),
      });
      await onSaved();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "归档失败");
    } finally {
      setBusy(false);
    }
  }

  function updateBatchDraft(batch: BatchItem, changes: Partial<BatchDraft>) {
    setBatchDrafts((value) => ({
      ...value,
      [batch.id]: { ...(value[batch.id] ?? batchDraft(batch)), ...changes },
    }));
  }

  async function saveBatch(batch: BatchItem) {
    if (busy) return;
    const value = batchDrafts[batch.id] ?? batchDraft(batch);
    const shelfLifeValue = value.shelfLifeValue === "" ? null : Number(value.shelfLifeValue);
    const shelfLifeUnit = value.shelfLifeUnit || null;
    const openedShelfLifeDays = value.openedShelfLifeDays === "" ? null : Number(value.openedShelfLifeDays);
    if ((shelfLifeValue === null) !== (shelfLifeUnit === null)) {
      setMessage("保质期数值和单位需要同时填写，或同时留空");
      return;
    }
    if (shelfLifeValue !== null && (!Number.isInteger(shelfLifeValue) || shelfLifeValue < 1 || shelfLifeValue > 10_000)) {
      setMessage("保质期必须是 1 到 10000 的整数");
      return;
    }
    if (openedShelfLifeDays !== null && (!Number.isInteger(openedShelfLifeDays) || openedShelfLifeDays < 1 || openedShelfLifeDays > 10_000)) {
      setMessage("开封后保质天数必须是 1 到 10000 的整数");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/resources/${resource.id}/batches/${batch.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          producedAt: datePayload(value.producedAt),
          shelfLifeValue,
          shelfLifeUnit,
          openedShelfLifeDays,
          expiresAt: datePayload(value.expiresAt),
          storageCondition: value.storageCondition.trim() || null,
          rawDateText: value.rawDateText.trim() || null,
          dateSource: value.dateSource || null,
          note: "通过手机物品详情更新食品批次信息",
        }),
      });
      await Promise.all([loadBatches(), onSaved()]);
      setMessage(`已更新“${batch.label || "未命名批次"}”的批次信息`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "批次信息保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppDialog
      open
      title={resource.name}
      description={recommendationNote || "点一下即可查看和修改位置、价值、有效期等属性。"}
      onClose={onClose}
      footer={(
        <>
          {resource.quantity > 0 && (
            <button className="ghost-button" type="button" onClick={() => void decrementOne()} disabled={busy}>
              <Minus size={18} /> 用掉 1
            </button>
          )}
          <button className="primary-action" type="submit" form="compact-resource-form" disabled={busy}>
            {busy ? <LoaderCircle className="spin" size={18} /> : <Save size={18} />}
            {busy ? "保存中…" : "保存"}
          </button>
        </>
      )}
    >
      <form id="compact-resource-form" className="form-grid two-column resource-editor-compact" onSubmit={save}>
        {recommendationNote && (
          <div className="recommendation-editor-note wide">{recommendationNote}</div>
        )}
        <label className="wide"><span>物品名称</span><input required maxLength={120} value={draft.name} onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))} /></label>
        <label className="wide"><span>存储位置</span><select required value={draft.currentSpaceId} onChange={(event) => setDraft((value) => ({ ...value, currentSpaceId: event.target.value }))}><option value="">请选择格子</option>{cells.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>
        <label><span>数量</span><input min="0" type="number" disabled={Boolean(resource.batchTracked)} value={draft.quantity} onChange={(event) => setDraft((value) => ({ ...value, quantity: event.target.value }))} /></label>
        <label><span>单位</span><input disabled={Boolean(resource.batchTracked)} value={draft.unit} onChange={(event) => setDraft((value) => ({ ...value, unit: event.target.value }))} /></label>
        <label><span>{resource.batchTracked ? "最近到期日（批次）" : "有效期 / 到期日"}</span><input type="date" disabled={Boolean(resource.batchTracked)} value={draft.expiresAt} onChange={(event) => setDraft((value) => ({ ...value, expiresAt: event.target.value }))} /></label>
        <label><span>类别</span><input value={draft.category} onChange={(event) => setDraft((value) => ({ ...value, category: event.target.value }))} placeholder="食品、工具…" /></label>
        <label><span>购入价（元）</span><input min="0" step="0.01" type="number" value={draft.purchasePrice} onChange={(event) => setDraft((value) => ({ ...value, purchasePrice: event.target.value }))} /></label>
        <label><span>当前估值（元）</span><input min="0" step="0.01" type="number" value={draft.estimatedValue} onChange={(event) => setDraft((value) => ({ ...value, estimatedValue: event.target.value }))} /></label>
        <label><span>购入日</span><input type="date" value={draft.acquiredAt} onChange={(event) => setDraft((value) => ({ ...value, acquiredAt: event.target.value }))} /></label>
        <label><span>最低库存</span><input min="0" type="number" value={draft.minStock} onChange={(event) => setDraft((value) => ({ ...value, minStock: event.target.value }))} /></label>
        <label className="wide"><span>备注</span><textarea rows={3} value={draft.notes} onChange={(event) => setDraft((value) => ({ ...value, notes: event.target.value }))} /></label>
        {resource.batchTracked && (
          <section className="wide compact-batch-editor" aria-labelledby="compact-batch-title">
            <div>
              <span className="compact-batch-icon"><CalendarClock size={18} /></span>
              <span><strong id="compact-batch-title">食品批次</strong><small>生产、保质和到期信息按批次保存，最近日期会自动成为物品到期日。</small></span>
            </div>
            {batchLoading ? (
              <div className="batch-loading"><LoaderCircle className="spin" size={17} /> 正在读取批次…</div>
            ) : (
              <div className="compact-batch-list">
                {batches.filter((batch) => !batch.archivedAt).map((batch) => {
                  const value = batchDrafts[batch.id] ?? batchDraft(batch);
                  const shelfLife = shelfLifeLabel(batch);
                  return (
                    <article key={batch.id}>
                      <span>
                        <strong>{batch.label || "未命名批次"}</strong>
                        <small>{batch.quantity} {batch.unit} · 生产 {dateInput(batch.producedAt) || "未记录"} · 到期 {dateInput(batch.expiresAt) || "未记录"}</small>
                        <small>{shelfLife ? `保质期 ${shelfLife} · ` : ""}{batchSourceLabel(batch.dateSource)}</small>
                      </span>
                      <details className="wide">
                        <summary>查看和编辑批次信息</summary>
                        <div className="form-grid two-column">
                          <label><span>生产日期</span><input aria-label={`${batch.label || "未命名批次"}生产日期`} type="date" value={value.producedAt} onChange={(event) => updateBatchDraft(batch, { producedAt: event.target.value })} /></label>
                          <label><span>到期日</span><input aria-label={`${batch.label || "未命名批次"}到期日`} type="date" value={value.expiresAt} onChange={(event) => updateBatchDraft(batch, { expiresAt: event.target.value })} /></label>
                          <label><span>保质期数值</span><input aria-label={`${batch.label || "未命名批次"}保质期数值`} min="1" max="10000" step="1" inputMode="numeric" type="number" value={value.shelfLifeValue} onChange={(event) => updateBatchDraft(batch, { shelfLifeValue: event.target.value })} placeholder="例如 30" /></label>
                          <label><span>保质期单位</span><select aria-label={`${batch.label || "未命名批次"}保质期单位`} value={value.shelfLifeUnit} onChange={(event) => updateBatchDraft(batch, { shelfLifeUnit: event.target.value as BatchDraft["shelfLifeUnit"] })}><option value="">未记录</option><option value="day">天</option><option value="month">月</option><option value="year">年</option></select></label>
                          <label><span>开封后保质天数</span><input aria-label={`${batch.label || "未命名批次"}开封后保质天数`} min="1" max="10000" step="1" inputMode="numeric" type="number" value={value.openedShelfLifeDays} onChange={(event) => updateBatchDraft(batch, { openedShelfLifeDays: event.target.value })} placeholder="例如 3" /></label>
                          <label><span>日期来源</span><select aria-label={`${batch.label || "未命名批次"}日期来源`} value={value.dateSource} onChange={(event) => updateBatchDraft(batch, { dateSource: event.target.value as BatchDraft["dateSource"] })}><option value="">未记录</option><option value="explicit_expiry">包装明确标注</option><option value="produced_plus_shelf_life">生产日期＋保质期推算</option><option value="ambiguous">日期含义待确认</option><option value="none">包装未提供</option></select></label>
                          <label className="wide"><span>储存条件</span><input aria-label={`${batch.label || "未命名批次"}储存条件`} maxLength={500} value={value.storageCondition} onChange={(event) => updateBatchDraft(batch, { storageCondition: event.target.value })} placeholder="例如 0–4℃ 冷藏" /></label>
                          <label className="wide"><span>包装日期原文</span><textarea aria-label={`${batch.label || "未命名批次"}包装日期原文`} maxLength={2000} rows={2} value={value.rawDateText} onChange={(event) => updateBatchDraft(batch, { rawDateText: event.target.value })} placeholder="保留照片识别到的原文，便于核对" /></label>
                          <button className="ghost-button wide" type="button" onClick={() => void saveBatch(batch)} disabled={busy}>
                            <Save size={15} /> 保存批次
                          </button>
                        </div>
                      </details>
                    </article>
                  );
                })}
                {batches.filter((batch) => !batch.archivedAt).length === 0 && <p className="batch-edit-hint">暂无可编辑批次，可在储物空间的完整物品管理中先入库。</p>}
              </div>
            )}
          </section>
        )}
        {allowArchive && (
          <button className="danger-button wide recommendation-archive-button" type="button" onClick={() => void archiveResource()} disabled={busy}>
            <Archive size={17} /> {archiveActionLabel || "归档此物品"}
          </button>
        )}
        {message && <div className="notice wide" role="alert">{message}</div>}
      </form>
    </AppDialog>
  );
}
