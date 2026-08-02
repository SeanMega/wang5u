"use client";

import { CalendarClock, Edit3, LoaderCircle, PackageSearch, Search, WalletCards } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ResourceItem, SpaceSummary } from "@/components/app-types";
import { ResourceEditorDialog } from "@/components/resource-editor-dialog";
import { scoreSearchFields } from "@/lib/fuzzy-search";

type InventoryViewProps = {
  onChanged: () => Promise<void>;
};

async function api<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "读取失败");
  return payload;
}

function expiryLabel(value?: string | null) {
  if (!value) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expiry = new Date(value);
  expiry.setHours(0, 0, 0, 0);
  const days = Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return `已过期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天到期";
  return `${days} 天后到期`;
}

export function InventoryView({ onChanged }: InventoryViewProps) {
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ResourceItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [resourcePayload, spacePayload] = await Promise.all([
        api<{ resources: ResourceItem[] }>("/api/resources?limit=500"),
        api<{ spaces: SpaceSummary[] }>("/api/spaces"),
      ]);
      setResources(resourcePayload.resources);
      setSpaces(spacePayload.spaces);
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "物品清单暂不可用");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const visibleResources = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return resources;
    return resources
      .flatMap((resource) => {
        const score = scoreSearchFields(trimmed, [
          { value: resource.name, weight: 0 },
          { value: resource.brand, weight: 70 },
          { value: resource.category, weight: 90 },
          ...(resource.tags ?? []).map((tag) => ({ value: tag, weight: 110 })),
          { value: resource.space?.pathLabel, weight: 130 },
          { value: resource.notes, weight: 160, fuzzy: false },
        ]);
        return score == null ? [] : [{ resource, score }];
      })
      .sort((left, right) => left.score - right.score
        || left.resource.name.localeCompare(right.resource.name, "zh-CN")
        || left.resource.id.localeCompare(right.resource.id))
      .map(({ resource }) => resource);
  }, [query, resources]);

  async function refreshAfterEdit() {
    await Promise.all([load(), onChanged()]);
  }

  return (
    <div className="content-stack inventory-view">
      <label className="search-box interactive inventory-search">
        <Search size={23} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索物品、位置或标签" aria-label="搜索物品清单" />
      </label>

      {message && <div className="notice" role="alert">{message}</div>}
      {loading ? (
        <div className="center-state"><LoaderCircle className="spin" size={26} /><p>正在读取物品清单…</p></div>
      ) : (
        <section>
          <div className="section-heading">
            <div><p className="eyebrow">全部家庭资源</p><h2>物品清单</h2></div>
            <span className="muted">{visibleResources.length} 项</span>
          </div>
          <div className="inventory-card-list">
            {visibleResources.map((resource) => {
              const expiry = expiryLabel(resource.expiresAt);
              const value = resource.estimatedValueCents ?? resource.purchasePriceCents;
              return (
                <button className="inventory-list-card" type="button" key={resource.id} onClick={() => setSelected(resource)}>
                  <span className="inventory-list-icon"><PackageSearch size={24} /></span>
                  <span className="inventory-list-copy">
                    <strong>{resource.name}</strong>
                    <small>{resource.space?.pathLabel || "位置待补充"} · {resource.quantity} {resource.unit}</small>
                    <span>
                      {expiry && <i className={expiry.startsWith("已过期") || expiry === "今天到期" ? "urgent" : ""}><CalendarClock size={13} />{expiry}</i>}
                      {value != null && <i><WalletCards size={13} />¥{(value / 100).toFixed(2)}</i>}
                    </span>
                  </span>
                  <span className="inventory-edit-icon" aria-hidden="true"><Edit3 size={20} /></span>
                </button>
              );
            })}
            {visibleResources.length === 0 && <div className="empty-inline">没有找到符合条件的物品。</div>}
          </div>
        </section>
      )}

      <ResourceEditorDialog
        resource={selected}
        spaces={spaces}
        onClose={() => setSelected(null)}
        onSaved={refreshAfterEdit}
      />
    </div>
  );
}
