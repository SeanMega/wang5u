/* eslint-disable @next/next/no-img-element -- Direct protected assets avoid exposing the private floorplan through the public image optimizer. */
"use client";

import {
  Check,
  DoorOpen,
  LoaderCircle,
  MapPinned,
  PencilLine,
  Trash2,
} from "lucide-react";
import { MouseEvent, useMemo, useState } from "react";
import type { DashboardData, FloorKey, SpaceSummary } from "@/components/app-types";

type HomeFloorplanProps = {
  homeMap: DashboardData["homeMap"];
  onSpace: (spaceId: string) => void;
  onChanged: () => Promise<void>;
};

function hasPlacement(space: SpaceSummary): space is SpaceSummary & {
  floorKey: FloorKey;
  mapX: number;
  mapY: number;
} {
  return (space.floorKey === "1f" || space.floorKey === "2f")
    && Number.isInteger(space.mapX)
    && Number.isInteger(space.mapY);
}

function toPercent(value: number) {
  return `${value / 100}%`;
}

export function HomeFloorplan({ homeMap, onSpace, onChanged }: HomeFloorplanProps) {
  const [floorKey, setFloorKey] = useState<FloorKey>("1f");
  const [arranging, setArranging] = useState(false);
  const [availableSpaces, setAvailableSpaces] = useState<SpaceSummary[]>(homeMap.markers);
  const [selectedSpaceId, setSelectedSpaceId] = useState(homeMap.markers[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const floor = homeMap.floors.find((item) => item.key === floorKey) ?? homeMap.floors[0];
  const markers = useMemo(
    () => homeMap.markers.filter(hasPlacement).filter((space) => space.floorKey === floorKey),
    [floorKey, homeMap.markers],
  );
  const selectedSpace = availableSpaces.find((space) => space.id === selectedSpaceId) ?? null;

  async function startArranging() {
    setArranging(true);
    setMessage("选择一个空间，再点按户型图中的实际位置。");
    try {
      const response = await fetch("/api/spaces", { cache: "no-store" });
      const payload = await response.json() as { spaces?: SpaceSummary[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "空间列表暂不可用");
      const nextSpaces = payload.spaces ?? [];
      setAvailableSpaces(nextSpaces);
      const initial = nextSpaces.find((space) => space.id === selectedSpaceId) ?? nextSpaces[0];
      setSelectedSpaceId(initial?.id ?? "");
      if (initial?.floorKey === "1f" || initial?.floorKey === "2f") setFloorKey(initial.floorKey);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "空间列表暂不可用");
    }
  }

  async function savePlacement(space: SpaceSummary, nextFloor: FloorKey | null, mapX: number | null, mapY: number | null) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/spaces/${space.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ floorKey: nextFloor, mapX, mapY }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "入口位置保存失败");
      setAvailableSpaces((items) => items.map((item) => item.id === space.id
        ? { ...item, floorKey: nextFloor, mapX, mapY }
        : item));
      await onChanged();
      setMessage(nextFloor ? `已标注“${space.name}”，可以继续点按微调。` : `已从户型图移除“${space.name}”。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "入口位置保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function placeSelected(event: MouseEvent<HTMLDivElement>) {
    if (!arranging || !selectedSpace || busy) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const mapX = Math.round(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)) * 10_000);
    const mapY = Math.round(Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)) * 10_000);
    await savePlacement(selectedSpace, floorKey, mapX, mapY);
  }

  function selectSpace(spaceId: string) {
    setSelectedSpaceId(spaceId);
    const space = availableSpaces.find((item) => item.id === spaceId);
    if (space?.floorKey === "1f" || space?.floorKey === "2f") setFloorKey(space.floorKey);
  }

  return (
    <section className="floorplan-section" aria-labelledby="home-floorplan-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Home Assistant 数字孪生</p>
          <h2 id="home-floorplan-title">我的家</h2>
        </div>
        <button
          className={arranging ? "text-button floorplan-done" : "text-button"}
          type="button"
          onClick={() => {
            if (arranging) {
              setArranging(false);
              setMessage(null);
            } else {
              void startArranging();
            }
          }}
        >
          {arranging ? <Check size={15} /> : <PencilLine size={15} />}
          {arranging ? "完成布置" : "布置入口"}
        </button>
      </div>

      <div className="floorplan-card">
        <div className="floorplan-toolbar" role="tablist" aria-label="选择楼层">
          {homeMap.floors.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={floorKey === item.key}
              className={floorKey === item.key ? "floor-tab active" : "floor-tab"}
              onClick={() => setFloorKey(item.key)}
            >
              {item.label}
              <span>{homeMap.markers.filter((space) => space.floorKey === item.key).length}</span>
            </button>
          ))}
        </div>

        {arranging && (
          <div className="floorplan-arrange-panel">
            <label>
              <span>要标注的空间</span>
              <select value={selectedSpaceId} onChange={(event) => selectSpace(event.target.value)} disabled={busy}>
                <option value="">请选择空间</option>
                {availableSpaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.pathLabel || space.name}{hasPlacement(space) ? ` · ${space.floorKey.toUpperCase()} 已标注` : " · 未标注"}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="floorplan-remove"
              disabled={!selectedSpace || !hasPlacement(selectedSpace) || busy}
              onClick={() => selectedSpace && void savePlacement(selectedSpace, null, null, null)}
            >
              <Trash2 size={15} /> 移除
            </button>
          </div>
        )}

        <div
          className={arranging ? "floorplan-stage arranging" : "floorplan-stage"}
          onClick={(event) => void placeSelected(event)}
          aria-label={`${floor?.label ?? "楼层"}户型图${arranging ? "，点按可放置空间入口" : ""}`}
        >
          {floor && <img src={floor.imageUrl} alt={`${floor.label}全屋灯光开启的俯视户型图`} draggable={false} />}
          {markers.map((space) => (
            <button
              type="button"
              className={[
                "floorplan-marker",
                space.mapX >= 6200 ? "left-facing" : "",
                arranging && selectedSpaceId === space.id ? "selected" : "",
              ].filter(Boolean).join(" ")}
              key={space.id}
              style={{ left: toPercent(space.mapX), top: toPercent(space.mapY) }}
              aria-label={arranging ? `选择并调整${space.name}` : `进入${space.name}`}
              onClick={(event) => {
                event.stopPropagation();
                if (arranging) selectSpace(space.id);
                else onSpace(space.id);
              }}
            >
              <span className="floorplan-marker-icon"><DoorOpen size={17} strokeWidth={2} /></span>
              <span className="floorplan-marker-label">
                <strong>{space.name}</strong>
                <small>{space.resourceCount} 件 · 进入</small>
              </span>
            </button>
          ))}
          {markers.length === 0 && !arranging && (
            <div className="floorplan-empty"><MapPinned size={20} /><span>这一层还没有标注储物空间</span></div>
          )}
          {arranging && busy && <div className="floorplan-saving"><LoaderCircle className="spin" size={17} /> 保存中…</div>}
        </div>

        <div className="floorplan-caption">
          <span><MapPinned size={15} /> {markers.length} 个本层入口</span>
          <span>{arranging ? "选择空间后点按图片即可定位" : "点按绿色入口查看物品"}</span>
        </div>
        {message && <div className="floorplan-message" role="status">{message}</div>}
      </div>
    </section>
  );
}
