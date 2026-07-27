import { hashExternalMessage } from "@/lib/external-ingestion";

export const DEFAULT_HOME_ASSISTANT_CONVERSATION_ENTITIES = [
  "sensor.xiaomi_lx06_0d1e_conversation",
  "sensor.xiaomi_lx06_1b3b_conversation",
  "sensor.xiaomi_s12_4d90_conversation",
] as const;

export const DEFAULT_HOME_ASSISTANT_HISTORY_DAYS = 7;
export const MAX_HOME_ASSISTANT_HISTORY_DAYS = 30;
const MAX_HISTORY_RESULTS = 500;
const ENTITY_ID_PATTERN = /^[a-z0-9_]+\.[a-z0-9_]+$/;

type HaState = {
  entity_id?: unknown;
  state?: unknown;
  attributes?: unknown;
  last_changed?: unknown;
  last_updated?: unknown;
};

export type ConversationSuspicion = {
  score: number;
  suspected: boolean;
  reasons: string[];
  excludedReason: string | null;
};

export type HomeAssistantConversation = {
  id: string;
  entityId: string;
  sourceLabel: string;
  text: string;
  observedAt: string;
  suspicion: ConversationSuspicion;
};

export type HomeAssistantHistoryWindow = {
  start: Date;
  end: Date;
  days: number;
};

export class HomeAssistantHistoryError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "HomeAssistantHistoryError";
  }
}

export function readHomeAssistantConversationEntities(
  configured = process.env.HOME_ASSISTANT_CONVERSATION_ENTITIES,
) {
  const candidates = configured?.trim()
    ? configured.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean)
    : [...DEFAULT_HOME_ASSISTANT_CONVERSATION_ENTITIES];
  const entities = [...new Set(candidates)].filter((entity) => ENTITY_ID_PATTERN.test(entity));
  if (entities.length === 0 || entities.length > 20) {
    throw new HomeAssistantHistoryError("Home Assistant 对话实体白名单配置无效", 503);
  }
  return entities;
}

export function createHomeAssistantHistoryWindow(days: number, now = new Date()): HomeAssistantHistoryWindow {
  if (!Number.isInteger(days) || days < 1 || days > MAX_HOME_ASSISTANT_HISTORY_DAYS) {
    throw new HomeAssistantHistoryError(`历史范围必须是 1-${MAX_HOME_ASSISTANT_HISTORY_DAYS} 天`, 400);
  }
  if (!Number.isFinite(now.getTime())) throw new HomeAssistantHistoryError("历史查询时间无效", 400);
  return {
    start: new Date(now.getTime() - days * 24 * 60 * 60 * 1_000),
    end: now,
    days,
  };
}

const locationPattern = /(冰箱|冷藏|冷冻|边柜|立柜|电视柜|衣柜|橱柜|鞋柜|储物柜|柜子|抽屉|收纳盒|储物箱|箱子|架子|书架|药箱|卧室|客厅|厨房|卫生间|阳台|车库|地下室)/;
const explicitPattern = /忘无忧/;
const mediaPattern = /(播放|放一首|放首歌|听歌|音乐|有声书|视频|电视剧|电视节目|看电视|下一首|上一首|暂停|继续播放|音量)/;
const controlPattern = /(?:打开|关闭|开启|关掉|启动|停止|调高|调低|调到|设为|开一下|关一下).{0,10}(空调|灯|电视|窗帘|风扇|扫地机|扫地机器人|插座|电脑|热水器|加湿器|空气净化器)/;
const informationPattern = /(天气|几点了|现在几点|报时|新闻|百科|讲个故事|讲故事|拨打电话|打电话|设置闹钟|定个闹钟|计时器)/;
const storagePattern = /(?:放|收|存|搁|藏|移|挪|拿).{0,10}(?:在|进|到|回)/;
const locatedPattern = /(?:在|位于).{0,12}(?:冰箱|冷藏|冷冻|边柜|立柜|电视柜|衣柜|橱柜|鞋柜|储物柜|柜子|抽屉|收纳盒|储物箱|箱子|架子|书架|药箱|卧室|客厅|厨房|卫生间|阳台|车库|地下室)/;
const presencePattern = /(?:里|中|里面).{0,12}(?:有|还有|剩|放着|装着)/;
const lifecyclePattern = /(买了|购入|新添|添置|补了|囤了|丢了|扔了|送人了|处理掉|用完了|吃完了|喝完了)/;
const quantityStatePattern = /(还有|还剩|剩下|增加|减少|用了|吃了|喝了|取了|拿了)/;
const expiryPattern = /(保质期|有效期|生产日期|过期|到期|开封日期|开封了)/;
const quantityPattern = /(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百半几]+)\s*(?:个|件|盒|瓶|包|袋|罐|支|节|片|卷|箱|公斤|千克|克|斤|升|毫升)/;

