import OpenAI from "openai";

async function main() {
  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey) {
    process.stderr.write("请先在 .env 中配置 MINIMAX_API_KEY。\n");
    process.exitCode = 1;
    return;
  }
  const client = new OpenAI({
    apiKey,
    baseURL: process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1",
  });
  const models = await client.models.list();
  const ids = models.data.map((model) => model.id).sort();
  process.stdout.write(`${ids.join("\n")}\n`);
}

void main();
