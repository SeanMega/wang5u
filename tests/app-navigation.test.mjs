import assert from "node:assert/strict";
import test from "node:test";
import { APP_NAVIGATION } from "../lib/app-navigation.ts";

test("左侧栏是唯一且无重复的一级导航", () => {
  const routes = APP_NAVIGATION.map((entry) => entry.route);
  const labels = APP_NAVIGATION.map((entry) => entry.label);

  assert.deepEqual(routes, ["home", "fridge", "inventory", "tasks", "settings"]);
  assert.equal(new Set(routes).size, routes.length);
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(routes.includes("spaces"), false);
  assert.equal(routes.includes("record"), false);
});