export function scoreHomeAssistantConversation(text: string): ConversationSuspicion {
  const normalized = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!normalized) return { score: 0, suspected: false, reasons: [], excludedReason: "空内容" };
  if (explicitPattern.test(normalized)) {
    return { score: 6, suspected: true, reasons: ["明确提到忘无忧"], excludedReason: null };
  }
  if (mediaPattern.test(normalized)) {
    return { score: 0, suspected: false, reasons: [], excludedReason: "媒体播放指令" };
  }
  if (controlPattern.test(normalized)) {
    return { score: 0, suspected: false, reasons: [], excludedReason: "智能家居控制指令" };
  }
  if (informationPattern.test(normalized)) {
    return { score: 0, suspected: false, reasons: [], excludedReason: "信息查询或助手指令" };
  }

  let score = 0;
  const reasons: string[] = [];
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(reason);
  };
  if (expiryPattern.test(normalized)) add(3, "包含保质期或开封信息");
  if (lifecyclePattern.test(normalized)) add(3, "包含购入、用完或处置动作");
  if (storagePattern.test(normalized) || locatedPattern.test(normalized)) add(2, "包含存放或位置关系");
  if (presencePattern.test(normalized)) add(2, "描述储物空间中的现有物品");
  if (quantityStatePattern.test(normalized)) add(2, "包含库存变化或余量");
  if (locationPattern.test(normalized)) add(2, "包含家庭储物位置");
  if (quantityPattern.test(normalized)) add(1, "包含数量和单位");

  return { score, suspected: score >= 3, reasons, excludedReason: null };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeConversationText(value: unknown) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 2_000);
}

function parseDate(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function observedAtForState(state: HaState, attributes: Record<string, unknown>, window: HomeAssistantHistoryWindow) {
  const candidates = [attributes.timestamp, state.last_updated, state.last_changed];
  const tolerance = 5 * 60_000;
  for (const candidate of candidates) {
    const parsed = parseDate(candidate);
    if (
      parsed
      && parsed.getTime() >= window.start.getTime() - tolerance
      && parsed.getTime() <= window.end.getTime() + tolerance
    ) return parsed;
  }
  return null;
}

export function parseHomeAssistantHistory(
  payload: unknown,
  allowedEntities: string[],
  window: HomeAssistantHistoryWindow,
) {
  if (!Array.isArray(payload)) throw new HomeAssistantHistoryError("Home Assistant 历史响应格式无效", 502);
  const allowlist = new Set(allowedEntities);
  const deduplicated = new Map<string, HomeAssistantConversation>();

  for (const group of payload) {
    if (!Array.isArray(group)) continue;
    for (const rawState of group) {
      const state = asRecord(rawState) as HaState | null;
      if (!state || typeof state.entity_id !== "string" || !allowlist.has(state.entity_id)) continue;
      const attributes = asRecord(state.attributes);
      if (!attributes) continue;
      // Xiaomi exposes the user's utterance in content. Deliberately ignore
      // answers/history so assistant replies never become inventory candidates.
      const text = normalizeConversationText(attributes.content);
      if (!text || text === "unknown" || text === "unavailable") continue;
      const observedAt = observedAtForState(state, attributes, window);
      if (!observedAt) continue;
      if (observedAt < window.start || observedAt > window.end) continue;
      const observedAtIso = observedAt.toISOString();
      const id = hashExternalMessage([
        "home_assistant",
        state.entity_id,
        observedAtIso,
        text,
      ]);
      const sourceLabel = normalizeConversationText(attributes.friendly_name).slice(0, 160)
        || state.entity_id;
      deduplicated.set(id, {
        id,
        entityId: state.entity_id,
        sourceLabel,
        text,
        observedAt: observedAtIso,
        suspicion: scoreHomeAssistantConversation(text),
      });
    }
  }

  return [...deduplicated.values()]
    .sort((left, right) => right.observedAt.localeCompare(left.observedAt))
    .slice(0, MAX_HISTORY_RESULTS);
}

export async function fetchHomeAssistantConversationHistory(
  days = DEFAULT_HOME_ASSISTANT_HISTORY_DAYS,
  now = new Date(),
) {
  const baseUrl = process.env.HOME_ASSISTANT_URL?.trim();
  const token = process.env.HOME_ASSISTANT_TOKEN?.trim();
  if (!baseUrl || !token) {
    throw new HomeAssistantHistoryError("Home Assistant 历史读取尚未配置", 503);
  }
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new HomeAssistantHistoryError("Home Assistant 地址配置无效", 503);
  }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) {
    throw new HomeAssistantHistoryError("Home Assistant 地址配置无效", 503);
  }

  const entities = readHomeAssistantConversationEntities();
  const window = createHomeAssistantHistoryWindow(days, now);
  const url = new URL(`/api/history/period/${window.start.toISOString()}`, base);
  url.searchParams.set("filter_entity_id", entities.join(","));
  url.searchParams.set("end_time", window.end.toISOString());

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    throw new HomeAssistantHistoryError("无法连接 Home Assistant 历史接口", 502);
  }
  if (!response.ok) throw new HomeAssistantHistoryError("Home Assistant 历史接口返回错误", 502);
  const payload = await response.json().catch(() => null);
  return {
    entities,
    window,
    conversations: parseHomeAssistantHistory(payload, entities, window),
  };
}
