import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as Lark from "@larksuiteoapi/node-sdk";
import {
  claimExternalIngestion,
  enqueueClaimedExternalTextObservation,
  failExternalIngestion,
  sanitizeExternalIngestionError,
} from "../lib/external-ingestion";
import {
  classifyFeishuIntent,
  feishuHelpText,
  hashFeishuMessageId,
  isFeishuConfigured,
  normalizeFeishuMessage,
  type FeishuIntent,
  type FeishuMessageInput,
} from "../lib/feishu";

type FeishuBotState =
  | "starting"
  | "connected"
  | "reconnecting"
  | "not_configured"
  | "degraded"
  | "stopping"
  | "stopped"
  | "failed";

export type FeishuBotStatus = {
  version: 1;
  state: FeishuBotState;
  startedAt: string;
  updatedAt: string;
  processedMessages: number;
  ignoredMessages: number;
  failedMessages: number;
  lastMessageAt?: string;
  lastAction?: FeishuIntent["kind"];
  lastError?: string;
};

type StatusInput = Omit<FeishuBotStatus, "updatedAt">;

type FeishuReceiveEvent = {
  sender: { sender_type: string };
  message: {
    message_id: string;
    create_time: string;
    chat_id: string;
    chat_type: string;
    message_type: string;
    content: string;
    mentions?: Array<{ key: string }>;
  };
};

export function resolveFeishuBotStatusPath(value = process.env.FEISHU_BOT_STATUS_PATH) {
  return path.resolve(process.cwd(), value?.trim() || "data/feishu-bot-status.json");
}

export async function writeFeishuBotStatus(
  status: StatusInput,
  statusPath = resolveFeishuBotStatusPath(),
) {
  const resolvedPath = path.resolve(statusPath);
  const directory = path.dirname(resolvedPath);
  const temporaryPath = `${resolvedPath}.${process.pid}.${randomUUID()}.tmp`;
  const payload: FeishuBotStatus = { ...status, updatedAt: new Date().toISOString() };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, resolvedPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return payload;
}

function formatReminderSummary(summary: {
  warningDays: number;
  counts: { expired: number; expiringSoon: number; lowStock: number; pendingConfirmations: number };
}) {
  const { counts, warningDays } = summary;
  return [
    `家庭提醒（未来 ${warningDays} 天）`,
    `• 已过期：${counts.expired}`,
    `• 即将到期：${counts.expiringSoon}`,
    `• 低库存：${counts.lowStock}`,
    `• 待确认：${counts.pendingConfirmations}`,
  ].join("\n");
}

function safeConnectionError(error: unknown) {
  return sanitizeExternalIngestionError(error).slice(0, 500);
}

