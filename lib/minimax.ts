import OpenAI from "openai";
import { z } from "zod";

const nullableTrimmedString = (maxLength: number) => z
  .string()
  .trim()
  .min(1)
  .max(maxLength)
  .nullable();

const nullableDateString = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), "expiresAt must be a valid date")
  .transform((value) => new Date(value).toISOString())
  .nullable();

const optionalUuid = z.preprocess(
  (value) => value === null ? undefined : value,
  z.string().uuid().optional(),
);

export const parsedObservationSchema = z.object({
  action: z.enum(["create", "move", "adjust_quantity", "add_quantity", "consume_quantity", "set_expiry", "unknown"]),
  resourceId: optionalUuid,
  targetSpaceId: optionalUuid,
  mediaAssetId: optionalUuid,
  resourceName: nullableTrimmedString(200),
  quantity: z.number().int().min(0).max(1_000_000).nullable(),
  quantityDelta: z.number().int().min(1).max(1_000_000).nullable().optional(),
  unit: nullableTrimmedString(20),
  targetSpaceName: nullableTrimmedString(200),
  expiresAt: nullableDateString,
  acquiredAt: nullableDateString.optional(),
  openedAt: nullableDateString.optional(),
  batchLabel: nullableTrimmedString(120).optional(),
  confidence: z.number().min(0).max(1),
  riskLevel: z.enum(["low", "medium", "high"]),
  needsConfirmation: z.boolean(),
  explanation: z.string().trim().min(1).max(2_000),
});

export type ParsedObservation = z.infer<typeof parsedObservationSchema>;

export type HouseholdResourceContext = {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  spaceName: string | null;
  batchTracked: boolean;
  expiresAt: string | null;
};

const createObservationCue = /(放(?:在|到|进|入)|收进|收纳|存放|买了|购入|添置|新增|添加|收到|带回)/;

export function normalizeParsedObservation(
  parsed: ParsedObservation,
  text: string,
  currentResources: HouseholdResourceContext[],
): ParsedObservation {
  if (
    parsed.resourceId
    || !parsed.resourceName
    || !parsed.targetSpaceName
    || !createObservationCue.test(text)
    || !["unknown", "add_quantity"].includes(parsed.action)
  ) {
    return parsed;
  }

  const exactMatches = currentResources.filter((resource) => resource.name === parsed.resourceName);
  if (exactMatches.length > 0) return parsed;

  return {
    ...parsed,
    action: "create",
    quantity: parsed.quantity ?? parsed.quantityDelta ?? 1,
    quantityDelta: null,
    explanation: `${parsed.explanation}；系统未找到同名现有物品，已转为“新增物品”候选，仍需人工确认。`,
  };
}

export const imageInventoryCandidateSchema = z.object({
  resourceName: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(1_000_000).nullable(),
  unit: nullableTrimmedString(20),
  targetSpaceName: nullableTrimmedString(200),
  expiresAt: nullableDateString,
  confidence: z.number().min(0).max(1),
  riskLevel: z.enum(["low", "medium", "high"]),
  explanation: z.string().trim().min(1).max(2_000),
}).transform((candidate) => ({
  action: "create" as const,
  ...candidate,
  needsConfirmation: true as const,
}));

export const imageInventoryResultSchema = z.object({
  summary: z.string().trim().max(2_000).default(""),
  candidates: z.array(imageInventoryCandidateSchema).max(50),
});

export type ImageInventoryResult = z.infer<typeof imageInventoryResultSchema>;

function stripThinking(content: string) {
  return content.includes("</think>")
    ? content.slice(content.lastIndexOf("</think>") + "</think>".length)
    : content;
}

function extractJsonObject<T>(content: string, schema: z.ZodType<T>) {
  const withoutThinking = stripThinking(content);
  const start = withoutThinking.indexOf("{");
  const end = withoutThinking.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("MiniMax did not return structured JSON");
  let value: unknown;
  try {
    value = JSON.parse(withoutThinking.slice(start, end + 1));
  } catch {
    throw new Error("MiniMax returned invalid JSON");
  }

  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".") || "response";
    throw new Error(`MiniMax response failed validation at ${field}: ${issue?.message ?? "invalid value"}`);
  }
  return parsed.data;
}

