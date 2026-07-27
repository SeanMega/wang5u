import { NextResponse } from "next/server";
import { z } from "zod";
import {
  claimExternalIngestion,
  enqueueClaimedExternalTextObservation,
  failExternalIngestion,
  listExternalIngestionStatuses,
} from "@/lib/external-ingestion";
import {
  DEFAULT_HOME_ASSISTANT_HISTORY_DAYS,
  fetchHomeAssistantConversationHistory,
  HomeAssistantHistoryError,
  MAX_HOME_ASSISTANT_HISTORY_DAYS,
} from "@/lib/ha-history";

export const runtime = "nodejs";

const hashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const importSchema = z.object({
  days: z.number().int().min(1).max(MAX_HOME_ASSISTANT_HISTORY_DAYS)
    .default(DEFAULT_HOME_ASSISTANT_HISTORY_DAYS),
  selectedIds: z.array(hashSchema).min(1).max(100),
}).strict();

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function historyError(error: unknown) {
  if (error instanceof HomeAssistantHistoryError) {
    return json({ error: error.message }, error.status);
  }
  return json({ error: "Home Assistant 历史对话处理失败" }, 500);
}

function parseDays(value: string | null) {
  if (value === null || value === "") return DEFAULT_HOME_ASSISTANT_HISTORY_DAYS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_HOME_ASSISTANT_HISTORY_DAYS) {
    throw new HomeAssistantHistoryError(`历史范围必须是 1-${MAX_HOME_ASSISTANT_HISTORY_DAYS} 天`, 400);
  }
  return parsed;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const days = parseDays(url.searchParams.get("days"));
    const scope = url.searchParams.get("scope") ?? "suspected";
    if (scope !== "suspected" && scope !== "all") {
      return json({ error: "scope 只能是 suspected 或 all" }, 400);
    }

    const history = await fetchHomeAssistantConversationHistory(days);
    const statusById = await listExternalIngestionStatuses(
      "home_assistant",
      history.conversations.map((conversation) => conversation.id),
    );
    const suspectedCount = history.conversations.filter((conversation) => conversation.suspicion.suspected).length;
    const visible = scope === "suspected"
      ? history.conversations.filter((conversation) => conversation.suspicion.suspected)
      : history.conversations;

    return json({
      days,
      scope,
      fetchedAt: history.window.end.toISOString(),
      rangeStart: history.window.start.toISOString(),
      entities: history.entities,
      counts: {
        all: history.conversations.length,
        suspected: suspectedCount,
        visible: visible.length,
      },
      // Reading history is deliberately local-only. Nothing is persisted or
      // sent to MiniMax until the user selects IDs and calls POST.
      conversations: visible.map((conversation) => {
        const ingestion = statusById.get(conversation.id);
        return {
          ...conversation,
          ingestionStatus: ingestion?.status ?? "new",
          observationId: ingestion?.observationId ?? null,
        };
      }),
    });
  } catch (error) {
    return historyError(error);
  }
}

export async function POST(request: Request) {
  const parsed = importSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "请选择 1-100 条有效历史对话" }, 400);
  const selectedIds = [...new Set(parsed.data.selectedIds)];

  try {
    // Never trust text posted by the browser. Re-fetch the allowlisted HA
    // entities and match only server-computed hashes from the requested range.
    const history = await fetchHomeAssistantConversationHistory(parsed.data.days);
    const byId = new Map(history.conversations.map((conversation) => [conversation.id, conversation]));
    const missing = selectedIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      return json({
        error: "部分对话已不在本次历史结果中，请重新扫描后再导入",
        missingIds: missing,
      }, 409);
    }

    const results: Array<Record<string, unknown>> = [];
    let imported = 0;
    let duplicates = 0;
    let failed = 0;

    for (const id of selectedIds) {
      const conversation = byId.get(id)!;
      const claim = await claimExternalIngestion(
        "home_assistant",
        conversation.id,
        conversation.sourceLabel,
        new Date(conversation.observedAt),
      );
      if (!claim.claimed) {
        duplicates += 1;
        results.push({
          id,
          status: claim.ingestion.status,
          observationId: claim.ingestion.observationId,
        });
        continue;
      }

      try {
        // Selection is the privacy boundary: only checked messages are now
        // persisted and queued for the configured AI confirmation workflow.
        const queued = await enqueueClaimedExternalTextObservation(
          claim.ingestion.id,
          conversation.text,
          "home_assistant_history",
        );
        imported += 1;
        results.push({
          id,
          status: "queued",
          observationId: queued.observation.id,
          jobId: queued.job.id,
        });
      } catch {
        failed += 1;
        await failExternalIngestion(claim.ingestion.id, new Error("Home Assistant 历史对话导入失败"));
        results.push({ id, status: "failed" });
      }
    }

    return json({
      message: imported > 0 ? "已将所选对话加入待解析队列" : "没有新增对话",
      imported,
      duplicates,
      failed,
      results,
    }, imported > 0 ? 201 : 200);
  } catch (error) {
    return historyError(error);
  }
}
