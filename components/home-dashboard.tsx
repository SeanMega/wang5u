"use client";

import {
  Bell,
  Camera,
  Check,
  Download,
  Home,
  ListChecks,
  LoaderCircle,
  Plus,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardData, SpaceSummary } from "@/components/app-types";
import { HomeFloorplan } from "@/components/home-floorplan";
import { SpacesView } from "@/components/spaces-view";
import { TasksView } from "@/components/tasks-view";

type NavKey = "home" | "spaces" | "record" | "tasks" | "settings";

const navItems: Array<{ key: NavKey; label: string; icon: typeof Home }> = [
  { key: "home", label: "家", icon: Home },
  { key: "record", label: "记录", icon: Plus },
  { key: "tasks", label: "待办", icon: ListChecks },
];

const routeLabels: Record<NavKey, string> = {
  home: "家里，一切有数",
  spaces: "空间",
  record: "记录",
  tasks: "待办",
  settings: "设置",
};

function navFromHash(): NavKey {
  if (typeof window === "undefined") return "home";
  const value = window.location.hash.slice(1) as NavKey;
  return value in routeLabels ? value : "home";
}

export function HomeDashboard() {
  const [active, setActive] = useState<NavKey>(() => navFromHash());
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recordText, setRecordText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [spaceTargetId, setSpaceTargetId] = useState<string | null>(null);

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
    const onHashChange = () => setActive(navFromHash());
    window.addEventListener("hashchange", onHashChange);
    const initialLoad = window.setTimeout(() => void loadDashboard(), 0);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadDashboard();
    }, 60_000);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
    };
  }, [loadDashboard]);

  function navigate(next: NavKey) {
    setActive(next);
    window.history.replaceState(null, "", `#${next}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openSpaces(spaceId: string | null = null) {
    setSpaceTargetId(spaceId);
    navigate("spaces");
  }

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
      <aside className="desktop-rail" aria-label="主导航">
        <div className="brand-mark">忘</div>
        <div className="desktop-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                className={active === item.key ? "rail-button active" : "rail-button"}
                key={item.key}
                onClick={() => navigate(item.key)}
                aria-label={item.label}
                aria-current={active === item.key ? "page" : undefined}
              >
                <Icon size={21} strokeWidth={1.8} />
              </button>
            );
          })}
        </div>
      </aside>

      <section className="page-wrap">
        <header className="topbar">
          <div>
            <p className="eyebrow">{data?.householdName ?? "我的家"}</p>
            <h1>{routeLabels[active]}</h1>
          </div>
          <div className="topbar-actions">
            {active === "home" && (
              <button className="icon-button" aria-label="搜索家庭物品" onClick={() => openSpaces()}>
                <Search size={20} />
              </button>
            )}
            <button className="icon-button" aria-label="查看待办" onClick={() => navigate("tasks")}>
              <Bell size={20} />
              {attentionCount > 0 && <span className="notification-dot">{attentionCount}</span>}
            </button>
            <button className="icon-button" aria-label="打开设置" onClick={() => navigate("settings")}>
              <Settings size={20} />
            </button>
          </div>
        </header>

        {error && active !== "home" && <div className="notice error-notice" role="alert">{error}</div>}

        {active === "home" && (
          <HomeView
            data={data}
            loading={loading}
            error={error}
            onSpace={(spaceId) => openSpaces(spaceId)}
            onChanged={loadDashboard}
          />
        )}

        {active === "spaces" && (
          <SpacesView initialSpaces={data?.spaces ?? []} initialSpaceId={spaceTargetId} loading={loading} onChanged={loadDashboard} />
        )}

        {active === "record" && (
          <RecordView
            text={recordText}
            onTextChange={setRecordText}
            onSubmit={submitObservation}
            submitting={submitting}
            receipt={receipt}
            aiConfigured={data?.aiConfigured ?? false}
            spaces={data?.spaces ?? []}
            onChanged={loadDashboard}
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

      <nav className="bottom-nav" aria-label="主导航">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              className={active === item.key ? "nav-button active" : "nav-button"}
              key={item.key}
              onClick={() => navigate(item.key)}
              aria-current={active === item.key ? "page" : undefined}
            >
              <span className={item.key === "record" ? "record-icon" : ""}>
                <Icon size={item.key === "record" ? 23 : 21} strokeWidth={1.9} />
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </main>
  );
}

function HomeView({
  data,
  loading,
  error,
  onSpace,
  onChanged,
}: {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  onSpace: (spaceId: string) => void;
  onChanged: () => Promise<void>;
}) {
  if (loading) {
    return <div className="center-state"><LoaderCircle className="spin" /><p>正在整理家里的状态…</p></div>;
  }

  if (error || !data) {
    return <div className="empty-state error-state"><X size={22} /><h2>还没连接到家庭数据库</h2><p>{error ?? "请稍后重试"}</p></div>;
  }

  return (
    <div className="content-stack">
      <HomeFloorplan homeMap={data.homeMap} onSpace={onSpace} onChanged={onChanged} />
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
  onChanged,
}: {
  text: string;
  onTextChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  submitting: boolean;
  receipt: string | null;
  aiConfigured: boolean;
  spaces: SpaceSummary[];
  onChanged: () => Promise<void>;
}) {
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoSpace, setPhotoSpace] = useState("");
  const [photoNote, setPhotoNote] = useState("");
  const [photoSubmitting, setPhotoSubmitting] = useState(false);
  const [photoReceipt, setPhotoReceipt] = useState<string | null>(null);
  const [photoSpaces, setPhotoSpaces] = useState<SpaceSummary[]>(spaces);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetch("/api/spaces", { cache: "no-store" })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error("空间列表不可用")))
        .then((payload: { spaces?: SpaceSummary[] }) => setPhotoSpaces(payload.spaces ?? spaces))
        .catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [spaces]);

  async function submitPhoto(event: FormEvent) {
    event.preventDefault();
    if (!photo || photoSubmitting) return;
    if (photo.size > 10 * 1024 * 1024) {
      setPhotoReceipt("图片不能超过 10 MB");
      return;
    }
    setPhotoSubmitting(true);
    setPhotoReceipt(null);
    try {
      const selectedSpace = photoSpaces.find((space) => space.id === photoSpace);
      const context = [selectedSpace?.pathLabel || selectedSpace?.name, photoNote.trim()].filter(Boolean).join("；");
      const formData = new FormData();
      formData.set("image", photo);
      if (context) formData.set("context", context);
      if (selectedSpace) formData.set("targetSpaceId", selectedSpace.id);
      const response = await fetch("/api/observations/image", { method: "POST", body: formData });
      const payload = await response.json() as { message?: string; error?: string; candidates?: unknown[] };
      if (!response.ok) throw new Error(payload.error || "图片分析失败");
      setPhotoReceipt(payload.message || `已生成 ${payload.candidates?.length ?? 0} 条待确认候选`);
      setPhoto(null);
      setPhotoNote("");
      await onChanged();
    } catch (error) {
      setPhotoReceipt(error instanceof Error ? error.message : "图片分析失败");
    } finally {
      setPhotoSubmitting(false);
    }
  }
  return (
    <div className="content-stack record-view">
      <section className="record-intro"><span className="sparkle-circle"><Sparkles size={24} /></span><h2>刚刚家里发生了什么？</h2><p>自然地说就好。系统会先理解，再请你确认，不会悄悄修改重要信息。</p></section>
      <form className="record-form" onSubmit={onSubmit}>
        <textarea aria-label="记录家庭变化" value={text} onChange={(event) => onTextChange(event.target.value)} placeholder="例如：我把备用电池放进客厅立柜第二层了" rows={5} autoFocus />
        <div className="record-form-footer">
          <span className={aiConfigured ? "ai-state ready" : "ai-state"}><span /> {aiConfigured ? "MiniMax 已配置" : "未配置 AI，将保存为待处理"}</span>
          <button className="record-photo-button" type="button" onClick={() => setPhotoOpen((value) => !value)} aria-expanded={photoOpen}><Camera size={17} />照片</button>
          <button className="send-button" type="submit" disabled={!text.trim() || submitting}>{submitting ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}记录</button>
        </div>
      </form>
      {receipt && <div className="receipt" role="status"><Check size={18} /> {receipt}</div>}
      {photoOpen && (
        <form className="photo-form" onSubmit={submitPhoto}>
          <label className="photo-picker"><Camera size={22} /><span><strong>{photo?.name || "拍照或选择图片"}</strong><small>JPEG、PNG、WebP，最大 10 MB</small></span><input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} /></label>
          <label><span>盘点空间</span><select value={photoSpace} onChange={(event) => setPhotoSpace(event.target.value)}><option value="">暂不指定</option>{photoSpaces.map((space) => <option key={space.id} value={space.id}>{space.pathLabel || space.name}</option>)}</select></label>
          <label><span>补充说明</span><input value={photoNote} maxLength={500} onChange={(event) => setPhotoNote(event.target.value)} placeholder="例如：客厅立柜第二层" /></label>
          <button className="primary-action" type="submit" disabled={!photo || photoSubmitting}>{photoSubmitting ? <LoaderCircle className="spin" size={17} /> : <Sparkles size={17} />}{photoSubmitting ? "识别中…" : "生成待确认候选"}</button>
          {photoReceipt && <div className="notice" role="status">{photoReceipt}</div>}
        </form>
      )}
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
