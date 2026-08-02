import { db, sqlClient } from "../lib/db";
import { households, resourceEvents, resources, spaces } from "../db/schema";
import { PHASE_ZERO_HOUSEHOLD_ID } from "../lib/household";

const seedRooms = [
  { id: "10000000-0000-4000-8000-000000000001", parentId: null, name: "楼下卧室", kind: "room", pathLabel: "家 / 楼下卧室", floorKey: "1f", mapX: 2550, mapY: 3450 },
  { id: "11000000-0000-4000-8000-000000000001", parentId: null, name: "客厅", kind: "room", pathLabel: "家 / 客厅" },
  { id: "11000000-0000-4000-8000-000000000002", parentId: null, name: "厨房", kind: "room", pathLabel: "家 / 厨房" },
  { id: "11000000-0000-4000-8000-000000000003", parentId: null, name: "二楼卧室", kind: "room", pathLabel: "家 / 二楼卧室" },
  { id: "11000000-0000-4000-8000-000000000004", parentId: null, name: "待整理", kind: "room", pathLabel: "家 / 待整理" },
];

const seedFurniture = [
  { id: "10000000-0000-4000-8000-000000000002", parentId: seedRooms[1].id, name: "客厅边柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅边柜", floorKey: "1f", mapX: 2300, mapY: 8200 },
  { id: "10000000-0000-4000-8000-000000000003", parentId: seedRooms[1].id, name: "客厅立柜", kind: "cabinet", pathLabel: "家 / 客厅 / 客厅立柜", floorKey: "1f", mapX: 7100, mapY: 6300 },
  { id: "10000000-0000-4000-8000-000000000004", parentId: seedRooms[2].id, name: "冰箱", kind: "refrigerator", pathLabel: "家 / 厨房 / 冰箱", floorKey: "1f", mapX: 6700, mapY: 4500 },
  { id: "13000000-0000-4000-8000-000000000001", parentId: seedRooms[4].id, name: "待整理家具", kind: "cabinet", pathLabel: "家 / 待整理 / 待整理家具" },
];

const seedCells = [
  { id: "12000000-0000-4000-8000-000000000001", parentId: seedFurniture[0].id, name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅边柜 / 待整理格" },
  { id: "12000000-0000-4000-8000-000000000002", parentId: seedFurniture[1].id, name: "待整理格", kind: "shelf", pathLabel: "家 / 客厅 / 客厅立柜 / 待整理格" },
  { id: "12000000-0000-4000-8000-000000000003", parentId: seedFurniture[2].id, name: "冷藏 1 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 1 层" },
  { id: "14000000-0000-4000-8000-000000000002", parentId: seedFurniture[2].id, name: "冷藏 2 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 2 层" },
  { id: "14000000-0000-4000-8000-000000000003", parentId: seedFurniture[2].id, name: "冷藏 3 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 3 层" },
  { id: "14000000-0000-4000-8000-000000000004", parentId: seedFurniture[2].id, name: "冷藏 4 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 4 层" },
  { id: "14000000-0000-4000-8000-000000000005", parentId: seedFurniture[2].id, name: "冷藏 5 层", kind: "shelf", pathLabel: "家 / 厨房 / 冰箱 / 冷藏 5 层" },
  { id: "14000000-0000-4000-8000-000000000006", parentId: seedFurniture[2].id, name: "冷冻 1 层", kind: "freezer", pathLabel: "家 / 厨房 / 冰箱 / 冷冻 1 层" },
  { id: "14000000-0000-4000-8000-000000000007", parentId: seedFurniture[2].id, name: "冷冻 2 层", kind: "freezer", pathLabel: "家 / 厨房 / 冰箱 / 冷冻 2 层" },
  { id: "13000000-0000-4000-8000-000000000002", parentId: seedFurniture[3].id, name: "待整理格", kind: "shelf", pathLabel: "家 / 待整理 / 待整理家具 / 待整理格" },
];

const seedResources = [
  { id: "20000000-0000-4000-8000-000000000001", name: "电视遥控器", category: "家电配件", spaceId: seedCells[0].id },
  { id: "20000000-0000-4000-8000-000000000002", name: "备用电池", category: "耗材", spaceId: seedCells[1].id },
  { id: "20000000-0000-4000-8000-000000000003", name: "开瓶器", category: "厨房工具", spaceId: seedCells[0].id },
  { id: "20000000-0000-4000-8000-000000000004", name: "牛奶", category: "食品", spaceId: seedCells[2].id },
];

async function main() {
  try {
    await db.insert(households).values({ id: PHASE_ZERO_HOUSEHOLD_ID, name: "忘无忧之家" }).onConflictDoNothing();
    await db.insert(spaces).values(seedRooms.map((space) => ({ ...space, householdId: PHASE_ZERO_HOUSEHOLD_ID }))).onConflictDoNothing();
    await db.insert(spaces).values(seedFurniture.map((space) => ({ ...space, householdId: PHASE_ZERO_HOUSEHOLD_ID }))).onConflictDoNothing();
    await db.insert(spaces).values(seedCells.map((space) => ({ ...space, householdId: PHASE_ZERO_HOUSEHOLD_ID }))).onConflictDoNothing();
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