export async function runFeishuBot() {
  const startedAt = new Date().toISOString();
  let state: FeishuBotState = "starting";
  let processedMessages = 0;
  let ignoredMessages = 0;
  let failedMessages = 0;
  let lastMessageAt: string | undefined;
  let lastAction: FeishuBotStatus["lastAction"];
  let lastError: string | undefined;
  let stopSignal: "SIGINT" | "SIGTERM" | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  const activeEventTasks = new Set<Promise<void>>();

  const snapshot = (): StatusInput => ({
    version: 1,
    state,
    startedAt,
    processedMessages,
    ignoredMessages,
    failedMessages,
    ...(lastMessageAt ? { lastMessageAt } : {}),
    ...(lastAction ? { lastAction } : {}),
    ...(lastError ? { lastError } : {}),
  });
  const persist = () => writeFeishuBotStatus(snapshot());
  const waitForStop = () => new Promise<void>((resolve) => {
    const stop = (signal: "SIGINT" | "SIGTERM") => {
      if (stopSignal) return;
      stopSignal = signal;
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
      resolve();
    };
    const onSigint = () => stop("SIGINT");
    const onSigterm = () => stop("SIGTERM");
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
  });

  await persist();
  if (!isFeishuConfigured()) {
    state = "not_configured";
    await persist();
    heartbeat = setInterval(() => void persist().catch(() => undefined), 30_000);
    await waitForStop();
    if (heartbeat) clearInterval(heartbeat);
    state = "stopped";
    await persist();
    return;
  }

  const baseConfig = {
    appId: process.env.FEISHU_APP_ID!.trim(),
    appSecret: process.env.FEISHU_APP_SECRET!.trim(),
    appType: Lark.AppType.SelfBuild,
    domain: Lark.Domain.Feishu,
    loggerLevel: Lark.LoggerLevel.error,
  };
  const client = new Lark.Client(baseConfig);
  const [{
    findHouseholdResources,
    findHouseholdSpaceContents,
    formatFeishuResourceMatches,
    formatFeishuSpaceContents,
    listHouseholdResourcesForQuestion,
  }, { getHouseholdReminderSummary }, { answerHouseholdQuestion, isMiniMaxConfigured }] = await Promise.all([
    import("../lib/household-query"),
    import("../lib/reminder-service"),
    import("../lib/minimax"),
  ]);

  const reply = async (messageId: string, text: string) => {
    const response = await client.im.v1.message.reply({
      path: { message_id: messageId },
      data: {
        msg_type: "text",
        content: JSON.stringify({ text: text.slice(0, 3_500) }),
        uuid: hashFeishuMessageId(messageId).slice(0, 32),
      },
    });
    if (response.code && response.code !== 0) throw new Error(`飞书消息回复失败（${response.code}）`);
  };

  const processEvent = async (data: FeishuReceiveEvent) => {
    const input: FeishuMessageInput = {
      senderType: data.sender.sender_type,
      messageId: data.message.message_id,
      chatId: data.message.chat_id,
      chatType: data.message.chat_type,
      messageType: data.message.message_type,
      content: data.message.content,
      createTime: data.message.create_time,
      mentionKeys: data.message.mentions?.map((mention) => mention.key),
    };
    const normalized = normalizeFeishuMessage(input);
    if (!normalized) {
      ignoredMessages += 1;
      return;
    }

    const intent = classifyFeishuIntent(normalized.text);
    lastAction = intent.kind;
    lastMessageAt = new Date().toISOString();
    try {
      if (intent.kind === "help") {
        await reply(input.messageId, feishuHelpText());
      } else if (intent.kind === "summary") {
        await reply(input.messageId, formatReminderSummary(await getHouseholdReminderSummary()));
      } else if (intent.kind === "space_contents") {
        const contents = await findHouseholdSpaceContents(intent.query);
        await reply(input.messageId, formatFeishuSpaceContents(intent.query, contents));
      } else if (intent.kind === "resource_query") {
        const matches = await findHouseholdResources(intent.query, 10);
        await reply(input.messageId, formatFeishuResourceMatches(intent.query, matches));
      } else if (intent.kind === "conversation") {
        if (!isMiniMaxConfigured()) {
          await reply(
            input.messageId,
            "我把这理解为聊天或问题，所以没有写入记录。MiniMax 尚未配置，目前可以问“冰箱里有什么”“备用电池在哪里”或发送“提醒”。",
          );
        } else {
          const currentResources = await listHouseholdResourcesForQuestion();
          const answer = await answerHouseholdQuestion(intent.text, currentResources.map((resource) => ({
            name: resource.name,
            category: resource.category,
            quantity: resource.quantity,
            unit: resource.unit,
            state: resource.state,
            location: resource.pathLabel || resource.spaceName,
            expiresAt: resource.expiresAt?.toISOString() ?? null,
          })));
          await reply(input.messageId, answer);
        }
      } else {
        const claim = await claimExternalIngestion(
          "feishu",
          hashFeishuMessageId(input.messageId),
          input.chatType === "p2p" ? "飞书私聊" : "飞书群聊",
          normalized.occurredAt,
        );
        if (!claim.claimed) {
          await reply(input.messageId, claim.ingestion.status === "imported"
            ? "这条记录已经进入待确认队列，无需重复提交。"
            : "这条记录正在处理中，请稍后在任务页查看。");
        } else {
          try {
            await enqueueClaimedExternalTextObservation(claim.ingestion.id, intent.text, "feishu");
            await reply(input.messageId, "已安全保存并加入 AI 解析队列；确认前不会修改家庭物品。请稍后在“任务”中核对。");
          } catch (error) {
            await failExternalIngestion(claim.ingestion.id, error);
            throw error;
          }
        }
      }
      processedMessages += 1;
      lastError = undefined;
      state = "connected";
    } catch (error) {
      failedMessages += 1;
      lastError = safeConnectionError(error);
      state = "degraded";
      await reply(input.messageId, "这条消息暂时处理失败，原始家庭事实没有被修改。请稍后重试。").catch(() => undefined);
    }
    await persist();
  };

  const eventDispatcher = new Lark.EventDispatcher({}).register({
    "im.message.receive_v1": async (data) => {
      // Feishu expects an event acknowledgement within three seconds. Persist
      // and reply outside the acknowledgement path; database idempotency makes
      // a platform retry safe.
      const task = processEvent(data).catch(async (error) => {
        failedMessages += 1;
        lastError = safeConnectionError(error);
        state = "degraded";
        await persist().catch(() => undefined);
      });
      activeEventTasks.add(task);
      void task.finally(() => activeEventTasks.delete(task));
    },
  });

  const wsClient = new Lark.WSClient({
    ...baseConfig,
    handshakeTimeoutMs: 15_000,
    onReady: () => {
      state = "connected";
      lastError = undefined;
      void persist().catch(() => undefined);
    },
    onReconnecting: () => {
      state = "reconnecting";
      void persist().catch(() => undefined);
    },
    onReconnected: () => {
      state = "connected";
      lastError = undefined;
      void persist().catch(() => undefined);
    },
    onError: (error) => {
      state = "degraded";
      lastError = safeConnectionError(error);
      void persist().catch(() => undefined);
    },
  });

  try {
    await wsClient.start({ eventDispatcher });
    heartbeat = setInterval(() => void persist().catch(() => undefined), 30_000);
    await waitForStop();
    state = "stopping";
    await persist();
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    wsClient.close({ force: true });
    if (activeEventTasks.size > 0) {
      await Promise.race([
        Promise.allSettled([...activeEventTasks]),
        new Promise((resolve) => setTimeout(resolve, 10_000)),
      ]);
    }
    const { sqlClient } = await import("../lib/db");
    await sqlClient.end().catch(() => undefined);
    state = "stopped";
    await persist();
  }
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectExecution) {
  runFeishuBot().catch(async (error) => {
    const safeError = safeConnectionError(error);
    process.stderr.write("[feishu-bot] service failed; inspect the private status file for details\n");
    await writeFeishuBotStatus({
      version: 1,
      state: "failed",
      startedAt: new Date().toISOString(),
      processedMessages: 0,
      ignoredMessages: 0,
      failedMessages: 1,
      lastError: safeError,
    }).catch(() => undefined);
    process.exitCode = 1;
  });
}
