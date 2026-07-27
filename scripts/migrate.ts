import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const connectionString = process.env.DATABASE_URL ?? (() => {
  throw new Error("DATABASE_URL is not configured");
})();

async function main() {
  const client = postgres(connectionString, { max: 1 });
  try {
    await client`CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now(), checksum text)`;
    await client`ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text`;
    await client`SELECT pg_advisory_lock(hashtextextended('wangwuyou:schema-migrations', 0))`;
    const directory = path.join(process.cwd(), "migrations");
    const files = (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort();

    for (const filename of files) {
      const migration = await readFile(path.join(directory, filename), "utf8");
      const checksum = createHash("sha256").update(migration, "utf8").digest("hex");
      const [existing] = await client`SELECT filename, checksum FROM schema_migrations WHERE filename = ${filename}`;
      if (existing) {
        if (existing.checksum && existing.checksum !== checksum) {
          throw new Error(`Migration checksum mismatch: ${filename}`);
        }
        if (!existing.checksum) {
          await client`UPDATE schema_migrations SET checksum = ${checksum} WHERE filename = ${filename}`;
        }
        continue;
      }
      await client.begin(async (transaction) => {
        await transaction.unsafe(migration);
        await transaction`INSERT INTO schema_migrations (filename, checksum) VALUES (${filename}, ${checksum})`;
      });
      process.stdout.write(`Applied ${filename}\n`);
    }
  } finally {
    await client.end();
  }
}

void main();
