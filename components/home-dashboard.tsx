"use client";

import {
  ArrowLeft,
  CalendarClock,
  Camera,
  Check,
  Download,
  LoaderCircle,
  PackagePlus,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import Image from "next/image";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppDrawer, type DrawerRoute } from "@/components/app-drawer";
import type { DashboardData, SpaceSummary } from "@/components/app-types";
import { FridgeView } from "@/components/fridge-view";
import { HomeSpacesSection } from "@/components/home-spaces-section";
import { InventoryView } from "@/components/inventory-view";
import { QuickAddResource } from "@/components/quick-add-resource";
import { TasksView } from "@/components/tasks-view";
import { storageCellSpaces } from "@/lib/observation-location";

type NavKey = "home" | "fridge" | "tasks" | "inventory" | "record" | "settings";

const routeLabels: Record<NavKey, string> = {
  home: "首页",
  fridge: "我的冰箱",
  inventory: "物品清单",
  record: "拍照记录",
  tasks: "待办",
  settings: "设置",
};

function navFromHash(): NavKey {
  if (typeof window === "undefined") return "home";
  const value = window.location.hash.slice(1).split("/")[0];
  if (value === "spaces") return "home";
  return Object.hasOwn(routeLabels, value) ? value as NavKey : "home";
}

function spaceTargetFromHash() {
  if (typeof window === "undefined") return null;
  const [route, spaceId] = window.location.hash.slice(1).split("/");
  return route === "spaces" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(spaceId ?? "")
    ? spaceId
    : null;
}

function useFilePreview(file: File | null) {
  const url = useMemo(() => file ? URL.createObjectURL(file) : null, [file]);

  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  return url;
}

