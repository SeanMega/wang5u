"use client";

import {
  Archive,
  Box,
  ChevronLeft,
  CirclePlus,
  DoorOpen,
  Edit3,
  LoaderCircle,
  MapPin,
  Minus,
  PackageCheck,
  Plus,
  RotateCcw,
  Save,
  Search,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import type { ResourceItem, SearchResult, SpaceSummary } from "@/components/app-types";

type SpacesViewProps = {
  initialSpaces: SpaceSummary[];
  initialSpaceId?: string | null;
  loading: boolean;
  onChanged: () => Promise<void>;
};

type SpaceDetail = SpaceSummary & {
  resources?: ResourceItem[];
  children?: SpaceSummary[];
};

type ResourceDraft = {
  name: string;
  currentSpaceId: string;
  category: string;
  quantity: string;
  unit: string;
  expiresAt: string;
  purchasePrice: string;
  estimatedValue: string;
  acquiredAt: string;
  sizeLabel: string;
  notes: string;
  tags: string;
  minStock: string;
};

type ResourceBatch = {
  id: string;
  label: string | null;
  quantity: number;
  unit: string;
  expiresAt: string | null;
  acquiredAt: string | null;
  openedAt: string | null;
  source: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type BatchInventory = {
  resource: {
    id: string;
    name: string;
    quantity: number;
    unit: string;
    expiresAt: string | null;
    batchTracked: boolean;
  };
  batches: ResourceBatch[];
};

type ReceiveBatchDraft = {
  quantity: string;
  label: string;
  expiresAt: string;
  acquiredAt: string;
  openedAt: string;
};

type BatchEditDraft = {
  label: string;
  expiresAt: string;
};

const emptyResource: ResourceDraft = {
  name: "",
  currentSpaceId: "",
  category: "",
  quantity: "1",
  unit: "件",
  expiresAt: "",
  purchasePrice: "",
  estimatedValue: "",
  acquiredAt: "",
  sizeLabel: "",
  notes: "",
  tags: "",
  minStock: "",
};

const emptyReceiveBatch: ReceiveBatchDraft = {
  quantity: "1",
  label: "",
  expiresAt: "",
  acquiredAt: "",
  openedAt: "",
};

const kindLabels: Record<string, string> = {
  room: "房间",
  cabinet: "柜体",
  drawer: "抽屉",
  shelf: "层板",
  box: "收纳箱",
  refrigerator: "冰箱",
  freezer: "冷冻区",
  other: "其他",
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "操作失败，请稍后重试");
  return payload;
}

function toDateInput(value?: string | null) {
  return value ? value.slice(0, 10) : "";
}

function datePayload(value: string) {
  return value ? new Date(`${value}T12:00:00+08:00`).toISOString() : null;
}

function positiveInteger(value: string, fieldName: string) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2_000_000_000) {
    throw new Error(`${fieldName}必须是大于 0 的整数`);
  }
  return quantity;
}

function formatBatchDate(value?: string | null) {
  if (!value) return "未记录";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "日期无效" : date.toLocaleDateString("zh-CN");
}

function batchSourceLabel(source: string) {
  const labels: Record<string, string> = {
    manual: "手动记录",
    "system-migration": "期初迁移",
    "ai-confirmed": "AI 确认",
  };
  return labels[source] ?? source;
}

function resourceToDraft(resource: ResourceItem): ResourceDraft {
  return {
    name: resource.name,
    currentSpaceId: resource.currentSpaceId ?? "",
    category: resource.category ?? "",
    quantity: String(resource.quantity),
    unit: resource.unit,
    expiresAt: toDateInput(resource.expiresAt),
    purchasePrice: resource.purchasePriceCents == null ? "" : String(resource.purchasePriceCents / 100),
    estimatedValue: resource.estimatedValueCents == null ? "" : String(resource.estimatedValueCents / 100),
    acquiredAt: toDateInput(resource.acquiredAt),
    sizeLabel: resource.sizeLabel ?? "",
    notes: resource.notes ?? "",
    tags: resource.tags?.join("，") ?? "",
    minStock: resource.minStock == null ? "" : String(resource.minStock),
  };
}

function inventoryDraftMatchesResource(draft: ResourceDraft, resource: ResourceItem) {
  return Number(draft.quantity) === resource.quantity
    && (draft.unit.trim() || "件") === resource.unit
    && draft.expiresAt === toDateInput(resource.expiresAt);
}