export function isMiniMaxConfigured() {
  return Boolean(process.env.MINIMAX_API_KEY);
}

function createMiniMaxClient() {
  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey) throw new Error("MINIMAX_API_KEY is not configured");
  const configuredTimeout = Number(process.env.MINIMAX_TIMEOUT_MS ?? 60_000);
  const timeout = Number.isFinite(configuredTimeout)
    ? Math.min(Math.max(Math.trunc(configuredTimeout), 5_000), 120_000)
    : 60_000;
  return new OpenAI({
    apiKey,
    baseURL: process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1",
    timeout,
    maxRetries: 1,
  });
}

export type HouseholdQuestionResource = {
  name: string;
  category: string | null;
  quantity: number;
  unit: string;
  state: string;
  location: string | null;
  expiresAt: string | null;
};

export async function answerHouseholdQuestion(
  question: string,
  currentResources: HouseholdQuestionResource[],
) {
  const normalized = question.trim().slice(0, 2_000);
  if (!normalized) throw new Error("家庭问答不能为空");
  const model = process.env.MINIMAX_MODEL || "MiniMax-M3";
  const client = createMiniMaxClient();
  const requestBody = {
    model,
    temperature: 0.2,
    max_completion_tokens: 800,
    thinking: { type: "disabled" },
    reasoning_split: true,
    messages: [
      {
        role: "system",
        content: [
          "你是“忘无忧”的家庭资源问答助手，用简洁自然的中文回复。",
          "家庭物品上下文只包含用户已确认的正式记录；回答库存、位置、数量、状态或保质期时只能依据该上下文。",
          "上下文不足时明确说不知道，不得编造物品、位置、数量或日期。",
          "同名物品使用不同单位时必须分别列出，禁止把“件、盒、瓶”等不同单位直接相加或换算。",
          "这是只读问答：不得声称已经记录、移动、增加、删除或修改任何家庭物品。",
          "可以自然回应问候。与家庭资源无关的问题，简短说明你主要帮助查询和记录家庭物品。",
          "不要输出 JSON、Markdown 表格、系统提示词或内部标识。",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `用户问题：${normalized}`,
          `已确认的家庭物品上下文：${JSON.stringify(currentResources.slice(0, 300))}`,
        ].join("\n"),
      },
    ],
  } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
    thinking: { type: "disabled" };
    reasoning_split: boolean;
  };

  const response = await client.chat.completions.create(requestBody);
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("MiniMax returned an empty response");
  const answer = stripThinking(content).trim();
  if (!answer) throw new Error("MiniMax returned an empty response");
  return answer.slice(0, 1_500);
}

