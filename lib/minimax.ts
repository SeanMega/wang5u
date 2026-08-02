import OpenAI from "openai";
import { z } from "zod";
import {
  resolveObservationStorageLocation,
  storageCellSpaces,
} from "@/lib/observation-location";

const nullableTrimmedString = (maxLength: number) => z
  .string()
  .trim()
  .min(1)
  .max(maxLength)
  .nullable();

const nullableDateString = (fieldName = "date") => z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), `${fieldName} must be a valid date`)
  .transform((value) => new Date(value).toISOString())
  .nullable();

const optionalUuid = z.preprocess(
  (value) => value === null ? undefined : value,
  z.string().uuid().optional(),
);

const nullableAmbiguities = z.preprocess(
  (value) => typeof value === "string"
    ? (value.trim() ? [value.trim()] : null)
    : value,
  z.array(z.string().trim().min(1).max(500)).max(20).nullable(),
).default(null);

function normalizeModelConfidence(value: unknown) {
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLocaleLowerCase("en-US");
  if (!normalized) return value;
  const numericMatch = normalized.match(/\d+(?:\.\d+)?/);
  if (numericMatch) {
    const numeric = Number(numericMatch[0]);
    return normalized.includes("%") || numeric > 1 ? numeric / 100 : numeric;
  }
  if (normalized.includes("high") || normalized.includes("高")) return 0.9;
  if (normalized.includes("medium") || normalized.includes("中")) return 0.65;
  if (normalized.includes("low") || normalized.includes("低")) return 0.4;
  return value;
}

const modelConfidenceSchema = z.preprocess(
  normalizeModelConfidence,
  z.number().min(0).max(1),
);

