"use client";

import { LoaderCircle, MapPin, Save } from "lucide-react";
import { FormEvent, useMemo, useState } from "react";
import { AppDialog } from "@/components/app-dialog";
import type {
  InsightsData,
  ResourceItem,
  SpaceSummary,
} from "@/components/app-types";
import { storageCellSpaces } from "@/lib/observation-location";

type StorageSuggestion = InsightsData["storageSuggestions"][number];

type RecommendationActionDialogProps = {
  suggestion: StorageSuggestion | null;
  resources: ResourceItem[];
  spaces: SpaceSummary[];
  onClose: () => void;
  onSaved: () => Promise<void>;
};

async function api<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "保存失败");
  return payload;
}

export function RecommendationActionDialog({
  suggestion,
  resources,
  spaces,
  onClose,
  onSaved,
}: RecommendationActionDialogProps) {
  if (!suggestion) return null;
  return (
    <RecommendationActionContent
      key={suggestion.id}
      suggestion={suggestion}
      resources={resources}
      spaces={spaces}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function RecommendationActionContent({
  suggestion,
  resources,
  spaces,
  onClose,
  onSaved,
}: Omit<RecommendationActionDialogProps, "suggestion"> & { suggestion: StorageSuggestion }) {
  const cells = useMemo(
    () => storageCellSpaces(spaces)
      .sort((left, right) => (left.pathLabel || left.name).localeCompare(right.pathLabel || right.name, "zh-CN")),
    [spaces],
  );
  const cellIds = useMemo(() => new Set(cells.map((space) => space.id)), [cells]);
  const suggestionResources = useMemo(() => (
    suggestion.resourceIds
      .map((resourceId) => resources.find((resource) => resource.id === resourceId))
      .filter((resource): resource is ResourceItem => Boolean(resource))
  ), [resources, suggestion.resourceIds]);
  const [spaceByResource, setSpaceByResource] = useState<Record<string, string>>(() => (
    Object.fromEntries(suggestionResources.map((resource) => [
      resource.id,
      suggestion.targetSpaceId && cellIds.has(suggestion.targetSpaceId)
        ? suggestion.targetSpaceId
        : resource.currentSpaceId && cellIds.has(resource.currentSpaceId)
          ? resource.currentSpaceId
          : "",
    ]))
  ));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const missingLocation = suggestionResources.some((resource) => !spaceByResource[resource.id]);
  const changedCount = suggestionResources.filter(
    (resource) => spaceByResource[resource.id] !== resource.currentSpaceId,
  ).length;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || suggestionResources.length === 0 || missingLocation) return;
    if (changedCount === 0) {
      setMessage("当前位置已经符合设置，无需重复保存");
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await Promise.all(suggestionResources
        .filter((resource) => spaceByResource[resource.id] !== resource.currentSpaceId)
        .map((resource) => api(`/api/resources/${resource.id}`, {
          method: "PATCH",
          body: JSON.stringify({ currentSpaceId: spaceByResource[resource.id] }),
        })));
      await onSaved();
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "收纳位置保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppDialog
      open
      title="设置收纳位置"
      description="建议位置已预选。你可以逐项调整，保存后建议会按最新家庭状态重新计算。"
      onClose={onClose}
      footer={(
        <>
          <button className="ghost-button" type="button" onClick={onClose} disabled={busy}>取消</button>
          <button
            className="primary-action"
            type="submit"
            form="recommendation-location-form"
            disabled={busy || suggestionResources.length === 0 || missingLocation || changedCount === 0}
          >
            {busy ? <LoaderCircle className="spin" size={18} /> : <Save size={18} />}
            {busy ? "保存中…" : `保存${changedCount > 1 ? ` ${changedCount} 项` : ""}`}
          </button>
        </>
      )}
    >
      <form id="recommendation-location-form" className="recommendation-location-form" onSubmit={save}>
        <div className="recommendation-dialog-summary">
          <MapPin size={19} />
          <span>
            <strong>{suggestion.title}</strong>
            <small>{suggestion.reason}</small>
            {suggestion.targetSpaceName && <small>建议位置：{suggestion.targetSpaceName}</small>}
          </span>
        </div>
        <div className="recommendation-resource-list">
          {suggestionResources.map((resource) => (
            <label className="recommendation-resource-row" key={resource.id}>
              <span>
                <strong>{resource.name}</strong>
                <small>当前：{resource.space?.pathLabel || resource.pathLabel || "位置待补充"}</small>
              </span>
              <select
                required
                value={spaceByResource[resource.id] ?? ""}
                onChange={(event) => setSpaceByResource((current) => ({
                  ...current,
                  [resource.id]: event.target.value,
                }))}
              >
                <option value="">请选择具体储物格</option>
                {cells.map((space) => (
                  <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>
                ))}
              </select>
            </label>
          ))}
          {suggestionResources.length === 0 && (
            <div className="empty-inline">建议关联的物品已发生变化，请关闭后刷新。</div>
          )}
        </div>
        {message && <div className="notice" role="alert">{message}</div>}
      </form>
    </AppDialog>
  );
}
