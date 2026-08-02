"use client";

import { Camera, Check, LoaderCircle, PackagePlus } from "lucide-react";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ResourceItem, SpaceSummary } from "@/components/app-types";
import { spaceTreeLevel } from "@/lib/space-hierarchy";

type QuickAddResourceProps = {
  id?: string;
  onAdvancedRecord?: (spaceId?: string, photo?: File) => void;
  onChanged: () => Promise<void>;
};

async function readJson<T>(response: Response): Promise<T & { error?: string }> {
  return await response.json().catch(() => ({})) as T & { error?: string };
}

export function QuickAddResource({ id, onAdvancedRecord, onChanged }: QuickAddResourceProps) {
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [spaceId, setSpaceId] = useState("");
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const spaceSelectRef = useRef<HTMLSelectElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void Promise.all([
        fetch("/api/spaces", { cache: "no-store" }),
        fetch("/api/resources?limit=500", { cache: "no-store" }),
      ])
        .then(async ([spaceResponse, resourceResponse]) => {
          const [spacePayload, resourcePayload] = await Promise.all([
            readJson<{ spaces?: SpaceSummary[] }>(spaceResponse),
            readJson<{ resources?: ResourceItem[] }>(resourceResponse),
          ]);
          if (!spaceResponse.ok) throw new Error(spacePayload.error || "空间列表暂不可用");
          if (!resourceResponse.ok) throw new Error(resourcePayload.error || "物品列表暂不可用");
          setSpaces(spacePayload.spaces ?? []);
          setResources(resourcePayload.resources ?? []);
        })
        .catch((error: Error) => setMessage(error.message))
        .finally(() => setLoading(false));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!loading) spaceSelectRef.current?.focus();
  }, [loading]);

  const cells = useMemo(
    () => spaces
      .filter((space) => spaceTreeLevel(space, spaces) === "cell")
      .sort((left, right) => (left.pathLabel || left.name).localeCompare(right.pathLabel || right.name, "zh-CN")),
    [spaces],
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !spaceId || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const normalizedName = name.trim().toLocaleLowerCase("zh-CN");
      const existing = resources.find((resource) => (
        resource.currentSpaceId === spaceId
        && resource.name.trim().toLocaleLowerCase("zh-CN") === normalizedName
      ));
      let recordedName = name.trim();
      let quantityMessage = "";
      if (existing?.batchTracked) {
        const response = await fetch(`/api/resources/${existing.id}/batches`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            quantity: 1,
            unit: existing.unit,
            label: "快速记录",
            note: "首页快速记录同名物品，自动增加一件",
          }),
        });
        const payload = await readJson<{ resource?: ResourceItem }>(response);
        if (!response.ok) throw new Error(payload.error || "记录失败");
        if (payload.resource) {
          setResources((current) => current.map((resource) => resource.id === existing.id ? payload.resource! : resource));
          quantityMessage = `，现有 ${payload.resource.quantity} ${payload.resource.unit}`;
        }
        recordedName = existing.name;
      } else if (existing) {
        const response = await fetch(`/api/resources/${existing.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ quantity: existing.quantity + 1 }),
        });
        const payload = await readJson<{ resource?: ResourceItem }>(response);
        if (!response.ok) throw new Error(payload.error || "记录失败");
        if (payload.resource) {
          setResources((current) => current.map((resource) => resource.id === existing.id ? payload.resource! : resource));
          quantityMessage = `，现有 ${payload.resource.quantity} ${payload.resource.unit}`;
        }
        recordedName = existing.name;
      } else {
        const response = await fetch("/api/resources", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            currentSpaceId: spaceId,
            quantity: 1,
            unit: "件",
          }),
        });
        const payload = await readJson<{ resource?: ResourceItem }>(response);
        if (!response.ok) throw new Error(payload.error || "记录失败");
        if (payload.resource) setResources((current) => [payload.resource!, ...current]);
        recordedName = payload.resource?.name || name.trim();
      }
      const target = cells.find((space) => space.id === spaceId);
      setMessage(`已将“${recordedName}”放入${target?.pathLabel || target?.name || "所选空间"}${quantityMessage}`);
      setName("");
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "记录失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      id={id}
      className="quick-add-card compact"
      role="region"
      aria-label="记录物品"
    >
      <form className="quick-add-form" onSubmit={submit}>
        <label className="quick-add-space-field">
          <span className="visually-hidden">存储空间</span>
          <select
            ref={spaceSelectRef}
            id="quick-add-space"
            required
            value={spaceId}
            onChange={(event) => setSpaceId(event.target.value)}
            disabled={loading || saving}
          >
            <option value="">{loading ? "读取中…" : "放在哪儿"}</option>
            {cells.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}
          </select>
        </label>
        <label className="quick-add-name-field">
          <span className="visually-hidden">物品名称</span>
          <input
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="物品名称"
            disabled={saving}
          />
        </label>
        {onAdvancedRecord && (
          <button
            className="quick-add-advanced"
            type="button"
            aria-label="拍照记录物品"
            onClick={() => photoInputRef.current?.click()}
          >
            <Camera size={21} aria-hidden="true" />
          </button>
        )}
        {onAdvancedRecord && (
          <input
            ref={photoInputRef}
            className="visually-hidden"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const selectedPhoto = event.target.files?.[0];
              event.currentTarget.value = "";
              if (selectedPhoto) onAdvancedRecord(spaceId || undefined, selectedPhoto);
            }}
          />
        )}
        <button
          className="quick-add-submit"
          type="submit"
          aria-label={saving ? "正在记录" : "记录物品"}
          disabled={!spaceId || !name.trim() || saving}
        >
          {saving ? <LoaderCircle className="spin" size={20} /> : <PackagePlus size={20} />}
        </button>
      </form>
      {message && <div className="quick-add-message" role="status"><Check size={18} />{message}</div>}
    </section>
  );
}
