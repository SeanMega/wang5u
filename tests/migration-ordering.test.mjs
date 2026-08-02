import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const PHASE_ZERO_HOUSEHOLD_ID = "00000000-0000-4000-8000-000000000001";
const PREREQUISITE_MIGRATION = "0009a_phase_zero_household.sql";
const HIERARCHY_MIGRATION = "0010_three_level_space_hierarchy.sql";
const HIERARCHY_MIGRATION_SHA256 = "c1fef5edaaa9b0d7dba2f965a912ca476bde6b3cccbd1d99e2af21c16a1211b4";

test("Phase 0 household prerequisite stays ordered, idempotent, and compatible with the migration runner", async () => {
  const migrationFiles = (await readdir("migrations"))
    .filter((filename) => filename.endsWith(".sql"))
    .sort();
  const prerequisiteIndex = migrationFiles.indexOf(PREREQUISITE_MIGRATION);

  assert.notEqual(prerequisiteIndex, -1, "the Phase 0 prerequisite migration must exist");
  assert.equal(migrationFiles[prerequisiteIndex - 1], "0009_notification_reads.sql");
  assert.equal(migrationFiles[prerequisiteIndex + 1], HIERARCHY_MIGRATION);

  const prerequisiteSql = await readFile(`migrations/${PREREQUISITE_MIGRATION}`, "utf8");
  assert.match(prerequisiteSql, /INSERT\s+INTO\s+households\s*\(\s*id\s*,\s*name\s*\)/i);
  assert.match(prerequisiteSql, new RegExp(`'${PHASE_ZERO_HOUSEHOLD_ID}'\\s*::\\s*uuid`, "i"));
  assert.match(prerequisiteSql, /'忘无忧之家'/);
  assert.match(prerequisiteSql, /ON\s+CONFLICT\s*\(\s*id\s*\)\s*DO\s+NOTHING/i);
  assert.doesNotMatch(prerequisiteSql, /\bDO\s+UPDATE\b|\bUPDATE\s+households\b/i);
  assert.doesNotMatch(prerequisiteSql, /\btimezone\b/i);

  const hierarchyMigration = await readFile(`migrations/${HIERARCHY_MIGRATION}`);
  const hierarchyChecksum = createHash("sha256").update(hierarchyMigration).digest("hex");
  assert.equal(hierarchyChecksum, HIERARCHY_MIGRATION_SHA256);

  const migrateScript = await readFile("scripts/migrate.ts", "utf8");
  assert.match(
    migrateScript,
    /readdir\(directory\)[\s\S]*?filter\(\s*\(?file\)?\s*=>\s*file\.endsWith\(\s*["']\.sql["']\s*\)\s*\)[\s\S]*?\.sort\(\s*\)/,
  );
  assert.match(migrateScript, /for\s*\(\s*const\s+filename\s+of\s+files\s*\)/);
  assert.match(migrateScript, /WHERE\s+filename\s*=\s*\$\{\s*filename\s*\}/);
  assert.match(migrateScript, /if\s*\(\s*existing\s*\)[\s\S]*?continue\s*;/);
  assert.match(
    migrateScript,
    /transaction\.unsafe\(\s*migration\s*\)[\s\S]*?INSERT\s+INTO\s+schema_migrations\s*\(\s*filename\s*,\s*checksum\s*\)/,
  );
});
