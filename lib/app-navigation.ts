export const APP_NAVIGATION = [
  { route: "home", label: "首页" },
  { route: "fridge", label: "冰箱" },
  { route: "inventory", label: "物品" },
  { route: "tasks", label: "待办" },
  { route: "settings", label: "设置" },
] as const;

export type AppNavigationRoute = (typeof APP_NAVIGATION)[number]["route"];
