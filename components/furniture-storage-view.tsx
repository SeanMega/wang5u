"use client";

import {
  ArrowDown,
  ArrowUp,
  Box,
  Edit3,
  LayoutGrid,
  Maximize2,
  Minus,
  PackagePlus,
  Plus,
  Save,
  X,
} from "lucide-react";
import { CSSProperties, useMemo, useState } from "react";
import type { ResourceItem, SpaceSummary } from "@/components/app-types";
import {
  cycleGridCellSpan,
  moveGridCell,
  normalizeGridCells,
  normalizeGridColumns,
  type GridLayoutDraftCell,
} from "@/lib/space-grid-layout";

type FurnitureStorageViewProps = {
  furniture: SpaceSummary;
  room?: SpaceSummary | null;
  cells: SpaceSummary[];
  resources: ResourceItem[];
  busy: boolean;
  onBack: () => void;
  onChanged: () => Promise<void>;
  onEditFurniture: () => void;
  onEditCell: (cell: SpaceSummary) => void;
  onAddCell: () => void;
  onAddResource: (cellId?: string) => void;
  onOpenResource: (resource: ResourceItem) => void;
  onConsumeOne: (resource: ResourceItem) => void;
};

async function saveLayout(furnitureId: string, columns: number, cells: GridLayoutDraftCell[]) {
  const response = await fetch(`/api/spaces/${furnitureId}/layout`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      columns,
      cells: cells.map((cell, order) => ({ id: cell.id, order, span: cell.span })),
    }),
  });
  const payload = await response.json() as { error?: string };
  if (!response.ok) throw new Error(payload.error || "布局保存失败");
}

function dateLabel(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `到期 ${date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}`;
}