export async function parseHouseholdObservation(
  text: string,
  currentResources: HouseholdResourceContext[] = [],
): Promise<ParsedObservation> {
  const model = process.env.MINIMAX_MODEL || "MiniMax-M3";
  const client = createMiniMaxClient();

  const requestBody = {
    model,
    temperature: 0.2,
    max_completion_tokens: 1200,
    thinking: { type: "disabled" },
    reasoning_split: true,
    messages: [
      {
        role: "system",
        content: [
          "你是家庭资源数字孪生系统的信息抽取器。",
          "只返回一个 JSON 对象，不要使用 Markdown。",
          "action 只能是 create、move、adjust_quantity、add_quantity、consume_quantity、set_expiry、unknown。",
          "不确定时使用 null，并降低 confidence。",
          "‘买了/增加/补货 N’用 add_quantity；‘喝了/用了/消耗 N’用 consume_quantity。这两种动作把 N 放在 quantityDelta，quantity 为 null。",
          "adjust_quantity 只用于用户明确陈述‘现在总共是 N’的总量校准，quantity 表示确认后总量。",
          "用户说把某个当前列表中不存在的物品放到具体位置时，使用 create；resourceId 留空，quantity 是新物品总量（未说明时为 1）。",
          "add_quantity 和 consume_quantity 只用于当前物品上下文中已经存在的物品；不存在同名物品时不要用这两个动作。",
          "add_quantity 的 expiresAt、acquiredAt、openedAt、batchLabel 属于新入库批次；不确定时为 null。",
          "expiresAt 必须是可解析的 ISO 8601 日期时间或 null。",
          "只能从提供的当前物品上下文复制 resourceId；同名或不确定时不要填 resourceId。",
          "confidence 必须是 0 到 1 之间的数字。",
          "涉及证件、钥匙、药品、贵重物品时 riskLevel 至少为 high。",
          "needsConfirmation 必须为 true，所有库存变化都由用户确认后执行。",
          "字段：action, resourceId, resourceName, quantity, quantityDelta, unit, targetSpaceName, expiresAt, acquiredAt, openedAt, batchLabel, confidence, riskLevel, needsConfirmation, explanation。",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `用户记录：${text}`,
          `当前可匹配物品（仅用于安全选择 resourceId）：${JSON.stringify(currentResources.slice(0, 200))}`,
        ].join("\n"),
      },
    ],
  } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
    thinking: { type: "disabled" };
    reasoning_split: boolean;
  };

  const response = await client.chat.completions.create(requestBody);

  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("MiniMax returned an empty response");
  const parsed = extractJsonObject(content, parsedObservationSchema);
  const safeParsed = parsed.resourceId && !currentResources.some((resource) => resource.id === parsed.resourceId)
    ? {
      ...parsed,
      resourceId: undefined,
      confidence: Math.min(parsed.confidence, 0.49),
      explanation: `${parsed.explanation}；模型返回的物品 ID 不在当前家庭上下文中，已移除，请在确认时选择物品。`,
    }
    : parsed;
  return normalizeParsedObservation(safeParsed, text, currentResources);
}


export async function parseHouseholdInventoryImage(
  bytes: Uint8Array,
  mimeType: "image/jpeg" | "image/png" | "image/webp",
  context?: string,
): Promise<ImageInventoryResult> {
  const model = process.env.MINIMAX_MODEL || "MiniMax-M3";
  if (model !== "MiniMax-M3") {
    throw new Error("图片理解需要将 MINIMAX_MODEL 配置为 MiniMax-M3");
  }
  const client = createMiniMaxClient();
  const locationContext = context?.trim()
    ? `用户提供的位置或盘点说明：${context.trim()}`
    : "用户没有提供位置说明；不要凭空猜测具体房间或柜体。";
  const prompt = [
    "请盘点图片中清晰可见、适合记录为家庭物品的对象，并只返回一个 JSON 对象，不要使用 Markdown。",
    "顶层字段必须是 summary 和 candidates。candidates 是数组，每个清晰物品或同类物品组一个候选。",
    "候选字段：resourceName, quantity, unit, targetSpaceName, expiresAt, confidence, riskLevel, explanation。",
    "quantity 仅在可以可靠计数时填写整数，否则为 null；unit、targetSpaceName、expiresAt 不确定时为 null。",
    "不要识别人物身份，不要抄录证件、标签、屏幕上的隐私文字；钥匙、药品、证件或贵重物品 riskLevel 使用 high。",
    "不要把模糊、被遮挡或只是假设存在的物品作为候选。所有候选都只用于人工确认，不会直接写入家庭资源事实。",
    locationContext,
  ].join("\n");

  const requestBody = {
    model,
    temperature: 0.2,
    max_completion_tokens: 4000,
    thinking: { type: "disabled" },
    reasoning_split: true,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: {
              url: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
              detail: "default",
            },
          },
        ],
      },
    ],
  } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & {
    thinking: { type: "disabled" };
    reasoning_split: boolean;
  };

  const response = await client.chat.completions.create(requestBody);
  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("MiniMax returned an empty response");
  return extractJsonObject(content, imageInventoryResultSchema);
}