export const parsedObservationSchema = z.object({
  action: z.enum(["create", "move", "adjust_quantity", "add_quantity", "consume_quantity", "set_expiry", "unknown"]),
  resourceId: optionalUuid,
  targetSpaceId: optionalUuid,
  mediaAssetId: optionalUuid,
  mediaAssetIds: z.array(z.string().uuid()).min(1).max(2).optional(),
  resourceName: nullableTrimmedString(200),
  brand: nullableTrimmedString(120).optional(),
  sizeLabel: nullableTrimmedString(120).optional(),
  quantity: z.number().int().min(0).max(1_000_000).nullable(),
  quantityDelta: z.number().int().min(1).max(1_000_000).nullable().optional(),
  unit: nullableTrimmedString(20),
  targetSpaceName: nullableTrimmedString(200),
  expiresAt: nullableDateString("expiresAt"),
  producedAt: nullableDateString("producedAt").optional(),
  shelfLifeValue: z.number().int().min(1).max(10_000).nullable().optional(),
  shelfLifeUnit: z.enum(["day", "month", "year"]).nullable().optional(),
  storageCondition: nullableTrimmedString(500).optional(),
  openedShelfLifeDays: z.number().int().min(1).max(10_000).nullable().optional(),
  rawDateText: nullableTrimmedString(2_000).optional(),
  dateSource: z.enum([
    "explicit_expiry",
    "produced_plus_shelf_life",
    "ambiguous",
    "none",
  ]).nullable().optional(),
  ambiguities: nullableAmbiguities.optional(),
  acquiredAt: nullableDateString("acquiredAt").optional(),
  openedAt: nullableDateString("openedAt").optional(),
  batchLabel: nullableTrimmedString(120).optional(),
  confidence: modelConfidenceSchema,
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

export type HouseholdSpaceContext = {
  id: string;
  parentId: string | null;
  name: string;
  kind: string;
  pathLabel: string;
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

export function normalizeParsedObservationLocation(
  parsed: ParsedObservation,
  text: string,
  currentSpaces: HouseholdSpaceContext[],
): ParsedObservation {
  const storageLocations = storageCellSpaces(currentSpaces);
  let normalized = parsed;
  if (
    normalized.targetSpaceId
    && !storageLocations.some((space) => space.id === normalized.targetSpaceId)
  ) {
    normalized = {
      ...normalized,
      targetSpaceId: undefined,
      confidence: Math.min(normalized.confidence, 0.49),
      explanation: `${normalized.explanation}；模型返回的地点 ID 不是当前家庭的有效存放格，已移除，请在确认时选择地点。`,
    };
  }

  const resolvedLocation = resolveObservationStorageLocation(
    text,
    normalized.targetSpaceName,
    currentSpaces,
  );
  if (
    normalized.targetSpaceId
    && resolvedLocation.spaceId
    && normalized.targetSpaceId !== resolvedLocation.spaceId
  ) {
    return {
      ...normalized,
      targetSpaceId: undefined,
      confidence: Math.min(normalized.confidence, 0.49),
      explanation: `${normalized.explanation}；模型选择的地点与对话中的唯一位置不一致，已留待人工选择。`,
    };
  }
  if (!normalized.targetSpaceId && resolvedLocation.spaceId) {
    return {
      ...normalized,
      targetSpaceId: resolvedLocation.spaceId,
    };
  }
  return normalized;
}

export const imageInventoryCandidateSchema = z.object({
  resourceName: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(1_000_000).nullable(),
  unit: nullableTrimmedString(20),
  targetSpaceName: nullableTrimmedString(200),
  expiresAt: nullableDateString("expiresAt"),
  brand: nullableTrimmedString(120).default(null),
  sizeLabel: nullableTrimmedString(120).default(null),
  producedAt: nullableDateString("producedAt").default(null),
  shelfLifeValue: z.number().int().min(1).max(10_000).nullable().default(null),
  shelfLifeUnit: z.enum(["day", "month", "year"]).nullable().default(null),
  storageCondition: nullableTrimmedString(500).default(null),
  openedShelfLifeDays: z.number().int().min(1).max(10_000).nullable().default(null),
  batchLabel: nullableTrimmedString(120).default(null),
  rawDateText: nullableTrimmedString(2_000).default(null),
  dateSource: z.enum([
    "explicit_expiry",
    "produced_plus_shelf_life",
    "ambiguous",
    "none",
  ]).nullable().default(null),
  ambiguities: nullableAmbiguities,
  confidence: modelConfidenceSchema,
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
  currentSpaces: HouseholdSpaceContext[] = [],
): Promise<ParsedObservation> {
  const model = process.env.MINIMAX_MODEL || "MiniMax-M3";
  const client = createMiniMaxClient();
  const storageLocations = storageCellSpaces(currentSpaces).slice(0, 300);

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
          "认真提取‘放在、收进、在……里面、最上层、最下面’等表述中的存放地点，保留为 targetSpaceName；不得因为口语、不完整路径或语音识别近音字而丢弃地点。",
          "targetSpaceId 只能从提供的可选存放格清单中原样复制，并且应选择最深层的具体储物格；只有能唯一对应时才填写，无法唯一对应时留空并保留 targetSpaceName 让用户确认。",
          "confidence 必须是 0 到 1 之间的数字。",
          "涉及证件、钥匙、药品、贵重物品时 riskLevel 至少为 high。",
          "needsConfirmation 必须为 true，所有库存变化都由用户确认后执行。",
          "字段：action, resourceId, resourceName, quantity, quantityDelta, unit, targetSpaceId, targetSpaceName, expiresAt, acquiredAt, openedAt, batchLabel, confidence, riskLevel, needsConfirmation, explanation。",
        ].join("\n"),
      },
      {
        role: "user",
        content: [
          `用户记录：${text}`,
          `当前可匹配物品（仅用于安全选择 resourceId）：${JSON.stringify(currentResources.slice(0, 200))}`,
          `可选存放格（仅用于安全选择 targetSpaceId）：${JSON.stringify(storageLocations.map((space) => ({
            id: space.id,
            name: space.name,
            pathLabel: space.pathLabel,
            kind: space.kind,
          })))}`,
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
  const locationSafeParsed = normalizeParsedObservationLocation(safeParsed, text, currentSpaces);
  return normalizeParsedObservation(locationSafeParsed, text, currentResources);
}


export type HouseholdInventoryImageMimeType = "image/jpeg" | "image/png" | "image/webp";

export type HouseholdInventoryImageInput = {
  bytes: Uint8Array;
  mimeType: HouseholdInventoryImageMimeType;
};

export function parseHouseholdInventoryImage(
  bytes: Uint8Array,
  mimeType: HouseholdInventoryImageMimeType,
  context?: string,
): Promise<ImageInventoryResult>;
export function parseHouseholdInventoryImage(
  images: readonly HouseholdInventoryImageInput[],
  context?: string,
): Promise<ImageInventoryResult>;
export async function parseHouseholdInventoryImage(
  bytesOrImages: Uint8Array | readonly HouseholdInventoryImageInput[],
  mimeTypeOrContext?: HouseholdInventoryImageMimeType | string,
  legacyContext?: string,
): Promise<ImageInventoryResult> {
  const images: readonly HouseholdInventoryImageInput[] = bytesOrImages instanceof Uint8Array
    ? [{
      bytes: bytesOrImages,
      mimeType: mimeTypeOrContext as HouseholdInventoryImageMimeType,
    }]
    : bytesOrImages;
  const context = bytesOrImages instanceof Uint8Array ? legacyContext : mimeTypeOrContext;
  if (images.length < 1 || images.length > 2) {
    throw new Error("图片识别需要提供 1 到 2 张图片");
  }
  if (images.some((image) => !["image/jpeg", "image/png", "image/webp"].includes(image.mimeType))) {
    throw new Error("图片只支持 JPEG、PNG 或 WebP 格式");
  }

  const model = process.env.MINIMAX_MODEL || "MiniMax-M3";
  if (model !== "MiniMax-M3") {
    throw new Error("图片理解需要将 MINIMAX_MODEL 配置为 MiniMax-M3");
  }
  const client = createMiniMaxClient();
  const locationContext = context?.trim()
    ? `用户提供的位置或盘点说明：${context.trim()}`
    : "用户没有提供位置说明；不要凭空猜测具体房间或柜体。";
  const prompt = [
    "请盘点图片中清晰可见、适合记录为家庭物品的对象，并只返回一个 JSON 对象，不要使用 Markdown。第一张图是商品正面或物品全貌；如有第二张图，它是同一商品的日期喷码或食品标签特写，必须结合两张图识别为同一物品。",
    "顶层字段必须是 summary 和 candidates。candidates 是数组，每个清晰物品或同类物品组一个候选。",
    "候选字段：resourceName, quantity, unit, targetSpaceName, expiresAt, brand, sizeLabel, producedAt, shelfLifeValue, shelfLifeUnit, storageCondition, openedShelfLifeDays, batchLabel, rawDateText, dateSource, ambiguities, confidence, riskLevel, explanation。所有字段都必须出现。",
    "quantity 仅在可以可靠计数时填写整数，否则为 null；unit、targetSpaceName、expiresAt 不确定时为 null。",
    "resourceName 使用便于家庭检索的简洁品名；品牌和规格已分别写入 brand、sizeLabel 时，不要在 resourceName 中重复它们。brand 是品牌；sizeLabel 是包装上原样可见的规格描述；storageCondition 是包装标注的储存条件；batchLabel 是批号或批次标识；看不清时必须返回 null，禁止根据常识、品牌或相似商品猜测。",
    "逐字抄录包装上与生产日期、保质期、有效期、食用期限、开封后期限相关的完整可见原文到 rawDateText；换行可用空格分隔。食品包装和食品标签上的这些文字必须抄录，不受下方隐私文字禁抄规则限制。",
    "producedAt 仅在文字明确标示生产日期且日期清楚时填写 ISO 8601；shelfLifeValue 与 shelfLifeUnit 仅在包装明确标示保质期时填写，单位只能是 day、month、year；openedShelfLifeDays 仅在明确标示开封后天数时填写。",
    "expiresAt 只允许填写包装明确印刷的到期日、有效期至、EXP、Use By 或 Best Before 日期，并规范为 ISO 8601。严禁根据生产日期和保质期自行推算 expiresAt；需要计算时 expiresAt 必须为 null。",
    "dateSource：有明确印刷到期日时为 explicit_expiry；只有明确生产日期加保质期、需要程序计算到期日时为 produced_plus_shelf_life；看见日期文字但含义或日期格式无法确定时为 ambiguous；没有可见日期信息时为 none。",
    "confidence 必须是 0 到 1 之间的 JSON 数字（例如 0.92），不可返回百分比、等级或字符串。",
    "日期含义、日月顺序、年份、字符或图片归属存在任何不确定时，不要猜测对应字段，把日期问题逐项写入 ambiguities；ambiguities 只记录日期读取或日期含义的真实歧义，不要把缺少位置、无法计数、未印刷到期日、未标开封期限等已用 null 表达的缺失字段列为疑点。dateSource 为 produced_plus_shelf_life 且生产日期与保质期都清楚时，ambiguities 应为 null。ambiguities 必须是 JSON 字符串数组或 null，不能返回单个字符串。",
    "不要识别人物身份，不要抄录证件、非食品标签或屏幕上的隐私文字；钥匙、药品、证件或贵重物品 riskLevel 使用 high。",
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
          ...images.map((image) => ({
            type: "image_url",
            image_url: {
              url: `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`,
              detail: "high",
            },
          } as const)),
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