export function SpacesView({ initialSpaces, initialSpaceId = null, loading, onChanged }: SpacesViewProps) {
  const [spaces, setSpaces] = useState<SpaceSummary[]>(initialSpaces);
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(initialSpaceId);
  const [selectedSpace, setSelectedSpace] = useState<SpaceDetail | null>(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [spaceDialog, setSpaceDialog] = useState<"create" | "edit" | null>(null);
  const [spaceDraft, setSpaceDraft] = useState({ name: "", kind: "cabinet", parentId: "" });
  const [resourceDialog, setResourceDialog] = useState(false);
  const [archiveDialog, setArchiveDialog] = useState(false);
  const [archivedResources, setArchivedResources] = useState<ResourceItem[]>([]);
  const [editingResource, setEditingResource] = useState<ResourceItem | null>(null);
  const [resourceDraft, setResourceDraft] = useState<ResourceDraft>(emptyResource);
  const [batchInventory, setBatchInventory] = useState<BatchInventory | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchMode, setBatchMode] = useState<"receive" | "consume" | null>(null);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [receiveBatchDraft, setReceiveBatchDraft] = useState<ReceiveBatchDraft>(emptyReceiveBatch);
  const [consumeQuantity, setConsumeQuantity] = useState("1");
  const [consumeBatchId, setConsumeBatchId] = useState("");
  const [batchEdits, setBatchEdits] = useState<Record<string, BatchEditDraft>>({});

  const loadSpaces = useCallback(async () => {
    const payload = await api<{ spaces: SpaceSummary[] }>("/api/spaces");
    setSpaces(payload.spaces);
  }, []);

  const loadResources = useCallback(async (spaceId?: string | null) => {
    const url = spaceId ? `/api/resources?spaceId=${encodeURIComponent(spaceId)}` : "/api/resources";
    const payload = await api<{ resources: ResourceItem[] }>(url);
    setResources(payload.resources);
  }, []);

  const loadSpace = useCallback(async (id: string) => {
    const payload = await api<{ space: SpaceDetail }>(`/api/spaces/${id}`);
    setSelectedSpace(payload.space);
    setResources(payload.space.resources ?? []);
  }, []);

  const loadBatchInventory = useCallback(async (resourceId: string) => {
    setBatchLoading(true);
    setBatchError(null);
    try {
      const payload = await api<BatchInventory>(`/api/resources/${resourceId}/batches`);
      setBatchInventory(payload);
      setBatchEdits(Object.fromEntries(payload.batches.map((batch) => [batch.id, {
        label: batch.label ?? "",
        expiresAt: toDateInput(batch.expiresAt),
      }])));
      return payload;
    } catch (error) {
      setBatchInventory(null);
      setBatchError(error instanceof Error ? error.message : "读取批次库存失败");
      return null;
    } finally {
      setBatchLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSpaces().catch((error: Error) => setMessage(error.message)), 0);
    return () => window.clearTimeout(timer);
  }, [loadSpaces]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadResources(selectedSpaceId).catch((error: Error) => setMessage(error.message));
      if (selectedSpaceId) void loadSpace(selectedSpaceId).catch((error: Error) => setMessage(error.message));
      else setSelectedSpace(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadResources, loadSpace, selectedSpaceId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(trimmed)}&limit=30`, { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          const payload = await response.json() as { results?: SearchResult[]; error?: string };
          if (!response.ok) throw new Error(payload.error || "搜索失败");
          setSearchResults(payload.results ?? []);
        })
        .catch((error: Error) => {
          if (error.name !== "AbortError") setMessage(error.message);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const visibleSpaces = useMemo(() => {
    if (!selectedSpaceId) return spaces.filter((space) => !space.parentId);
    return spaces.filter((space) => space.parentId === selectedSpaceId);
  }, [selectedSpaceId, spaces]);

  const currentBatches = useMemo(
    () => batchInventory?.batches.filter((batch) => !batch.archivedAt) ?? [],
    [batchInventory],
  );
  const availableBatches = useMemo(
    () => currentBatches.filter((batch) => batch.quantity > 0),
    [currentBatches],
  );
  const archivedBatches = useMemo(
    () => batchInventory?.batches.filter((batch) => Boolean(batch.archivedAt)) ?? [],
    [batchInventory],
  );

  async function refreshAll() {
    await Promise.all([loadSpaces(), loadResources(selectedSpaceId), onChanged()]);
    if (selectedSpaceId) await loadSpace(selectedSpaceId);
  }

  function openCreateSpace() {
    setSpaceDraft({ name: "", kind: "cabinet", parentId: selectedSpaceId ?? "" });
    setSpaceDialog("create");
  }

  function openEditSpace() {
    if (!selectedSpace) return;
    setSpaceDraft({ name: selectedSpace.name, kind: selectedSpace.kind, parentId: selectedSpace.parentId ?? "" });
    setSpaceDialog("edit");
  }

  async function submitSpace(event: FormEvent) {
    event.preventDefault();
    if (!spaceDraft.name.trim() || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const body = JSON.stringify({
        name: spaceDraft.name.trim(),
        kind: spaceDraft.kind,
        parentId: spaceDraft.parentId || null,
      });
      if (spaceDialog === "edit" && selectedSpaceId) {
        await api(`/api/spaces/${selectedSpaceId}`, { method: "PATCH", body });
        setMessage("空间已更新");
      } else {
        await api("/api/spaces", { method: "POST", body });
        setMessage("空间已创建");
      }
      setSpaceDialog(null);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存空间失败");
    } finally {
      setBusy(false);
    }
  }

  async function archiveSpace() {
    if (!selectedSpaceId || !selectedSpace || busy) return;
    if (!window.confirm(`归档“${selectedSpace.name}”？含有子空间或物品时系统会阻止此操作。`)) return;
    setBusy(true);
    try {
      await api(`/api/spaces/${selectedSpaceId}`, { method: "DELETE" });
      setSelectedSpaceId(null);
      setMessage("空间已归档");
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "归档失败");
    } finally {
      setBusy(false);
    }
  }

  function openCreateResource() {
    setEditingResource(null);
    setResourceDraft({ ...emptyResource, currentSpaceId: selectedSpaceId ?? spaces[0]?.id ?? "" });
    setBatchInventory(null);
    setBatchMode(null);
    setBatchMessage(null);
    setBatchError(null);
    setResourceDialog(true);
  }

  async function openEditResource(resourceOrId: ResourceItem | string) {
    try {
      const resourceId = typeof resourceOrId === "string" ? resourceOrId : resourceOrId.id;
      const resource = (await api<{ resource: ResourceItem }>(`/api/resources/${resourceId}`)).resource;
      setEditingResource(resource);
      setResourceDraft(resourceToDraft(resource));
      setBatchInventory(null);
      setBatchMode(null);
      setBatchMessage(null);
      setBatchError(null);
      setReceiveBatchDraft(emptyReceiveBatch);
      setConsumeQuantity("1");
      setConsumeBatchId("");
      setResourceDialog(true);
      void loadBatchInventory(resource.id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "读取物品失败");
    }
  }

  function resourcePayload(includeInventory = true) {
    const tags = resourceDraft.tags.split(/[，,]/).map((tag) => tag.trim()).filter(Boolean);
    const details = {
      name: resourceDraft.name.trim(),
      category: resourceDraft.category.trim() || null,
      purchasePriceCents: resourceDraft.purchasePrice ? Math.round(Number(resourceDraft.purchasePrice) * 100) : null,
      estimatedValueCents: resourceDraft.estimatedValue ? Math.round(Number(resourceDraft.estimatedValue) * 100) : null,
      currency: "CNY",
      acquiredAt: datePayload(resourceDraft.acquiredAt),
      sizeLabel: resourceDraft.sizeLabel.trim() || null,
      notes: resourceDraft.notes.trim() || null,
      tags,
      minStock: resourceDraft.minStock ? Number(resourceDraft.minStock) : null,
    };
    return includeInventory ? {
      ...details,
      quantity: Number(resourceDraft.quantity || 0),
      unit: resourceDraft.unit.trim() || "件",
      expiresAt: datePayload(resourceDraft.expiresAt),
    } : details;
  }

  async function submitResource(event: FormEvent) {
    event.preventDefault();
    if (!resourceDraft.name.trim() || !resourceDraft.currentSpaceId || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (editingResource) {
        await api(`/api/resources/${editingResource.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...resourcePayload(!editingResource.batchTracked),
            currentSpaceId: resourceDraft.currentSpaceId,
          }),
        });
        setMessage("物品已更新");
      } else {
        await api("/api/resources", {
          method: "POST",
          body: JSON.stringify({ ...resourcePayload(), currentSpaceId: resourceDraft.currentSpaceId }),
        });
        setMessage("物品已加入家庭资源");
      }
      setResourceDialog(false);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存物品失败");
    } finally {
      setBusy(false);
    }
  }

  async function archiveResource() {
    if (!editingResource || busy) return;
    const reason = window.prompt(`为什么归档“${editingResource.name}”？历史记录会保留。`, "不再持有");
    if (reason === null) return;
    setBusy(true);
    try {
      await api(`/api/resources/${editingResource.id}`, {
        method: "DELETE",
        body: JSON.stringify({ reason: reason.trim() || undefined }),
      });
      setResourceDialog(false);
      setMessage("物品已归档");
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "归档失败");
    } finally {
      setBusy(false);
    }
  }

  async function openArchive() {
    setBusy(true);
    try {
      const payload = await api<{ resources: ResourceItem[] }>("/api/resources?includeArchived=true&limit=500");
      setArchivedResources(payload.resources.filter((resource) => resource.archivedAt));
      setArchiveDialog(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "读取归档失败");
    } finally {
      setBusy(false);
    }
  }

  async function restoreResource(resource: ResourceItem) {
    if (busy) return;
    setBusy(true);
    try {
      const originalSpaceIsActive = Boolean(resource.currentSpaceId && spaces.some((space) => space.id === resource.currentSpaceId));
      await api(`/api/resources/${resource.id}/restore`, {
        method: "POST",
        body: JSON.stringify({
          spaceId: originalSpaceIsActive ? resource.currentSpaceId : null,
          reason: "通过归档列表恢复",
        }),
      });
      setArchivedResources((items) => items.filter((item) => item.id !== resource.id));
      setMessage(`已恢复“${resource.name}”`);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "恢复失败");
    } finally {
      setBusy(false);
    }
  }

  async function consumeOne(resource: ResourceItem) {
    if (busy || resource.quantity <= 0) return;
    setBusy(true);
    try {
      await api(`/api/resources/${resource.id}/use`, {
        method: "POST",
        body: JSON.stringify({
          quantityUsed: 1,
          decrementStock: true,
          note: "通过物品清单一键扣减；批次库存按先到期先使用",
        }),
      });
      setMessage(`“${resource.name}”已扣减 1${resource.unit}${resource.batchTracked ? "（先到期批次优先）" : ""}`);
      await refreshAll();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "扣减库存失败");
    } finally {
      setBusy(false);
    }
  }

  async function reloadEditingResource(resourceId: string, preserveDraft = false) {
    const payload = await api<{ resource: ResourceItem }>(`/api/resources/${resourceId}`);
    setEditingResource(payload.resource);
    setResourceDraft((draft) => preserveDraft ? {
      ...draft,
      quantity: String(payload.resource.quantity),
      unit: payload.resource.unit,
      expiresAt: toDateInput(payload.resource.expiresAt),
    } : resourceToDraft(payload.resource));
    await loadBatchInventory(resourceId);
  }

  async function refreshAfterBatchMutation(resourceId: string) {
    await Promise.all([reloadEditingResource(resourceId, true), refreshAll()]);
  }

  async function receiveBatch() {
    if (!editingResource || busy) return;
    setBusy(true);
    setBatchError(null);
    setBatchMessage(null);
    try {
      if (!editingResource.batchTracked && !inventoryDraftMatchesResource(resourceDraft, editingResource)) {
        throw new Error("数量、单位或到期日尚未保存；请先保存物品，再进行批次入库");
      }
      const quantity = positiveInteger(receiveBatchDraft.quantity, "入库数量");
      await api(`/api/resources/${editingResource.id}/batches`, {
        method: "POST",
        body: JSON.stringify({
          quantity,
          unit: editingResource.unit,
          label: receiveBatchDraft.label.trim() || null,
          expiresAt: datePayload(receiveBatchDraft.expiresAt),
          acquiredAt: datePayload(receiveBatchDraft.acquiredAt),
          openedAt: datePayload(receiveBatchDraft.openedAt),
          note: "通过物品详情入库",
        }),
      });
      setReceiveBatchDraft(emptyReceiveBatch);
      setBatchMode(null);
      setBatchMessage(`已入库 ${quantity}${editingResource.unit}；总量和最近到期日已重新计算`);
      await refreshAfterBatchMutation(editingResource.id);
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : "入库失败");
    } finally {
      setBusy(false);
    }
  }

  async function consumeBatch() {
    if (!editingResource || busy) return;
    setBusy(true);
    setBatchError(null);
    setBatchMessage(null);
    try {
      if (!editingResource.batchTracked && !inventoryDraftMatchesResource(resourceDraft, editingResource)) {
        throw new Error("数量、单位或到期日尚未保存；请先保存物品，再使用库存");
      }
      const quantity = positiveInteger(consumeQuantity, "使用数量");
      await api(`/api/resources/${editingResource.id}/batches/consume`, {
        method: "POST",
        body: JSON.stringify({
          quantity,
          unit: editingResource.unit,
          batchId: consumeBatchId || undefined,
          strategy: "fefo",
          note: consumeBatchId ? "通过物品详情使用指定批次" : "通过物品详情按 FEFO 使用",
        }),
      });
      setConsumeQuantity("1");
      setConsumeBatchId("");
      setBatchMode(null);
      setBatchMessage(`已使用 ${quantity}${editingResource.unit}；库存已按先到期先使用扣减`);
      await refreshAfterBatchMutation(editingResource.id);
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : "记录使用失败");
    } finally {
      setBusy(false);
    }
  }

  async function saveBatch(batch: ResourceBatch) {
    if (!editingResource || busy) return;
    const draft = batchEdits[batch.id];
    if (!draft) return;
    setBusy(true);
    setBatchError(null);
    setBatchMessage(null);
    try {
      await api(`/api/resources/${editingResource.id}/batches/${batch.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          label: draft.label.trim() || null,
          expiresAt: datePayload(draft.expiresAt),
          note: "通过物品详情编辑批次",
        }),
      });
      setBatchMessage("批次标签和到期日已更新，总量投影保持一致");
      await refreshAfterBatchMutation(editingResource.id);
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : "保存批次失败");
    } finally {
      setBusy(false);
    }
  }

  async function archiveBatch(batch: ResourceBatch) {
    if (!editingResource || busy) return;
    const impact = batch.quantity > 0
      ? `归档后会从总库存中移除 ${batch.quantity}${batch.unit}`
      : "该批次当前已无库存";
    if (!window.confirm(`归档批次“${batch.label || "未命名批次"}”？${impact}，历史仍会保留。`)) return;
    setBusy(true);
    setBatchError(null);
    setBatchMessage(null);
    try {
      await api(`/api/resources/${editingResource.id}/batches/${batch.id}`, {
        method: "DELETE",
        body: JSON.stringify({ reason: "通过物品详情归档批次" }),
      });
      setBatchMessage("批次已归档，总量和最近到期日已重新计算");
      if (consumeBatchId === batch.id) setConsumeBatchId("");
      await refreshAfterBatchMutation(editingResource.id);
    } catch (error) {
      setBatchError(error instanceof Error ? error.message : "归档批次失败");
    } finally {
      setBusy(false);
    }
  }

  async function runResourceAction(
    url: string,
    body: Record<string, unknown>,
    successMessage: string,
  ) {
    if (!editingResource || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(url, { method: "POST", body: JSON.stringify(body) });
      setMessage(successMessage);
      await Promise.all([reloadEditingResource(editingResource.id), refreshAll()]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function reportLocationIssue() {
    if (!editingResource) return;
    const note = window.prompt("哪里不对？可以填写你记得的线索。", "当前位置与现实不一致");
    if (note === null) return;
    await runResourceAction(
      `/api/resources/${editingResource.id}/location-issue`,
      { note },
      "已加入待确认任务，不会直接改动位置",
    );
  }

  async function handleExpiryAction(action: "used" | "discarded" | "snooze" | "wrong_date") {
    if (!editingResource) return;
    const labels = { used: "标记已使用", discarded: "标记已丢弃", snooze: "延后提醒 3 天", wrong_date: "清除错误日期" };
    if ((action === "discarded" || action === "wrong_date") && !window.confirm(`${labels[action]}“${editingResource.name}”？`)) return;
    await runResourceAction(
      `/api/resources/${editingResource.id}/expiry-action`,
      {
        action,
        quantityUsed: action === "used" ? 1 : undefined,
        snoozeDays: action === "snooze" ? 3 : undefined,
        expiresAt: action === "wrong_date" ? null : undefined,
        note: "通过物品详情处理保质期提醒",
      },
      `${labels[action]}成功`,
    );
  }

  async function undoLatestEvent() {
    if (!editingResource?.events?.[0]) return;
    if (!window.confirm(`撤销最近变化：“${editingResource.events[0].summary}”？`)) return;
    await runResourceAction(
      `/api/events/${editingResource.events[0].id}/undo`,
      {},
      "已通过补偿事件撤销最近变化",
    );
  }

  return (
    <div className="content-stack">
      <label className="search-box interactive">
        <Search size={20} />
        <input
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (!event.target.value.trim()) setSearchResults([]);
          }}
          placeholder="搜索物品、空间或标签"
          aria-label="搜索家庭资源"
        />
      </label>

      {message && <div className="notice" role="status">{message}</div>}

      {query.trim() ? (
        <section>
          <div className="section-heading">
            <h2>搜索结果</h2>
            <span className="muted">{searchResults.length} 条</span>
          </div>
          <div className="result-list">
            {searchResults.length === 0 ? (
              <div className="empty-inline">没有找到“{query.trim()}”，可以直接新增物品。</div>
            ) : searchResults.map((result) => (
              <button
                type="button"
                className="result-row"
                key={`${result.type}-${result.id}`}
                onClick={() => result.type === "space" ? setSelectedSpaceId(result.id) : void openEditResource(result.id)}
              >
                <span className="activity-icon">{result.type === "space" ? <MapPin size={17} /> : <Box size={17} />}</span>
                <span><strong>{result.title}</strong><small>{result.pathLabel || result.subtitle || "家庭资源"}</small></span>
                <span className="result-type">{result.type === "space" ? "空间" : "物品"}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          <section>
            <div className="section-heading">
              <div>
                {selectedSpaceId && (
                  <button type="button" className="back-button" onClick={() => setSelectedSpaceId(selectedSpace?.parentId ?? null)}>
                    <ChevronLeft size={16} /> 上一级
                  </button>
                )}
                <h2>{selectedSpace?.name ?? "家庭空间"}</h2>
                {selectedSpace?.pathLabel && <p className="path-label">{selectedSpace.pathLabel}</p>}
              </div>
              <span className="muted">{resources.length} 件直属物品</span>
            </div>

            {loading ? <LoaderCircle className="spin" /> : (
              <div className="space-list">
                {visibleSpaces.map((space) => (
                  <button type="button" className="space-card clickable" key={space.id} onClick={() => setSelectedSpaceId(space.id)}>
                    <span className="space-card-icon"><Box size={22} strokeWidth={1.7} /></span>
                    <span className="space-card-copy"><strong>{space.name}</strong><small>{space.resourceCount} 件物品 · {space.childCount ?? 0} 个子空间</small></span>
                    <span className="space-card-enter" aria-hidden="true"><DoorOpen size={17} /><em>进入</em></span>
                  </button>
                ))}
                {visibleSpaces.length === 0 && <div className="empty-inline">这里还没有子空间。</div>}
              </div>
            )}
          </section>

          <section>
            <div className="section-heading"><h2>这里的物品</h2><button className="text-button" type="button" onClick={openCreateResource}>快速新增</button></div>
            <div className="resource-list">
              {resources.map((resource) => (
                <article className="resource-card" key={resource.id}>
                  <button type="button" className="resource-main" onClick={() => void openEditResource(resource)}>
                    <span className="activity-icon"><PackageCheck size={17} /></span>
                    <span><strong>{resource.name}</strong><small>{resource.quantity} {resource.unit} · {resource.category || "未分类"}</small></span>
                  </button>
                  <button
                    type="button"
                    className="chip-button"
                    onClick={() => void consumeOne(resource)}
                    disabled={busy || resource.quantity <= 0}
                    aria-label={`使用一${resource.unit}${resource.name}`}
                    title={resource.batchTracked ? "扣减 1，先到期批次优先" : "扣减 1"}
                  >
                    <Minus size={15} /> {resource.quantity > 0 ? "用掉 1" : "已用完"}
                  </button>
                </article>
              ))}
              {resources.length === 0 && <div className="empty-inline">这里还没有物品，先记录第一件吧。</div>}
            </div>
          </section>

          <div className="action-grid">
            <button type="button" className="secondary-button" onClick={openCreateSpace}><CirclePlus size={18} /> 新增空间</button>
            <button type="button" className="primary-action" onClick={openCreateResource}><CirclePlus size={18} /> 新增物品</button>
          </div>

          <button type="button" className="text-button archive-entry" onClick={() => void openArchive()} disabled={busy}><Archive size={16} /> 查看已归档物品</button>

          {selectedSpace && (
            <div className="management-row">
              <button type="button" onClick={openEditSpace}><Edit3 size={16} /> 编辑当前空间</button>
              <button type="button" className="danger-link" onClick={() => void archiveSpace()}><Archive size={16} /> 归档</button>
            </div>
          )}
        </>
      )}

      <AppDialog
        open={spaceDialog !== null}
        title={spaceDialog === "edit" ? "编辑空间" : "新增空间"}
        description="空间可以嵌套，例如房间、柜体、抽屉和收纳盒。"
        onClose={() => setSpaceDialog(null)}
        footer={<><button className="ghost-button" type="button" onClick={() => setSpaceDialog(null)}>取消</button><button className="primary-action" type="submit" form="space-form" disabled={busy}>{busy ? "保存中…" : "保存"}</button></>}
      >
        <form id="space-form" className="form-grid" onSubmit={submitSpace}>
          <label><span>名称</span><input required maxLength={80} value={spaceDraft.name} onChange={(event) => setSpaceDraft((value) => ({ ...value, name: event.target.value }))} placeholder="例如：客厅边柜第二层" /></label>
          <label><span>类型</span><select value={spaceDraft.kind} onChange={(event) => setSpaceDraft((value) => ({ ...value, kind: event.target.value }))}>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label><span>上级空间</span><select value={spaceDraft.parentId} onChange={(event) => setSpaceDraft((value) => ({ ...value, parentId: event.target.value }))}><option value="">家庭根目录</option>{spaces.filter((space) => space.id !== selectedSpaceId).map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>
        </form>
      </AppDialog>

      <AppDialog
        open={archiveDialog}
        title="已归档物品"
        description="恢复后会保留全部历史；若原空间已归档，位置会设为待补充。"
        onClose={() => setArchiveDialog(false)}
        footer={<button className="primary-action" type="button" onClick={() => setArchiveDialog(false)}>完成</button>}
      >
        <div className="resource-list">
          {archivedResources.map((resource) => (
            <article className="resource-card" key={resource.id}>
              <span className="resource-main"><span className="activity-icon"><Archive size={17} /></span><span><strong>{resource.name}</strong><small>{resource.quantity} {resource.unit} · {resource.space?.pathLabel || "位置待补充"}</small></span></span>
              <button type="button" className="chip-button" onClick={() => void restoreResource(resource)} disabled={busy}><RotateCcw size={15} /> 恢复</button>
            </article>
          ))}
          {archivedResources.length === 0 && <div className="empty-inline">目前没有已归档物品。</div>}
        </div>
      </AppDialog>

      <AppDialog
        open={resourceDialog}
        title={editingResource ? "编辑物品" : "新增物品"}
        description="名称和位置是必填项，其余信息可以稍后补充。"
        onClose={() => setResourceDialog(false)}
        footer={<><button className="ghost-button" type="button" onClick={() => setResourceDialog(false)}>取消</button><button className="primary-action" type="submit" form="resource-form" disabled={busy}>{busy ? "保存中…" : editingResource?.batchTracked ? "保存物品信息" : "保存"}</button></>}
      >
        <form id="resource-form" className="form-grid two-column" onSubmit={submitResource}>
          <label className="wide"><span>物品名称</span><input required maxLength={120} value={resourceDraft.name} onChange={(event) => setResourceDraft((value) => ({ ...value, name: event.target.value }))} /></label>
          <label className="wide"><span>所在空间</span><select required value={resourceDraft.currentSpaceId} onChange={(event) => setResourceDraft((value) => ({ ...value, currentSpaceId: event.target.value }))}><option value="">请选择</option>{spaces.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>
          <label><span>{editingResource?.batchTracked ? "总数量（批次投影）" : "数量"}</span><input required min="0" type="number" value={resourceDraft.quantity} disabled={Boolean(editingResource?.batchTracked)} onChange={(event) => setResourceDraft((value) => ({ ...value, quantity: event.target.value }))} /></label>
          <label><span>单位</span><input required value={resourceDraft.unit} disabled={Boolean(editingResource?.batchTracked)} onChange={(event) => setResourceDraft((value) => ({ ...value, unit: event.target.value }))} /></label>
          <label><span>{editingResource?.batchTracked ? "最近到期日（批次投影）" : "到期日"}</span><input type="date" value={resourceDraft.expiresAt} disabled={Boolean(editingResource?.batchTracked)} onChange={(event) => setResourceDraft((value) => ({ ...value, expiresAt: event.target.value }))} /></label>
          <details className="wide resource-more">
            <summary>更多信息（可选）</summary>
            <div className="resource-more-grid">
              <label><span>类别</span><input value={resourceDraft.category} onChange={(event) => setResourceDraft((value) => ({ ...value, category: event.target.value }))} placeholder="食品、工具…" /></label>
              <label><span>尺寸/规格</span><input value={resourceDraft.sizeLabel} onChange={(event) => setResourceDraft((value) => ({ ...value, sizeLabel: event.target.value }))} placeholder="小盒、30cm…" /></label>
              <label><span>购入日</span><input type="date" value={resourceDraft.acquiredAt} onChange={(event) => setResourceDraft((value) => ({ ...value, acquiredAt: event.target.value }))} /></label>
              <label><span>购入价（元）</span><input min="0" step="0.01" type="number" value={resourceDraft.purchasePrice} onChange={(event) => setResourceDraft((value) => ({ ...value, purchasePrice: event.target.value }))} /></label>
              <label><span>当前估值（元）</span><input min="0" step="0.01" type="number" value={resourceDraft.estimatedValue} onChange={(event) => setResourceDraft((value) => ({ ...value, estimatedValue: event.target.value }))} /></label>
              <label><span>最低库存</span><input min="0" type="number" value={resourceDraft.minStock} onChange={(event) => setResourceDraft((value) => ({ ...value, minStock: event.target.value }))} /></label>
              <label><span>标签</span><input value={resourceDraft.tags} onChange={(event) => setResourceDraft((value) => ({ ...value, tags: event.target.value }))} placeholder="常用，易耗" /></label>
              <label className="wide"><span>备注</span><textarea rows={3} value={resourceDraft.notes} onChange={(event) => setResourceDraft((value) => ({ ...value, notes: event.target.value }))} /></label>
            </div>
          </details>
          {editingResource && (
            <details className="wide resource-more">
              <summary>库存与批次</summary>
              <section
                className="resource-batches"
                aria-labelledby="batch-inventory-title"
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || !(event.target as HTMLElement).closest(".batch-inline-form")) return;
                  event.preventDefault();
                  if (batchMode === "receive") void receiveBatch();
                  if (batchMode === "consume") void consumeBatch();
                }}
              >
              <div className="batch-section-heading">
                <div>
                  <h3 id="batch-inventory-title">批次库存</h3>
                  <p>入库后由批次合计总量；使用时默认先扣最近到期批次（FEFO）。</p>
                </div>
                <span className={`batch-status-pill ${editingResource.batchTracked ? "ready" : ""}`}>
                  {editingResource.batchTracked ? "已启用" : "未启用"}
                </span>
              </div>

              {batchLoading && <div className="batch-loading"><LoaderCircle className="spin" size={17} /> 正在读取批次…</div>}
              {batchError && <div className="batch-notice error" role="alert">{batchError}</div>}
              {batchMessage && <div className="batch-notice" role="status">{batchMessage}</div>}

              {batchInventory && (
                <>
                  <div className="batch-projection">
                    <span><strong>{batchInventory.resource.quantity}</strong> {batchInventory.resource.unit}<small>当前总量</small></span>
                    <span><strong>{availableBatches.length}</strong> 个<small>有库存批次</small></span>
                    <span><strong>{formatBatchDate(batchInventory.resource.expiresAt)}</strong><small>最近到期日</small></span>
                  </div>

                  {!batchInventory.resource.batchTracked && (
                    <p className="batch-guidance">
                      首次入库会启用批次管理；现有 {batchInventory.resource.quantity}{batchInventory.resource.unit} 会自动保留为“期初库存”，不会被覆盖。
                    </p>
                  )}

                  <div className="batch-actions">
                    <button
                      className={batchMode === "receive" ? "primary-action" : "ghost-button"}
                      type="button"
                      onClick={() => {
                        setBatchMode((mode) => mode === "receive" ? null : "receive");
                        setBatchError(null);
                      }}
                      disabled={busy}
                    >
                      <Plus size={16} /> 入库
                    </button>
                    <button
                      className={batchMode === "consume" ? "primary-action" : "ghost-button"}
                      type="button"
                      onClick={() => {
                        setBatchMode((mode) => mode === "consume" ? null : "consume");
                        setBatchError(null);
                      }}
                      disabled={busy || batchInventory.resource.quantity <= 0}
                    >
                      <Minus size={16} /> 使用库存
                    </button>
                  </div>

                  {batchMode === "receive" && (
                    <div className="batch-inline-form" aria-label="批次入库">
                      <label><span>入库数量</span><input inputMode="numeric" value={receiveBatchDraft.quantity} onChange={(event) => setReceiveBatchDraft((value) => ({ ...value, quantity: event.target.value }))} placeholder="1" /></label>
                      <label><span>批次标签</span><input maxLength={120} value={receiveBatchDraft.label} onChange={(event) => setReceiveBatchDraft((value) => ({ ...value, label: event.target.value }))} placeholder="例如：7 月采购" /></label>
                      <label><span>到期日</span><input type="date" value={receiveBatchDraft.expiresAt} onChange={(event) => setReceiveBatchDraft((value) => ({ ...value, expiresAt: event.target.value }))} /></label>
                      <label><span>购入日</span><input type="date" value={receiveBatchDraft.acquiredAt} onChange={(event) => setReceiveBatchDraft((value) => ({ ...value, acquiredAt: event.target.value }))} /></label>
                      <label><span>开封日</span><input type="date" value={receiveBatchDraft.openedAt} onChange={(event) => setReceiveBatchDraft((value) => ({ ...value, openedAt: event.target.value }))} /></label>
                      <button className="primary-action" type="button" onClick={() => void receiveBatch()} disabled={busy}>{busy ? "入库中…" : "确认入库"}</button>
                    </div>
                  )}

                  {batchMode === "consume" && (
                    <div className="batch-inline-form consume" aria-label="使用批次库存">
                      <label><span>使用数量</span><input inputMode="numeric" value={consumeQuantity} onChange={(event) => setConsumeQuantity(event.target.value)} placeholder="1" /></label>
                      <label><span>扣减方式</span><select value={consumeBatchId} onChange={(event) => setConsumeBatchId(event.target.value)}><option value="">自动：先到期先使用（推荐）</option>{availableBatches.map((batch) => <option key={batch.id} value={batch.id}>{batch.label || "未命名批次"} · {batch.quantity}{batch.unit} · 到期 {formatBatchDate(batch.expiresAt)}</option>)}</select></label>
                      <p>不指定批次时，系统按到期日、开封日和购入日依次选择；库存不足会阻止操作。</p>
                      <button className="primary-action" type="button" onClick={() => void consumeBatch()} disabled={busy}>{busy ? "记录中…" : "确认使用"}</button>
                    </div>
                  )}

                  <div className="batch-list">
                    {currentBatches.map((batch) => (
                      <article className={`batch-card ${batch.quantity === 0 ? "depleted" : ""}`} key={batch.id}>
                        <div className="batch-card-summary">
                          <span><strong>{batch.label || "未命名批次"}</strong><small>{batchSourceLabel(batch.source)}</small></span>
                          <span><strong>{batch.quantity}</strong> {batch.unit}</span>
                        </div>
                        <p className="batch-meta">到期 {formatBatchDate(batch.expiresAt)} · 购入 {formatBatchDate(batch.acquiredAt)} · 开封 {formatBatchDate(batch.openedAt)}</p>
                        <div className="batch-edit-grid">
                          <label><span>标签</span><input maxLength={120} value={batchEdits[batch.id]?.label ?? ""} onChange={(event) => setBatchEdits((value) => ({ ...value, [batch.id]: { ...(value[batch.id] ?? { expiresAt: toDateInput(batch.expiresAt) }), label: event.target.value } }))} /></label>
                          <label><span>到期日</span><input type="date" value={batchEdits[batch.id]?.expiresAt ?? ""} onChange={(event) => setBatchEdits((value) => ({ ...value, [batch.id]: { ...(value[batch.id] ?? { label: batch.label ?? "" }), expiresAt: event.target.value } }))} /></label>
                        </div>
                        <div className="batch-card-actions">
                          <button className="ghost-button" type="button" onClick={() => void saveBatch(batch)} disabled={busy}><Save size={14} /> 保存批次</button>
                          <button className="danger-button" type="button" onClick={() => void archiveBatch(batch)} disabled={busy}><Archive size={14} /> 归档</button>
                        </div>
                      </article>
                    ))}
                    {currentBatches.length === 0 && batchInventory.resource.batchTracked && <div className="empty-inline">目前没有可管理的批次，可以通过“入库”补充库存。</div>}
                  </div>

                  {archivedBatches.length > 0 && (
                    <details className="archived-batches">
                      <summary>查看已归档批次（{archivedBatches.length}）</summary>
                      <ul>{archivedBatches.map((batch) => <li key={batch.id}><span>{batch.label || "未命名批次"}</span><small>{batch.quantity}{batch.unit} · 归档于 {formatBatchDate(batch.archivedAt)}</small></li>)}</ul>
                    </details>
                  )}
                </>
              )}
              </section>
            </details>
          )}
          {editingResource && (
            <section className="wide resource-operations">
              <h3>快捷处理</h3>
              <div className="operation-grid">
                <button className="ghost-button" type="button" onClick={() => void runResourceAction(`/api/resources/${editingResource.id}/found`, { confidence: 100, note: "通过界面确认找到" }, "已确认当前位置") } disabled={busy}>确认找到</button>
                <button className="ghost-button" type="button" onClick={() => void reportLocationIssue()} disabled={busy}>位置不对</button>
                {editingResource.expiresAt && <button className="ghost-button" type="button" onClick={() => void handleExpiryAction("used")} disabled={busy}>已使用 1 {editingResource.unit}</button>}
                {editingResource.expiresAt && <button className="ghost-button" type="button" onClick={() => void handleExpiryAction("snooze")} disabled={busy}>稍后提醒</button>}
                {editingResource.expiresAt && !editingResource.batchTracked && <button className="ghost-button" type="button" onClick={() => void handleExpiryAction("wrong_date")} disabled={busy}>日期错误</button>}
                {editingResource.expiresAt && <button className="danger-button" type="button" onClick={() => void handleExpiryAction("discarded")} disabled={busy}>已丢弃</button>}
              </div>
            </section>
          )}
          {editingResource?.events && editingResource.events.length > 0 && (
            <details className="wide resource-more">
              <summary>最近变化</summary>
              <section className="resource-history">
                <div>{editingResource.events[0].canUndo && <button type="button" onClick={() => void undoLatestEvent()} disabled={busy}>撤销最近一次</button>}</div>
                <ol>{editingResource.events.slice(0, 8).map((event) => <li key={event.id}><span>{event.summary}</span><time>{new Date(event.occurredAt).toLocaleString("zh-CN")}</time></li>)}</ol>
              </section>
            </details>
          )}
          {editingResource && <button className="danger-button wide" type="button" onClick={() => void archiveResource()} disabled={busy}><Archive size={16} /> 归档此物品</button>}
        </form>
      </AppDialog>
    </div>
  );
}
