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
import { furnitureGroupsByRoom } from "@/lib/space-hierarchy";

type HomeFloorplanProps = {
  homeMap: DashboardData["homeMap"];
  onSpace: (spaceId: string) => void;
  onChanged: () => Promise<void>;
  activeSpaceId?: string | null;
  highlightedItemsBySpace?: Readonly<Record<string, readonly string[]>>;
  embedded?: boolean;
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

function roomNameFromPath(space: SpaceSummary) {
  const parts = (space.pathLabel || "").split(" / ").filter(Boolean);
  return parts[0] === "家" ? parts[1] || "未分房间" : parts[0] || "未分房间";
}

export function HomeFloorplan({
  homeMap,
  onSpace,
  onChanged,
  activeSpaceId = null,
  highlightedItemsBySpace,
  embedded = false,
}: HomeFloorplanProps) {
  const [arranging, setArranging] = useState(false);
  const [availableSpaces, setAvailableSpaces] = useState<SpaceSummary[]>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const placedMarkers = useMemo(() => homeMap.markers.filter(hasPlacement), [homeMap.markers]);
  const furnitureGroups = useMemo(
    () => furnitureGroupsByRoom(availableSpaces),
    [availableSpaces],
  );
  const selectedSpace = availableSpaces.find((space) => space.id === selectedSpaceId) ?? null;

  async function startArranging() {
    setArranging(true);
    setMessage("选择一个家具，再点按户型图中的实际位置。");
    try {
      const response = await fetch("/api/spaces", { cache: "no-store" });
      const payload = await response.json() as { spaces?: SpaceSummary[]; error?: string };
      if (!response.ok) throw new Error(payload.error || "空间列表暂不可用");
      const allSpaces = payload.spaces ?? [];
      const nextFurniture = furnitureGroupsByRoom(allSpaces).flatMap((group) => group.furniture);
      setAvailableSpaces(allSpaces);
      const initial = nextFurniture.find((space) => space.id === selectedSpaceId) ?? nextFurniture[0];
      setSelectedSpaceId(initial?.id ?? "");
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

  async function placeSelected(event: MouseEvent<HTMLDivElement>, targetFloorKey: FloorKey) {
    if (!arranging || !selectedSpace || busy) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const mapX = Math.round(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)) * 10_000);
    const mapY = Math.round(Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)) * 10_000);
    await savePlacement(selectedSpace, targetFloorKey, mapX, mapY);
  }

  function selectSpace(spaceId: string) {
    setSelectedSpaceId(spaceId);
  }

  function toggleArranging() {
    if (arranging) {
      setArranging(false);
      setMessage(null);
    } else {
      void startArranging();
    }
  }

  const arrangementButton = (
    <button
      className={arranging ? "text-button floorplan-done" : "text-button"}
      type="button"
      onClick={toggleArranging}
    >
      {arranging ? <Check size={17} /> : <PencilLine size={17} />}
      {arranging ? "完成布置" : "布置入口"}
    </button>
  );

  return (
    <section
      className={embedded ? "floorplan-section embedded" : "floorplan-section"}
      aria-labelledby={embedded ? undefined : "home-floorplan-title"}
      aria-label={embedded ? "家庭户型图" : undefined}
    >
      {!embedded && (
        <div className="section-heading">
          <div>
            <p className="eyebrow">Home Assistant 数字孪生</p>
            <h2 id="home-floorplan-title">我的家</h2>
          </div>
          {arrangementButton}
        </div>
      )}
      <div className="floorplan-card">
        {arranging && (
          <div className="floorplan-arrange-panel">
            <div className="floorplan-space-picker">
              <span className="floorplan-space-picker-title">要标注的家具</span>
              <div className="floorplan-space-list" role="group" aria-label="要标注的家具">
                {furnitureGroups.map(({ room, furniture }) => (
                  <section className="floorplan-space-group" key={room.id} aria-label={room.name}>
                    <h3>{room.name}</h3>
                    <div>
                      {furniture.map((space) => {
                        const placed = hasPlacement(space);
                        const selected = selectedSpaceId === space.id;
                        return (
                          <button
                            key={space.id}
                            type="button"
                            aria-pressed={selected}
                            aria-label={`${room.name}，${space.name}，${placed ? "已标注" : "未标注"}`}
                            className={[
                              "floorplan-space-option",
                              placed ? "placed" : "unplaced",
                              selected ? "selected" : "",
                            ].filter(Boolean).join(" ")}
                            disabled={busy}
                            onClick={() => selectSpace(space.id)}
                          >
                            <strong>{space.name}</strong>
                            <small>{placed ? `${space.floorKey.toUpperCase()} 已标注` : "未标注"}</small>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
                {furnitureGroups.length === 0 && <div className="empty-inline">还没有可标注的家具。</div>}
              </div>
            </div>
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

        <div className="floorplan-floors">
          {homeMap.floors.map((floor) => {
            const floorMarkers = placedMarkers.filter((space) => space.floorKey === floor.key);
            const headingId = `floorplan-floor-${floor.key}`;
            return (
              <section className="floorplan-floor" key={floor.key} aria-labelledby={headingId}>
                <header className="floorplan-floor-heading">
                  <strong id={headingId}>{floor.label}</strong>
                  <span>{floorMarkers.length} 个家具</span>
                </header>
                <div
                  className={arranging ? "floorplan-stage arranging" : "floorplan-stage"}
                  onClick={(event) => void placeSelected(event, floor.key)}
                  aria-label={`${floor.label}户型图${arranging ? "，点按可放置空间入口" : ""}`}
                >
                  <img src={floor.imageUrl} alt={`${floor.label}全屋灯光开启的俯视户型图`} draggable={false} />
                  {floorMarkers.map((space) => {
                    const matchedItems = highlightedItemsBySpace?.[space.id] ?? [];
                    const searchHighlighted = matchedItems.length > 0 && !arranging;
                    const inlineOpen = activeSpaceId === space.id && !arranging;
                    return (
                      <button
                        type="button"
                        id={`floorplan-marker-${space.id}`}
                        className={[
                          "floorplan-marker",
                          space.mapX >= 6200 ? "left-facing" : "",
                          arranging && selectedSpaceId === space.id ? "selected" : "",
                          inlineOpen ? "open" : "",
                          searchHighlighted ? "search-highlighted" : "",
                        ].filter(Boolean).join(" ")}
                        key={space.id}
                        data-space-id={space.id}
                        data-search-match={searchHighlighted ? "true" : undefined}
                        style={{ left: toPercent(space.mapX), top: toPercent(space.mapY) }}
                        aria-expanded={arranging ? undefined : inlineOpen}
                        aria-controls={arranging ? undefined : `home-furniture-panel-${space.id}`}
                        aria-label={arranging
                          ? `选择并调整${space.name}`
                          : inlineOpen
                            ? `收起${space.name}物品`
                          : searchHighlighted
                            ? `查找结果：${matchedItems.join("、")}，位于${space.name}`
                            : `查看${space.name}物品`}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (arranging) selectSpace(space.id);
                          else onSpace(space.id);
                        }}
                      >
                        <span className="floorplan-marker-icon"><DoorOpen size={17} strokeWidth={2} /></span>
                        <span className="floorplan-marker-label">
                          <small className="floorplan-marker-room">{roomNameFromPath(space)}</small>
                          <strong>{space.name}</strong>
                        </span>
                      </button>
                    );
                  })}
                  {floorMarkers.length === 0 && !arranging && (
                    <div className="floorplan-empty"><MapPinned size={20} /><span>这一层还没有标注家具</span></div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        {arranging && busy && <div className="floorplan-busy-note"><LoaderCircle className="spin" size={17} /> 保存中…</div>}

        <div className="floorplan-caption">
          <span><MapPinned size={15} /> 两层共 {placedMarkers.length} 个家具入口</span>
          {embedded
            ? arrangementButton
            : <span>{arranging ? "选择家具后点按图片即可定位" : "点按绿色入口查看物品"}</span>}
        </div>
        {message && <div className="floorplan-message" role="status">{message}</div>}
      </div>
    </section>
  );
}
