import { hashExternalMessage } from "@/lib/external-ingestion";

export type FeishuMessageInput = {
  senderType: string;
  messageId: string;
  chatId: string;
  chatType: string;
  messageType: string;
  content: string;
  createTime: string;
  mentionKeys?: string[];
};

export type FeishuIntent =
  | { kind: "record"; text: string }
  | { kind: "resource_query"; query: string }
  | { kind: "space_contents"; query: string }
  | { kind: "conversation"; text: string }
  | { kind: "summary" }
  | { kind: "help" };

const RECORD_PREFIX = "忘无忧";
const SUMMARY_PATTERN = /^(?:家庭)?(?:提醒|汇总|状态|摘要)(?:情况)?[。.!！?？]*$/;
const HELP_PATTERN = /^(?:帮助|help|怎么用|用法)[。.!！?？]*$/i;
const EXPLICIT_RECORD_PATTERN = /^(?:记录|记一下|帮我记(?:一下)?)[\s:：,，]+|(?:放(?:在|到|进|入)|收进|收纳|存放|移到|搬到|买了|购入|添置|新增|添加|收到|带回|补货|喝了|吃了|用了|消耗|用完|喝完|吃完|过期|坏了|丢了|扔了|开封|打开)/;

export function isFeishuConfigured() {
  return Boolean(process.env.FEISHU_APP_ID?.trim() && process.env.FEISHU_APP_SECRET?.trim());
}

export function configuredFeishuChatIds() {
  return new Set(
    (process.env.FEISHU_ALLOWED_CHAT_IDS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

export function hashFeishuMessageId(messageId: string) {
  return hashExternalMessage(["feishu", messageId]);
}

export function parseFeishuTextContent(content: string) {
  try {
    const parsed = JSON.parse(content) as { text?: unknown };
    return typeof parsed.text === "string" ? parsed.text.trim() : null;
  } catch {
    return null;
  }
}

function stripMentions(text: string, mentionKeys: string[]) {
  let value = text;
  for (const key of mentionKeys) value = value.replaceAll(key, " ");
  return value.replace(/\s+/g, " ").trim();
}

export function normalizeFeishuMessage(input: FeishuMessageInput) {
  if (input.senderType !== "user" || input.messageType !== "text") return null;
  const parsedText = parseFeishuTextContent(input.content);
  if (!parsedText) return null;

  const allowedChatIds = configuredFeishuChatIds();
  if (allowedChatIds.size > 0 && !allowedChatIds.has(input.chatId)) return null;

  const mentionKeys = input.mentionKeys ?? [];
  const mentionedBot = mentionKeys.some((key) => parsedText.includes(key));
  const withoutMentions = stripMentions(parsedText, mentionKeys);
  const hasPrefix = withoutMentions.startsWith(RECORD_PREFIX);
  if (input.chatType !== "p2p" && !mentionedBot && !hasPrefix) return null;

  const text = (hasPrefix ? withoutMentions.slice(RECORD_PREFIX.length) : withoutMentions)
    .replace(/^[\s:：,，]+/, "")
    .trim();
  if (!text || text.length > 2_000) return null;

  const occurredAt = /^\d{13}$/.test(input.createTime)
    ? new Date(Number(input.createTime))
    : new Date(input.createTime);
  if (Number.isNaN(occurredAt.getTime())) return null;

  return { text, occurredAt, mentionedBot, hadPrefix: hasPrefix };
}

export function classifyFeishuIntent(text: string): FeishuIntent {
  const normalized = text.trim();
  if (HELP_PATTERN.test(normalized)) return { kind: "help" };
  if (SUMMARY_PATTERN.test(normalized)) return { kind: "summary" };

  const spaceContents = normalized.match(
    /^(.+?)(?:里面|里|内|中)?(?:还|都|现在|目前)*有(?:什么|哪些)(?:东西|物品|资源|存货|库存)?[。.!！?？]*$/,
  );
  if (spaceContents?.[1]?.trim()) {
    return { kind: "space_contents", query: spaceContents[1].trim() };
  }

  const leadingQuery = normalized.match(/^(?:查找|查询|找一下|帮我找|找)\s*(.+)$/);
  if (leadingQuery?.[1]) {
    const query = leadingQuery[1]
      .replace(/(?:放在)?(?:在哪里|在哪|哪里|哪儿|在什么位置)|的位置|位置|[。.!！?？]+$/g, "")
      .trim();
    if (query) return { kind: "resource_query", query };
  }

  const trailingQuery = normalized.match(/^(.+?)(?:放在)?(?:在哪里|在哪|哪里|哪儿|在什么位置)[。.!！?？]*$/);
  if (trailingQuery?.[1]?.trim()) {
    return { kind: "resource_query", query: trailingQuery[1].trim() };
  }

  if (EXPLICIT_RECORD_PATTERN.test(normalized)) return { kind: "record", text: normalized };
  return { kind: "conversation", text: normalized };
}

export function feishuHelpText() {
  return [
    "我可以把家庭物品变化记入待确认队列，也可以查询正式记录。",
    "记录：备用电池放在客厅立柜第二层",
    "查询：备用电池在哪里",
    "空间：冰箱里有什么",
    "提醒：发送“提醒”查看临期、低库存和待确认数量。",
    "自然问答：冰箱还有多少牛奶",
    "只有明确的物品变化陈述才会进入待确认队列。",
    "群聊中请 @机器人，或以“忘无忧”开头。",
  ].join("\n");
}