export function HomeDashboard() {
  // Keep the first client render identical to the server render. The current
  // hash is applied after hydration so reloading #spaces never causes a text
  // mismatch between the "home" server shell and the client route.
  const [active, setActive] = useState<NavKey>("home");
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recordText, setRecordText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [spaceTargetId, setSpaceTargetId] = useState<string | null>(null);
  const [photoTargetSpaceId, setPhotoTargetSpaceId] = useState<string | null>(null);
  const [initialPhoto, setInitialPhoto] = useState<File | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const loadDashboard = useCallback(async () => {
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      const payload = await response.json() as DashboardData & { error?: string };
      if (!response.ok) throw new Error(payload.error || "服务尚未准备好");
      setData(payload);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法读取家庭数据");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const targetSpaceId = spaceTargetFromHash();
      setActive(navFromHash());
      setSpaceTargetId(targetSpaceId);
      if (targetSpaceId) window.history.replaceState(null, "", "#home");
    };
    window.addEventListener("hashchange", onHashChange);
    const initialLoad = window.setTimeout(() => {
      onHashChange();
      void loadDashboard();
    }, 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadDashboard();
    }, 60_000);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
    };
  }, [loadDashboard]);

  function navigate(next: NavKey, options: { scrollTop?: boolean } = {}) {
    setActive(next);
    setSpaceTargetId(null);
    setDrawerOpen(false);
    window.history.replaceState(null, "", `#${next}`);
    if (options.scrollTop !== false) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openPhotoRecord(spaceId?: string, photo?: File) {
    setPhotoTargetSpaceId(spaceId ?? null);
    setInitialPhoto(photo ?? null);
    navigate("record");
  }

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    window.setTimeout(() => menuButtonRef.current?.focus(), 0);
  }, []);

  const attentionCount = useMemo(
    () => (data?.pendingConfirmations ?? 0) + (data?.pendingInputs ?? 0) + (data?.notificationUnreadCount ?? 0),
    [data],
  );

  async function submitObservation(event: FormEvent) {
    event.preventDefault();
    const text = recordText.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    setReceipt(null);
    try {
      const response = await fetch("/api/observations/text", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const payload = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "记录失败");
      setRecordText("");
      setReceipt(payload.message ?? "已加入待确认");
      await loadDashboard();
    } catch (cause) {
      setReceipt(cause instanceof Error ? cause.message : "记录失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="app-shell">
      <button
        ref={menuButtonRef}
        className="sidebar-trigger"
        type="button"
        aria-label="打开左侧导航"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
      >
        <Image className="brand-logo-image" src="/icons/logo-mark-128.png" alt="" width={128} height={128} priority />
      </button>

      <AppDrawer
        open={drawerOpen}
        active={active}
        attentionCount={attentionCount}
        onClose={closeDrawer}
        onNavigate={(route: DrawerRoute) => navigate(route)}
      />

      <section className="page-wrap">
        {active !== "home" && (
          <header className="route-heading">
            <button className="route-back" type="button" aria-label="返回首页" onClick={() => navigate("home")}>
              <ArrowLeft size={20} />
              <span>首页</span>
            </button>
            <h1>{routeLabels[active]}</h1>
          </header>
        )}

        {error && active !== "home" && <div className="notice error-notice" role="alert">{error}</div>}

        {active === "home" && (
          <HomeView
            data={data}
            loading={loading}
            error={error}
            initialSpaceId={spaceTargetId}
            onAdvancedRecord={openPhotoRecord}
            onChanged={loadDashboard}
          />
        )}

        {active === "inventory" && <InventoryView onChanged={loadDashboard} />}

        {active === "fridge" && <FridgeView onChanged={loadDashboard} />}

        {active === "record" && (
          <RecordView
            text={recordText}
            onTextChange={setRecordText}
            onSubmit={submitObservation}
            submitting={submitting}
            receipt={receipt}
            aiConfigured={data?.aiConfigured ?? false}
            spaces={data?.spaces ?? []}
            initialSpaceId={photoTargetSpaceId}
            initialPhoto={initialPhoto}
            onChanged={loadDashboard}
            onPhotoSubmitted={() => {
              setInitialPhoto(null);
              navigate("tasks");
            }}
          />
        )}

        {active === "tasks" && (
          <TasksView
            spaces={data?.spaces ?? []}
            onChanged={loadDashboard}
          />
        )}
        {active === "settings" && <SettingsView data={data} />}
      </section>

    </main>
  );
}

function HomeView({
  data,
  loading,
  error,
  initialSpaceId,
  onAdvancedRecord,
  onChanged,
}: {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  initialSpaceId: string | null;
  onAdvancedRecord: (spaceId?: string, photo?: File) => void;
  onChanged: () => Promise<void>;
}) {
  const [homeAction, setHomeAction] = useState<"record" | "find" | null>(null);

  useEffect(() => {
    if (!homeAction) return;
    const timer = window.setTimeout(() => {
      document.getElementById(homeAction === "record" ? "quick-add-space" : "home-item-search")?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [homeAction]);

  function toggleHomeAction(nextAction: "record" | "find") {
    setHomeAction((current) => current === nextAction ? null : nextAction);
  }

  if (loading) {
    return <div className="center-state"><LoaderCircle className="spin" /><p>正在整理家里的状态…</p></div>;
  }

  if (error || !data) {
    return <div className="empty-state error-state"><X size={22} /><h2>还没连接到家庭数据库</h2><p>{error ?? "请稍后重试"}</p></div>;
  }

  return (
    <div className="home-one-screen">
      <h1 className="visually-hidden">忘无忧首页</h1>
      <div className="home-action-tabs" role="group" aria-label="首页操作">
          <button
            id="home-action-record"
            className={homeAction === "record" ? "home-action-button record active" : "home-action-button record"}
            type="button"
            aria-label="记录物品"
            aria-pressed={homeAction === "record"}
            aria-controls="home-record-panel"
            onClick={() => toggleHomeAction("record")}
          >
            <PackagePlus size={21} />
            <span>记</span>
          </button>
          <button
            id="home-action-find"
            className={homeAction === "find" ? "home-action-button find active" : "home-action-button find"}
            type="button"
            aria-label="查找物品"
            aria-pressed={homeAction === "find"}
            aria-controls="home-find-panel"
            onClick={() => toggleHomeAction("find")}
          >
            <Search size={21} />
            <span>找</span>
          </button>
        </div>
      {homeAction === "record" && (
        <QuickAddResource
          id="home-record-panel"
          onAdvancedRecord={onAdvancedRecord}
          onChanged={onChanged}
        />
      )}
      <HomeSpacesSection
        key={initialSpaceId ?? "home"}
        initialSpaces={data.spaces}
        initialSpaceId={initialSpaceId}
        loading={loading}
        homeMap={data.homeMap}
        onChanged={onChanged}
        finderVisible={homeAction === "find"}
      />
    </div>
  );
}

function RecordView({
  text,
  onTextChange,
  onSubmit,
  submitting,
  receipt,
  aiConfigured,
  spaces,
  initialSpaceId,
  initialPhoto,
  onChanged,
  onPhotoSubmitted,
}: {
  text: string;
  onTextChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  submitting: boolean;
  receipt: string | null;
  aiConfigured: boolean;
  spaces: SpaceSummary[];
  initialSpaceId: string | null;
  initialPhoto: File | null;
  onChanged: () => Promise<void>;
  onPhotoSubmitted: () => void;
}) {
  const [photo, setPhoto] = useState<File | null>(initialPhoto);
  const [datePhoto, setDatePhoto] = useState<File | null>(null);
  const [photoSpace, setPhotoSpace] = useState(initialSpaceId ?? "");
  const [photoNote, setPhotoNote] = useState("");
  const [photoSubmitting, setPhotoSubmitting] = useState(false);
  const [photoReceipt, setPhotoReceipt] = useState<string | null>(null);
  const [photoSpaces, setPhotoSpaces] = useState<SpaceSummary[]>(spaces);
  const photoPreview = useFilePreview(photo);
  const datePhotoPreview = useFilePreview(datePhoto);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetch("/api/spaces", { cache: "no-store" })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error("空间列表不可用")))
        .then((payload: { spaces?: SpaceSummary[] }) => {
          const nextSpaces = payload.spaces ?? spaces;
          setPhotoSpaces(nextSpaces);
          if (initialSpaceId && storageCellSpaces(nextSpaces).some((space) => space.id === initialSpaceId)) {
            setPhotoSpace(initialSpaceId);
          }
        })
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialSpaceId, spaces]);

  const selectablePhotoSpaces = useMemo(
    () => storageCellSpaces(photoSpaces),
    [photoSpaces],
  );

  async function submitPhoto(event: FormEvent) {
    event.preventDefault();
    if (!photo || !photoSpace || photoSubmitting) return;
    const photoFiles = [photo, datePhoto].filter((file): file is File => Boolean(file));
    if (photoFiles.some((file) => file.type && !["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(file.type))) {
      setPhotoReceipt("只支持 JPEG、PNG 或 WebP 图片；iPhone 直接拍摄会自动使用兼容格式");
      return;
    }
    if (photoFiles.some((file) => file.size > 10 * 1024 * 1024)) {
      setPhotoReceipt("每张图片不能超过 10 MB");
      return;
    }
    setPhotoSubmitting(true);
    setPhotoReceipt(null);
    try {
      const selectedSpace = photoSpaces.find((space) => space.id === photoSpace);
      const context = [selectedSpace?.pathLabel || selectedSpace?.name, photoNote.trim()].filter(Boolean).join("；");
      const formData = new FormData();
      formData.set("image", photo);
      if (datePhoto) formData.set("dateImage", datePhoto);
      if (context) formData.set("context", context);
      if (selectedSpace) formData.set("targetSpaceId", selectedSpace.id);
      const response = await fetch("/api/observations/image", { method: "POST", body: formData });
      const payload = await response.json() as { message?: string; error?: string; candidates?: unknown[] };
      if (!response.ok) throw new Error(payload.error || "图片分析失败");
      setPhotoReceipt(payload.message || `已生成 ${payload.candidates?.length ?? 0} 条待确认候选`);
      setPhoto(null);
      setDatePhoto(null);
      setPhotoNote("");
      await onChanged();
      onPhotoSubmitted();
    } catch (error) {
      setPhotoReceipt(error instanceof Error ? error.message : "图片分析失败");
    } finally {
      setPhotoSubmitting(false);
    }
  }
  return (
    <div className="content-stack record-view">
      <form className="photo-form food-photo-form" onSubmit={submitPhoto}>
        <p className="photo-record-help">先拍商品正面；有日期喷码时再补一张特写。</p>
        <div className="photo-step-grid">
          <label className={photo ? "photo-picker selected" : "photo-picker"}>
            <span className="photo-step-number">1</span><Camera size={24} />
            {photoPreview && <Image className="photo-preview product" src={photoPreview} alt="商品正面预览" width={66} height={52} unoptimized />}
            <span><strong>{photo ? "商品正面已拍好" : "拍商品正面"}</strong><small>{photo ? "点此可重拍" : "必拍 · 名称、品牌、规格与数量"}</small></span>
            <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onClick={(event) => { event.currentTarget.value = ""; }} onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} />
          </label>
          <label className={datePhoto ? "photo-picker selected" : "photo-picker"}>
            <span className="photo-step-number">2</span><CalendarClock size={24} />
            {datePhotoPreview && <Image className="photo-preview date" src={datePhotoPreview} alt="日期喷码预览" width={66} height={52} unoptimized />}
            <span><strong>{datePhoto ? "日期特写已拍好" : "拍日期喷码特写"}</strong><small>{datePhoto ? "点此可重拍" : "可选 · 生产日期、保质期、到期日与批号"}</small></span>
            <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onClick={(event) => { event.currentTarget.value = ""; }} onChange={(event) => setDatePhoto(event.target.files?.[0] ?? null)} />
          </label>
        </div>
        <label><span>放在哪个储物格</span><select required value={photoSpace} onChange={(event) => setPhotoSpace(event.target.value)}><option value="">请选择具体储物格</option>{selectablePhotoSpaces.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>
        <label><span>补充说明（可选）</span><input value={photoNote} maxLength={500} onChange={(event) => setPhotoNote(event.target.value)} placeholder="例如：这是刚买的一盒" /></label>
        <p className="privacy-note"><ShieldCheck size={17} />AI 只生成待确认记录；生产日期和到期日会在确认页醒目显示，可修改后再入库。</p>
        <button className="primary-action photo-submit" type="submit" disabled={!photo || !photoSpace || photoSubmitting}>{photoSubmitting ? <LoaderCircle className="spin" size={18} /> : <Sparkles size={18} />}{photoSubmitting ? "正在识别…" : "识别并去确认"}</button>
        {photoReceipt && <div className="notice" role="status">{photoReceipt}</div>}
      </form>

      <details className="advanced-tools text-record-alternative">
        <summary>也可以用一句话记录</summary>
        <div className="text-record-alternative-body">
          <form className="record-form" onSubmit={onSubmit}>
            <textarea aria-label="记录家庭变化" value={text} onChange={(event) => onTextChange(event.target.value)} placeholder="例如：我把备用电池放进客厅立柜第二层了" rows={4} />
            <div className="record-form-footer">
              <span className={aiConfigured ? "ai-state ready" : "ai-state"}><span /> {aiConfigured ? "MiniMax 已配置" : "未配置 AI，将保存为待处理"}</span>
              <button className="send-button" type="submit" disabled={!text.trim() || submitting}>{submitting ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}记录</button>
            </div>
          </form>
          {receipt && <div className="receipt" role="status"><Check size={18} /> {receipt}</div>}
        </div>
      </details>
    </div>
  );
}

function SettingsView({ data }: { data: DashboardData | null }) {
  const [status, setStatus] = useState<{
    ai: { provider: string; model: string; configured: boolean; worker: { state: string; healthy: boolean; stale: boolean } };
    media: { configured: boolean; storage: string; maxUploadBytes: number; acceptedMimeTypes: string[] };
    homeAssistant: {
      enabled: boolean;
      webhookConfigured: boolean;
      outboundConfigured: boolean;
      connectionStatus: string;
      reminder: {
        enabled: boolean;
        configured: boolean;
        notifyServiceConfigured: boolean;
        schedule: string;
        timeZone: string;
        valid: boolean;
        worker: { state: string; healthy: boolean; stale: boolean; lastResult: string | null };
      };
    };
    feishu: { configured: boolean; connectionStatus: string; healthy: boolean; updatedAt: string | null };
    backup: { enabled: boolean; configured: boolean };
    preferences: { expiryWarningDays: number; lowStockEnabled: boolean; confirmationMode: string };
  } | null>(null);
  const [preferences, setPreferences] = useState({
    expiryWarningDays: 7,
    lowStockEnabled: true,
    homeAssistantEnabled: false,
    nasBackupEnabled: false,
  });
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const loadSettings = useCallback(async (check = false) => {
    setChecking(check);
    try {
      const response = await fetch(`/api/settings${check ? "?check=true" : ""}`, { cache: "no-store" });
      const payload = await response.json() as typeof status & { error?: string };
      if (!response.ok || !payload) throw new Error(payload?.error || "配置状态不可用");
      setStatus(payload);
      setPreferences({
        expiryWarningDays: payload.preferences.expiryWarningDays,
        lowStockEnabled: payload.preferences.lowStockEnabled,
        homeAssistantEnabled: payload.homeAssistant.enabled,
        nasBackupEnabled: payload.backup.enabled,
      });
      setSettingsError(null);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : "配置状态不可用");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSettings(), 0);
    return () => window.clearTimeout(timer);
  }, [loadSettings]);

  async function savePreferences(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(preferences),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "设置保存失败");
      await loadSettings();
      setSettingsError(null);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : "设置保存失败");
    } finally {
      setSaving(false);
    }
  }

  const haConnected = status?.homeAssistant.connectionStatus === "connected";
  const aiWorkerHealthy = status?.ai.worker.healthy ?? false;
  const feishuConnected = status?.feishu.healthy && status.feishu.connectionStatus === "connected";
  const reminder = status?.homeAssistant.reminder;
  const reminderReady = reminder?.enabled && status?.homeAssistant.enabled && reminder?.configured && reminder.worker.healthy && reminder.worker.state === "running";
  const reminderLabel = reminder && !reminder.enabled
    ? "已暂停（不向 HA 发送提醒）"
    : reminderReady
    ? `每天 ${reminder.schedule}（${reminder.timeZone}）`
    : reminder?.configured && !status?.homeAssistant.enabled
      ? "已配置，等待启用 Home Assistant"
    : reminder?.configured
      ? "已配置，提醒任务需检查"
      : !reminder?.valid
        ? "提醒配置无效"
        : reminder?.notifyServiceConfigured
          ? "等待 HA 出站连接"
          : "待配置 HOME_ASSISTANT_NOTIFY_SERVICE";
  return (
    <div className="content-stack">
      <form className="settings-card settings-preferences" onSubmit={savePreferences}>
        <h2>日常提醒</h2>
        <label><span>提前提醒天数</span><input type="number" min="1" max="365" value={preferences.expiryWarningDays} onChange={(event) => setPreferences((value) => ({ ...value, expiryWarningDays: Number(event.target.value) }))} /></label>
        <label className="toggle-row"><span>启用低库存提醒</span><input type="checkbox" checked={preferences.lowStockEnabled} onChange={(event) => setPreferences((value) => ({ ...value, lowStockEnabled: event.target.checked }))} /></label>
        <details className="advanced-settings">
          <summary>集成开关</summary>
          <div className="advanced-settings-body">
            <label className="toggle-row"><span>启用 Home Assistant</span><input type="checkbox" checked={preferences.homeAssistantEnabled} onChange={(event) => setPreferences((value) => ({ ...value, homeAssistantEnabled: event.target.checked }))} /></label>
            <label className="toggle-row"><span>启用 NAS 定时备份</span><input type="checkbox" checked={preferences.nasBackupEnabled} onChange={(event) => setPreferences((value) => ({ ...value, nasBackupEnabled: event.target.checked }))} /></label>
          </div>
        </details>
        <button type="submit" className="primary-action" disabled={saving}>{saving ? "保存中…" : "保存设置"}</button>
      </form>
      {settingsError && <div className="notice error-notice" role="alert">{settingsError}</div>}
      <a className="secondary-button settings-download" href="/api/export" download><Download size={17} /> 导出家庭数据（JSON）</a>
      <details className="advanced-settings settings-status">
        <summary>高级设置与系统状态</summary>
        <div className="advanced-settings-body">
          <section className="settings-card">
            <SettingRow label="运行环境" value="Mac mini · Docker" state="ready" />
            <SettingRow label="访问范围" value="家庭局域网" state="ready" />
            <SettingRow label="AI 模型" value={status?.ai.configured || data?.aiConfigured ? status?.ai.model || "MiniMax 已连接" : "等待配置 API Key"} state={status?.ai.configured || data?.aiConfigured ? "ready" : "attention"} />
            <SettingRow label="AI 后台任务" value={aiWorkerHealthy ? "后台处理正常" : status?.ai.worker.state === "not_started" ? "后台任务尚未启动" : "后台任务需检查"} state={aiWorkerHealthy ? "ready" : "attention"} />
            <SettingRow label="图片存储" value={status?.media.configured ? "本地媒体目录已配置" : "使用默认本地目录"} state="ready" />
            <SettingRow label="HA Webhook" value={status?.homeAssistant.webhookConfigured ? "已设置独立密钥" : "待设置密钥"} state={status?.homeAssistant.webhookConfigured ? "ready" : "attention"} />
            <SettingRow label="HA 出站连接" value={haConnected ? "连接正常" : status?.homeAssistant.outboundConfigured ? "已配置，待检查" : "待配置 URL 与令牌"} state={haConnected ? "ready" : "attention"} />
            <SettingRow label="HA 主动提醒" value={reminderLabel} state={reminder && !reminder.enabled ? "ready" : reminderReady ? "ready" : "attention"} />
            <SettingRow label="飞书 Bot" value={feishuConnected ? "长连接正常" : status?.feishu.configured ? "已配置，等待连接" : "待配置自建应用凭据"} state={feishuConnected ? "ready" : "attention"} />
            <SettingRow label="NAS 备份" value={status?.backup.configured ? "备份目录已配置" : "待配置 BACKUP_ROOT"} state={status?.backup.configured ? "ready" : "attention"} />
          </section>
          <button type="button" className="secondary-button" onClick={() => void loadSettings(true)} disabled={checking}>{checking ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />}{checking ? "正在检查…" : "检查 Home Assistant 连接"}</button>
          <div className="notice"><ShieldCheck size={17} /> API Key 只保存在服务端，不会发送到 iPhone 浏览器。</div>
        </div>
      </details>
    </div>
  );
}

function SettingRow({ label, value, state }: { label: string; value: string; state: "ready" | "attention" }) {
  return <div className="setting-row"><span>{label}</span><strong><i className={`state-dot ${state}`} />{value}</strong></div>;
}
