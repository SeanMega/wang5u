"use client";

import { Home, ListChecks, PackageSearch, Refrigerator, Settings, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { APP_NAVIGATION, type AppNavigationRoute } from "@/lib/app-navigation";

export type DrawerRoute = AppNavigationRoute;

type AppDrawerProps = {
  open: boolean;
  active: string;
  attentionCount: number;
  onClose: () => void;
  onNavigate: (route: DrawerRoute) => void;
};

const icons: Record<AppNavigationRoute, typeof Home> = {
  home: Home,
  fridge: Refrigerator,
  inventory: PackageSearch,
  tasks: ListChecks,
  settings: Settings,
};

export function AppDrawer({ open, active, attentionCount, onClose, onNavigate }: AppDrawerProps) {
  const [desktop, setDesktop] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 860px)");
    const sync = () => setDesktop(media.matches);
    const timer = window.setTimeout(sync, 0);
    media.addEventListener("change", sync);
    return () => {
      window.clearTimeout(timer);
      media.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    if (!open || desktop) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => closeButtonRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [desktop, onClose, open]);

  if (!open && !desktop) return null;

  return (
    <>
      {open && !desktop && (
        <button className="app-sidebar-scrim" type="button" aria-label="关闭左侧导航" onClick={onClose} />
      )}
      <aside
        ref={sidebarRef}
        className={desktop ? "app-sidebar persistent" : "app-sidebar open"}
        role={desktop ? "navigation" : "dialog"}
        aria-modal={desktop ? undefined : true}
        aria-label="主导航"
      >
        <header className="app-sidebar-header">
          <span className="brand-mark" aria-hidden="true">
            <Image className="brand-logo-image" src="/icons/logo-mark-128.png" alt="" width={128} height={128} priority />
          </span>
          {!desktop && (
            <button ref={closeButtonRef} className="sidebar-close" type="button" aria-label="关闭左侧导航" onClick={onClose}>
              <X size={22} />
            </button>
          )}
        </header>
        <nav className="app-sidebar-nav" aria-label="应用功能">
          {APP_NAVIGATION.map((entry) => {
            const Icon = icons[entry.route];
            const itemActive = active === entry.route;
            return (
              <button
                type="button"
                key={entry.route}
                className={itemActive ? "sidebar-entry active" : "sidebar-entry"}
                aria-current={itemActive ? "page" : undefined}
                onClick={() => onNavigate(entry.route)}
              >
                <span className="sidebar-entry-icon"><Icon size={23} strokeWidth={1.9} /></span>
                <strong>{entry.label}</strong>
                {entry.route === "tasks" && attentionCount > 0 && (
                  <span className="sidebar-badge" aria-label={`${attentionCount} 项待处理`}>
                    {attentionCount > 99 ? "99+" : attentionCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>
    </>
  );
}
