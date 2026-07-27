import { db, sqlClient } from "../lib/db";
import { households, resourceEvents, resources, spaces } from "../db/schema";
import { PHASE_ZERO_HOUSEHOLD_ID } from "../lib/household";

const seedSpaces = [
  { id: "10000000-0000-4000-8000-000000000001", name: "楼下卧室", kind: "room", pathLabel: "家 / 楼下卧室", floorKey: "1f", mapX: 2550, mapY: 3450 },
  { id: "10000000-0000-4000-8000-000000000002", name: "客厅边柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅边柜", floorKey: "1f", mapX: 2300, mapY: 8200 },
  { id: "10000000-0000-4000-8000-000000000003", name: "客厅立柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅立柜", floorKey: "1f", mapX: 7100, mapY: 6300 },
  { id: "10000000-0000-4000-8000-000000000004", name: "冰箱", kind: "refrigerator", pathLabel: "家 / 厨房 / 冰箱", floorKey: "1f", mapX: 6700, mapY: 4500 },
];

const seedResources = [
  { id: "20000000-0000-4000-8000-000000000001", name: "电视遥控器", category: "家电配件", spaceId: seedSpaces[1].id },
  { id: "20000000-0000-4000-8000-000000000002", name: "备用电池", category: "耗材", spaceId: seedSpaces[2].id },
  { id: "20000000-0000-4000-8000-000000000003", name: "开瓶器", category: "厨房工具", spaceId: seedSpaces[1].id },
  { id: "20000000-0000-4000-8000-000000000004", name: "牛奶", category: "食品", spaceId: seedSpaces[3].id },
];

async function main() {
  try {
    await db.insert(households).values({ id: PHASE_ZERO_HOUSEHOLD_ID, name: "忘无忧之家" }).onConflictDoNothing();
    await db.insert(spaces).values(seedSpaces.map((space) => ({ ...space, householdId: PHASE_ZERO_HOUSEHOLD_ID }))).onConflictDoNothing();
    await db.insert(resources).values(seedResources.map((resource) => ({
      id: resource.id,
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      currentSpaceId: resource.spaceId,
      name: resource.name,
      category: resource.category,
      lastConfirmedAt: new Date(),
    }))).onConflictDoNothing();
    await db.insert(resourceEvents).values({
      id: "30000000-0000-4000-8000-000000000001",
      householdId: PHASE_ZERO_HOUSEHOLD_ID,
      resourceId: seedResources[0].id,
      eventType: "confirmed",
      summary: "已确认位于客厅边柜",
      source: "seed",
    }).onConflictDoNothing();
    process.stdout.write("Phase 0 household seeded\n");
  } finally {
    await sqlClient.end();
  }
}

void main();
