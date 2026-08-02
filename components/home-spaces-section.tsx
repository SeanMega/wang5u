"use client";

import { ListTree, LoaderCircle, LocateFixed, MapPinned, PackageSearch, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DashboardData, SearchResult, SpaceSummary } from "@/components/app-types";
import { HomeFloorplan } from "@/components/home-floorplan";
import { SpacesView } from "@/components/spaces-view";
import { resolveFurnitureHighlightId } from "@/lib/home-search-highlight";

type HomeSpaceMode = "floorplan" | "spaces";

type HomeSpacesSectionProps = {
  initialSpaces: SpaceSummary[];
  initialSpaceId: string | null;
  loading: boolean;
  homeMap: DashboardData["homeMap"];
  finderVisible: boolean;
  onChanged: () => Promise<void>;
};

type LocatedSearchResult = SearchResult & {
  furnitureId: string | null;
  markerPlaced: boolean;
};

export function HomeSpacesSection({
  initialSpaces,
  initialSpaceId,
  loading,
  homeMap,
  finderVisible,
  onChanged,
}: HomeSpacesSectionProps) {
  const [mode, setMode] = useState<HomeSpaceMode>("floorplan");
  const [inlineFurnitureId, setInlineFurnitureId] = useState<string | null>(initialSpaceId);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LocatedSearchResult[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [completedQuery, setCompletedQuery] = useState("");
  const [resultPopoverOpen, setResultPopoverOpen] = useState(false);
  const lastFurnitureIdRef = useRef<string | null>(initialSpaceId);

  const placedMarkerIds = useMemo(
    () => new Set(homeMap.markers.map((space) => space.id)),
    [homeMap.markers],
  );

  useEffect(() => {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      void Promise.all([
        fetch(`/api/search?type=resource&inStock=true&limit=100&q=${encodeURIComponent(trimmedQuery)}`, {
          cache: "no-store",
          signal: controller.signal,
        }),
        fetch("/api/spaces", { cache: "no-store", signal: controller.signal }),
      ])
        .then(async ([searchResponse, spacesResponse]) => {
          const [payload, spacesPayload] = await Promise.all([
            searchResponse.json() as Promise<{ results?: SearchResult[]; total?: number; error?: string }>,
            spacesResponse.json() as Promise<{ spaces?: SpaceSummary[]; error?: string }>,
          ]);
          if (!searchResponse.ok) throw new Error(payload.error || "物品搜索暂不可用");
          if (!spacesResponse.ok) throw new Error(spacesPayload.error || "空间结构暂不可用");
          const hierarchySpaces = spacesPayload.spaces ?? [];
          const locatedResults = (payload.results ?? [])
            .filter((result) => result.type === "resource")
            .map((result): LocatedSearchResult => {
              const furnitureId = resolveFurnitureHighlightId(result.spaceId, hierarchySpaces);
              return {
                ...result,
                furnitureId,
                markerPlaced: Boolean(furnitureId && placedMarkerIds.has(furnitureId)),
              };
            });
          setResults(locatedResults);
          setTotalMatches(payload.total ?? locatedResults.length);
          setCompletedQuery(trimmedQuery);
          setSearchError(null);
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setResults([]);
          setTotalMatches(0);
          setCompletedQuery(trimmedQuery);
          setSearchError(error instanceof Error ? error.message : "物品搜索暂不可用");
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [placedMarkerIds, query]);

  const highlightedItemsBySpace = useMemo(() => {
    const highlighted = new Map<string, Set<string>>();
    for (const result of results) {
      if (!result.furnitureId || !result.markerPlaced) continue;
      const names = highlighted.get(result.furnitureId) ?? new Set<string>();
      names.add(result.title);
      highlighted.set(result.furnitureId, names);
    }
    return Object.fromEntries(
      [...highlighted].map(([spaceId, names]) => [spaceId, [...names]]),
    );
  }, [results]);

  const trimmedQuery = query.trim();
  const visibleResults = results.slice(0, 8);
  const highlightedLocationCount = Object.keys(highlightedItemsBySpace).length;
  const completedCurrentSearch = completedQuery === trimmedQuery && Boolean(trimmedQuery);

  function updateQuery(nextQuery: string) {
    setQuery(nextQuery);
    setResultPopoverOpen(Boolean(nextQuery.trim()));
    setResults([]);
    setTotalMatches(0);
    setSearchError(null);
    setCompletedQuery("");
    setSearching(Boolean(nextQuery.trim()));
  }

  function scrollToInlineFurniture(spaceId: string) {
    window.setTimeout(() => {
      document.getElementById(`home-furniture-panel-${spaceId}`)?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }, 0);
  }

  function toggleInlineFurniture(spaceId: string) {
    setMode("floorplan");
    const next = inlineFurnitureId === spaceId ? null : spaceId;
    setInlineFurnitureId(next);
    if (!next) return;
    lastFurnitureIdRef.current = next;
    scrollToInlineFurniture(next);
  }

  function closeInlineFurniture() {
    const markerId = lastFurnitureIdRef.current;
    setInlineFurnitureId(null);
    window.setTimeout(() => {
      document.getElementById(markerId ? `floorplan-marker-${markerId}` : "")?.focus({ preventScroll: true });
    }, 0);
  }

  function showFloorplan() {
    setMode("floorplan");
    closeInlineFurniture();
  }

  function showSpaceManagement() {
    setInlineFurnitureId(null);
    setMode("spaces");
  }

  function focusMarker(furnitureId: string) {
    setResultPopoverOpen(false);
    window.setTimeout(() => {
      const marker = document.getElementById(`floorplan-marker-${furnitureId}`);
      if (!marker) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      marker.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "center",
        inline: "nearest",
      });
      marker.focus({ preventScroll: true });
    }, 0);
  }

  return (
    <section id="home-spaces-section" className="home-spaces-section" aria-label="家庭数字孪生与空间结构">
      {finderVisible && (
        <div id="home-find-panel" className="home-item-finder" role="region" aria-label="查找物品">
        <label className="visually-hidden" htmlFor="home-item-search">查找家里的物品</label>
        <div className="home-item-searchbox">
          <Search className="home-item-search-icon" size={22} aria-hidden="true" />
          <input
            id="home-item-search"
            type="search"
            value={query}
            autoComplete="off"
            placeholder="查找物品，例如：开瓶器"
            onChange={(event) => updateQuery(event.target.value)}
            onFocus={() => {
              if (query.trim()) setResultPopoverOpen(true);
            }}
          />
          {searching ? (
            <span className="home-item-search-action" aria-label="正在查找">
              <LoaderCircle className="spin" size={20} />
            </span>
          ) : query ? (
            <button
              type="button"
              className="home-item-search-action"
              aria-label="清空查找"
              onClick={() => updateQuery("")}
            >
              <X size={20} />
            </button>
          ) : null}
        </div>

        {trimmedQuery && resultPopoverOpen && (
          <div className="home-item-search-popover">
            <div className="home-item-search-feedback" aria-live="polite">
              {searching && <p>正在查找“{trimmedQuery}”…</p>}
              {!searching && searchError && <p className="error">{searchError}</p>}
              {!searching && !searchError && completedCurrentSearch && results.length === 0 && (
                <p>没有找到仍在使用的“{trimmedQuery}”</p>
              )}
              {!searching && !searchError && completedCurrentSearch && results.length > 0 && (
                <p>
                  找到 {totalMatches} 件
                  {highlightedLocationCount > 0
                    ? `，已标出 ${highlightedLocationCount} 处`
                    : "，暂无可高亮入口"}
                </p>
              )}
            </div>

            {results.length > 0 && (
              <div className="home-item-results" aria-label="物品查找结果">
                {visibleResults.map((result) => {
                  const resultBody = (
                    <>
                      <span className="home-item-result-icon"><PackageSearch size={18} /></span>
                      <span className="home-item-result-copy">
                        <strong>{result.title}</strong>
                        <small>{result.pathLabel || "位置待补充"}</small>
                      </span>
                      <span className="home-item-result-state">
                        {result.markerPlaced ? <><LocateFixed size={15} />定位</> : result.furnitureId ? "未布置" : "待补充"}
                      </span>
                    </>
                  );
                  return result.markerPlaced && result.furnitureId ? (
                    <button
                      type="button"
                      className="home-item-result"
                      key={result.id}
                      onClick={() => focusMarker(result.furnitureId!)}
                    >
                      {resultBody}
                    </button>
                  ) : (
                    <div className="home-item-result unavailable" key={result.id}>{resultBody}</div>
                  );
                })}
                {results.length > visibleResults.length && (
                  <p className="home-item-results-more">仅列出前 {visibleResults.length} 件，户型已汇总标记。</p>
                )}
              </div>
            )}
          </div>
        )}
        </div>
      )}

      <div className="home-spaces-tabs" role="group" aria-label="查看我的家">
        <button
          type="button"
          aria-pressed={mode === "floorplan"}
          className={mode === "floorplan" ? "home-spaces-tab active" : "home-spaces-tab"}
          onClick={showFloorplan}
        >
          <MapPinned size={20} />
          户型
        </button>
        <button
          type="button"
          aria-pressed={mode === "spaces"}
          className={mode === "spaces" ? "home-spaces-tab active" : "home-spaces-tab"}
          onClick={showSpaceManagement}
        >
          <ListTree size={20} />
          空间
        </button>
      </div>

      <div
        className="home-spaces-panel"
        role="region"
        aria-label={mode === "floorplan" ? "户型图与家具物品" : "空间结构"}
      >
        {mode === "floorplan" ? (
          <>
            <HomeFloorplan
              embedded
              homeMap={homeMap}
              onSpace={toggleInlineFurniture}
              onChanged={onChanged}
              activeSpaceId={inlineFurnitureId}
              highlightedItemsBySpace={finderVisible ? highlightedItemsBySpace : undefined}
            />
            {inlineFurnitureId && (
              <div
                className="home-inline-furniture"
                id={`home-furniture-panel-${inlineFurnitureId}`}
              >
                <SpacesView
                  key={inlineFurnitureId}
                  compact
                  initialSpaces={initialSpaces}
                  initialSpaceId={inlineFurnitureId}
                  loading={loading}
                  onChanged={onChanged}
                  onTargetChange={(spaceId) => {
                    if (spaceId) toggleInlineFurniture(spaceId);
                    else closeInlineFurniture();
                  }}
                />
              </div>
            )}
          </>
        ) : (
          <SpacesView
            compact
            initialSpaces={initialSpaces}
            initialSpaceId={null}
            loading={loading}
            onChanged={onChanged}
            onTargetChange={(spaceId) => {
              if (!spaceId) return;
              setMode("floorplan");
              setInlineFurnitureId(spaceId);
              lastFurnitureIdRef.current = spaceId;
              scrollToInlineFurniture(spaceId);
            }}
          />
        )}
      </div>
    </section>
  );
}
