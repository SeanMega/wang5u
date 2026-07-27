import { sql } from "drizzle-orm";
import { PHASE_ZERO_HOUSEHOLD_ID } from "@/lib/household";

// Every mutation that can change a space tree or attach a resource to that
// tree takes the same transaction-scoped lock. This closes cross-route races
// without holding a process-local mutex that would fail across containers.
export function householdStructureLockQuery() {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${`wangwuyou:spaces:${PHASE_ZERO_HOUSEHOLD_ID}`}, 0))`;
}
