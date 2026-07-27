import { enqueueTextObservation } from "@/lib/ai-jobs";

export type ObservationServiceResult = {
  status: number;
  body: Record<string, unknown>;
};

/**
 * Persist and acknowledge quickly. The dedicated worker owns model calls and
 * retries, so browser, HA and Bot requests never wait on a slow model response.
 */
export async function createTextObservation(
  text: string,
  source = "text",
  observedAt = new Date(),
): Promise<ObservationServiceResult> {
  const { observation, job } = await enqueueTextObservation(text, source, observedAt);
  return {
    status: 202,
    body: {
      id: observation.id,
      jobId: job.id,
      status: "pending",
      message: "记录已安全保存，AI 将在后台解析；确认前不会修改家庭物品",
    },
  };
}