export function FurnitureStorageView({
  furniture,
  room,
  cells,
  resources,
  busy,
  onBack,
  onChanged,
  onEditFurniture,
  onEditCell,
  onAddCell,
  onAddResource,
  onOpenResource,
  onConsumeOne,
}: FurnitureStorageViewProps) {
  const savedColumns = normalizeGridColumns(furniture.layoutColumns);
  const [editingLayout, setEditingLayout] = useState(false);
  const [columns, setColumns] = useState(savedColumns);
  const [draftCells, setDraftCells] = useState<Array<SpaceSummary & GridLayoutDraftCell>>(() => normalizeGridCells(cells, savedColumns));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const resourcesByCell = useMemo(() => {
    const result = new Map<string, ResourceItem[]>();
    for (const resource of resources) {
      if (!resource.currentSpaceId) continue;
      result.set(resource.currentSpaceId, [...(result.get(resource.currentSpaceId) ?? []), resource]);
    }
    return result;
  }, [resources]);

  const displayedCells = editingLayout ? draftCells : normalizeGridCells(cells, savedColumns);
  const displayedColumns = editingLayout ? columns : savedColumns;
  const totalResources = displayedCells.reduce((sum, cell) => sum + (resourcesByCell.get(cell.id)?.length ?? 0), 0);

  function startLayoutEditing() {
    setColumns(savedColumns);
    setDraftCells(normalizeGridCells(cells, savedColumns));
    setMessage(null);
    setEditingLayout(true);
  }

  function changeColumns(nextColumns: number) {
    const safeColumns = normalizeGridColumns(nextColumns);
    setColumns(safeColumns);
    setDraftCells((items) => items.map((cell) => ({ ...cell, span: Math.min(cell.span, safeColumns) })));
  }

  async function persistLayout() {
    if (saving || busy) return;
    setSaving(true);
    setMessage(null);
    try {
      await saveLayout(furniture.id, columns, draftCells);
      setEditingLayout(false);
      setMessage("格子布局已保存");
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "布局保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="furniture-storage-view" aria-labelledby="furniture-storage-title">
      <header className="furniture-storage-header">
        <button className="furniture-storage-back" type="button" onClick={onBack}>
          <X size={19} />
          <span>收起</span>
        </button>
        <div className="furniture-storage-heading">
          <p>{room?.name || "家中空间"}</p>
          <h2 id="furniture-storage-title">{furniture.name}</h2>
          <span>{displayedCells.length} 个格子 · {totalResources} 种物品</span>
        </div>
        <button className="furniture-storage-edit" type="button" aria-label={`编辑${furniture.name}`} onClick={onEditFurniture}>
          <Edit3 size={18} />
        </button>
      </header>

      {message && <div className="furniture-storage-message" role="status">{message}</div>}

      {editingLayout && (
        <div className="furniture-layout-editor" aria-label="编辑格子布局">
          <div className="furniture-layout-editor-heading">
            <span><LayoutGrid size={18} /> 每行格数</span>
            <div className="furniture-layout-columns" role="group" aria-label="每行格数">
              {[1, 2, 3, 4].map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={columns === value}
                  className={columns === value ? "active" : ""}
                  onClick={() => changeColumns(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
          <p>用上下键调整顺序；“加宽”可让格子横跨更多列。</p>
        </div>
      )}

      <div
        className={editingLayout ? "furniture-cell-grid editing" : "furniture-cell-grid"}
        style={{ "--furniture-grid-columns": displayedColumns } as CSSProperties}
      >
        {displayedCells.map((cell, index) => {
          const cellResources = resourcesByCell.get(cell.id) ?? [];
          return (
            <article
              className="furniture-cell-card"
              style={{ gridColumn: `span ${Math.min(cell.span, displayedColumns)}` }}
              key={cell.id}
            >
              {editingLayout ? (
                <div className="furniture-cell-layout-controls">
                  <div><Box size={19} /><strong>{cell.name}</strong></div>
                  <span>第 {index + 1} 格 · 占 {cell.span} 列</span>
                  <div className="furniture-cell-layout-actions">
                    <button type="button" aria-label={`${cell.name}向前移动`} disabled={index === 0} onClick={() => setDraftCells((items) => moveGridCell(items, cell.id, -1))}><ArrowUp size={17} /></button>
                    <button type="button" aria-label={`${cell.name}向后移动`} disabled={index === displayedCells.length - 1} onClick={() => setDraftCells((items) => moveGridCell(items, cell.id, 1))}><ArrowDown size={17} /></button>
                    <button type="button" aria-label={`调整${cell.name}宽度`} onClick={() => setDraftCells((items) => cycleGridCellSpan(items, cell.id, columns))}><Maximize2 size={17} /><span>加宽</span></button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className="furniture-cell-summary"
                  >
                    <span className="furniture-cell-title"><Box size={19} /><strong>{cell.name}</strong></span>
                    <span className="furniture-cell-count">{cellResources.length} 种</span>
                  </div>

                  <div className="furniture-cell-contents">
                    {cellResources.map((resource) => (
                      <article className="furniture-item-row" key={resource.id}>
                        <button type="button" className="furniture-item-main" onClick={() => onOpenResource(resource)}>
                          <strong>{resource.name}</strong>
                          <small>{resource.quantity} {resource.unit}{dateLabel(resource.expiresAt) ? ` · ${dateLabel(resource.expiresAt)}` : ""}</small>
                        </button>
                        <button
                          type="button"
                          className="furniture-item-use"
                          onClick={() => onConsumeOne(resource)}
                          disabled={busy || resource.quantity <= 0}
                          aria-label={`使用一${resource.unit}${resource.name}`}
                        >
                          <Minus size={15} /> 1
                        </button>
                      </article>
                    ))}
                    {cellResources.length === 0 && <p className="furniture-cell-empty">这里还没有物品。</p>}
                    <div className="furniture-cell-actions">
                      <button type="button" onClick={() => onAddResource(cell.id)}><PackagePlus size={17} /> 放入物品</button>
                      <button type="button" onClick={() => onEditCell(cell)}><Edit3 size={16} /> 编辑格子</button>
                    </div>
                  </div>
                </>
              )}
            </article>
          );
        })}

        {displayedCells.length === 0 && (
          <button className="furniture-grid-empty" type="button" onClick={onAddCell}>
            <Plus size={22} />
            <strong>建立第一个格子</strong>
            <span>物品会存放在具体格子中</span>
          </button>
        )}
      </div>

      <footer className="furniture-storage-actions">
        {editingLayout ? (
          <>
            <button className="ghost-button" type="button" onClick={() => setEditingLayout(false)} disabled={saving}><X size={17} /> 取消</button>
            <button className="primary-action" type="button" onClick={() => void persistLayout()} disabled={saving || busy}><Save size={17} /> {saving ? "保存中…" : "保存布局"}</button>
          </>
        ) : (
          <>
            <button className="ghost-button" type="button" onClick={startLayoutEditing}><LayoutGrid size={17} /> 编辑布局</button>
            <button className="ghost-button" type="button" onClick={onAddCell}><Plus size={17} /> 格子</button>
            <button className="primary-action" type="button" onClick={() => onAddResource()} disabled={cells.length === 0}><PackagePlus size={17} /> 物品</button>
          </>
        )}
      </footer>
    </section>
  );
}
