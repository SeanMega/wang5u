"use client";

import {
  CalendarClock,
  GripVertical,
  LoaderCircle,
  PackageOpen,
  Refrigerator,
  Snowflake,
} from "lucide-react";
import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ResourceItem, SpaceSummary } from "@/components/app-types";
import { ResourceEditorDialog } from "@/components/resource-editor-dialog";
import { parseFridgeShelfName, sortFridgeShelves } from "@/lib/fridge-layout";
import { spaceTreeLevel } from "@/lib/space-hierarchy";

type FridgeViewProps = {
  onChanged: () => Promise<void>;
};

type DragState = {
  resource: ResourceItem;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
  });
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || "操作失败");
  return payload;
}

function expiryStatus(value?: string | null) {
  if (!value) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const expiry = new Date(value);
  expiry.setHours(0, 0, 0, 0);
  const days = Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) return { label: `过期 ${Math.abs(days)} 天`, tone: "expired" };
  if (days === 0) return { label: "今天到期", tone: "urgent" };
  if (days <= 3) return { label: `${days} 天后到期`, tone: "urgent" };
  return { label: `${days} 天后`, tone: "normal" };
}

export function FridgeView({ onChanged }: FridgeViewProps) {
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [selected, setSelected] = useState<ResourceItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [moving, setMoving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropShelfId, setDropShelfId] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dropShelfRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [spacePayload, resourcePayload] = await Promise.all([
        api<{ spaces: SpaceSummary[] }>("/api/spaces"),
        api<{ resources: ResourceItem[] }>("/api/resources?limit=500"),
      ]);
      setSpaces(spacePayload.spaces);
      setResources(resourcePayload.resources);
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "冰箱暂不可用");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const fridge = useMemo(
    () => spaces.find((space) => (
      spaceTreeLevel(space, spaces) === "furniture"
      && (space.kind === "refrigerator" || space.name.includes("冰箱"))
    )) ?? null,
    [spaces],
  );

  const shelves = useMemo(
    () => fridge
      ? spaces
        .filter((space) => (
          space.parentId === fridge.id
          && spaceTreeLevel(space, spaces) === "cell"
          && parseFridgeShelfName(space.name)?.isStandard
        ))
      : [],
    [fridge, spaces],
  );
  const sortedShelves = useMemo(() => sortFridgeShelves(shelves), [shelves]);
  const chilledShelves = sortedShelves.filter((space) => parseFridgeShelfName(space.name)?.zone === "chilled");
  const frozenShelves = sortedShelves.filter((space) => parseFridgeShelfName(space.name)?.zone === "frozen");
  const shelfIds = useMemo(() => new Set(sortedShelves.map((space) => space.id)), [sortedShelves]);
  const fridgeResources = resources.filter((resource) => resource.currentSpaceId && shelfIds.has(resource.currentSpaceId));
  const resourcesByShelf = useMemo(() => {
    const grouped = new Map<string, ResourceItem[]>();
    for (const resource of fridgeResources) {
      if (!resource.currentSpaceId) continue;
      grouped.set(resource.currentSpaceId, [...(grouped.get(resource.currentSpaceId) ?? []), resource]);
    }
    return grouped;
  }, [fridgeResources]);

  function beginDrag(event: ReactPointerEvent<HTMLButtonElement>, resource: ResourceItem) {
    if (moving) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dropShelfRef.current = null;
    setDropShelfId(null);
    const nextDrag = {
      resource,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
    };
    dragRef.current = nextDrag;
    setDrag(nextDrag);
  }

  function updateDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const currentDrag = dragRef.current;
    if (!currentDrag) return;
    event.preventDefault();
    const distance = Math.hypot(event.clientX - currentDrag.startX, event.clientY - currentDrag.startY);
    if (!currentDrag.active && distance < 8) return;
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const shelfElement = element?.closest("[data-fridge-shelf-id]") as HTMLElement | null;
    const nextShelfId = shelfElement?.dataset.fridgeShelfId ?? null;
    dropShelfRef.current = nextShelfId;
    setDropShelfId(nextShelfId);
    const nextDrag = {
      ...currentDrag,
      x: event.clientX,
      y: event.clientY,
      active: true,
    };
    dragRef.current = nextDrag;
    setDrag(nextDrag);
  }

  function cancelDrag() {
    dragRef.current = null;
    dropShelfRef.current = null;
    setDropShelfId(null);
    setDrag(null);
  }

  async function moveResource(resource: ResourceItem, targetSpaceId: string) {
    if (moving || resource.currentSpaceId === targetSpaceId || !fridge) return;
    const target = sortedShelves.find((space) => space.id === targetSpaceId);
    const previousResources = resources;
    setMoving(true);
    setMessage(null);
    setResources((current) => current.map((item) => (
      item.id === resource.id ? { ...item, currentSpaceId: targetSpaceId } : item
    )));
    try {
      await api(`/api/resources/${resource.id}/move`, {
        method: "POST",
        body: JSON.stringify({
          spaceId: targetSpaceId,
          expectedSpaceId: resource.currentSpaceId,
          containerId: fridge.id,
          note: "通过手机冰箱视图拖动调整层位",
        }),
      });
      await Promise.all([load(), onChanged()]);
      setMessage(`已将“${resource.name}”移到${target?.name || "所选层"}`);
    } catch (error) {
      setResources(previousResources);
      setMessage(error instanceof Error ? error.message : "移动失败");
    } finally {
      setMoving(false);
    }
  }

  function finishDragAt(targetSpaceId: string | null) {
    const currentDrag = dragRef.current;
    if (!currentDrag) return;
    const wasActive = currentDrag.active;
    const resource = currentDrag.resource;
    cancelDrag();
    if (wasActive && targetSpaceId && targetSpaceId !== resource.currentSpaceId) {
      void moveResource(resource, targetSpaceId);
    }
  }

  async function refreshAfterEdit() {
    await Promise.all([load(), onChanged()]);
  }

  function renderShelf(space: SpaceSummary, frozen: boolean) {
    const items = resourcesByShelf.get(space.id) ?? [];
    const highlighted = dropShelfId === space.id;
    return (
      <section
        className={[
          "fridge-shelf",
          frozen ? "frozen" : "chilled",
          highlighted ? "drop-target" : "",
        ].filter(Boolean).join(" ")}
        key={space.id}
        data-fridge-shelf-id={space.id}
        aria-label={`${space.name}，${items.length} 件物品`}
        onMouseUp={() => finishDragAt(space.id)}
      >
        <header>
          <strong>{space.name}</strong>
          <span>{items.length} 件</span>
        </header>
        <div className="fridge-shelf-items">
          {items.map((resource) => {
            const expiry = expiryStatus(resource.expiresAt);
            const dragging = drag?.resource.id === resource.id;
            return (
              <article className={dragging ? "fridge-item dragging" : "fridge-item"} key={resource.id}>
                <button className="fridge-item-main" type="button" onClick={() => setSelected(resource)}>
                  <strong>{resource.name}</strong>
                  <small>{resource.quantity} {resource.unit}</small>
                  {expiry && <span className={`fridge-expiry ${expiry.tone}`}><CalendarClock size={12} />{expiry.label}</span>}
                </button>
                <button
                  className="fridge-drag-handle"
                  type="button"
                  aria-label={`拖动${resource.name}`}
                  title="按住拖到其他层"
                  onPointerDown={(event) => beginDrag(event, resource)}
                  onPointerMove={updateDrag}
                  onPointerUp={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    finishDragAt(dropShelfRef.current);
                  }}
                  onPointerCancel={cancelDrag}
                  onMouseUp={() => finishDragAt(dropShelfRef.current)}
                >
                  <GripVertical size={20} />
                </button>
              </article>
            );
          })}
          {items.length === 0 && <div className="fridge-shelf-empty">拖到这里</div>}
        </div>
      </section>
    );
  }

  if (loading) {
    return <div className="center-state"><LoaderCircle className="spin" size={30} /><p>正在打开冰箱…</p></div>;
  }

  if (!fridge) {
    return <div className="empty-state"><Refrigerator size={34} /><h2>还没有冰箱空间</h2><p>先在储物空间中新增一个“冰箱”家具。</p></div>;
  }

  return (
    <div className="content-stack fridge-view">
      <section className="fridge-overview">
        <span className="fridge-overview-icon"><Refrigerator size={30} /></span>
        <div><p className="eyebrow">{fridge.pathLabel || fridge.name}</p><h2>{fridgeResources.length} 件冰箱物品</h2><p>点物品看详情；按住右侧手柄拖到其他层。</p></div>
      </section>

      {message && <div className="notice" role="status">{message}</div>}

      <section className="fridge-cabinet" aria-label="冰箱结构">
        <div className="fridge-zone-heading chilled"><PackageOpen size={22} /><span><strong>冷藏室</strong><small>5 层 · 短期食品</small></span></div>
        <div className="fridge-zone chilled-zone">
          {chilledShelves.map((space) => renderShelf(space, false))}
        </div>
        <div className="fridge-zone-heading frozen"><Snowflake size={22} /><span><strong>冷冻室</strong><small>2 层 · 长期储存</small></span></div>
        <div className="fridge-zone frozen-zone">
          {frozenShelves.map((space) => renderShelf(space, true))}
        </div>
      </section>

      {sortedShelves.length !== 7 && (
        <div className="notice" role="alert">冰箱层位尚未完整初始化，目前显示 {sortedShelves.length} 层。</div>
      )}

      {drag?.active && (
        <div className="fridge-drag-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          <GripVertical size={17} />{drag.resource.name}
        </div>
      )}
      {moving && <div className="fridge-moving"><LoaderCircle className="spin" size={19} />正在移动…</div>}

      <ResourceEditorDialog
        resource={selected}
        spaces={spaces}
        onClose={() => setSelected(null)}
        onSaved={refreshAfterEdit}
      />
    </div>
  );
}
