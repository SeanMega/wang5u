# 忘无忧首页单屏化 · Design QA

## 对照基准

- Source visual truth：`/private/tmp/wangwuyou-one-screen-audit-20260731/01-before.png`
- 宽度归一化 source：`/private/tmp/wangwuyou-one-screen-audit-20260731/01-before-normalized-390.png`
- Production implementation：`/private/tmp/wangwuyou-one-screen-audit-20260731/19-production-final-390.png`
- 用户设计约束：移除首页两组大标题与右上角菜单；功能统一进左侧栏且不重复；首页顶部只显示撞色的“记 / 找”；手机默认态一屏完成。
- CSS viewport：390 × 844，devicePixelRatio 1，默认首页、户型模式、记/找均收起。
- Source pixels：原始 375 × 1302。来源页存在纵向滚动条，截图后端扣除了 15 px；归一化为 390 × 1354，仅做 1.04 倍等比宽度校正。
- Implementation pixels：390 × 844。无需密度缩放，页面 `scrollWidth = 390`、`scrollHeight = 844`。

## Findings

- 未发现仍可执行的 P0、P1 或 P2 视觉与交互问题。
- 默认首页在 390 × 844、375 × 667、320 × 568 三档均不产生纵向滚动；两层户型同时可见。
- “记 / 找”展开态保留在同一页面。375 × 667 下查找会出现短距离滚动，但选择结果后浮层自动关闭并将高亮入口带入视野；这属于窄屏交互态的可接受约束，不影响默认单屏目标。

## Full-view comparison evidence

- 同一比较输入中检查了归一化 source 与 production implementation。
- 原版 390 × 844 视口需要 1302 px 长页；终版完整页面正好为 844 px。
- 有意删除：品牌副标题、大标题、快速记录标题、数字孪生标题、右上角铃铛/菜单、底部导航。
- 保留并强化：首页品牌入口、户型/空间切换、两层全灯户型底图、全部 9 个家具入口、布置入口。
- 最终层级明确：第一行“忘 / 记 / 找”，第二行户型/空间，其后直接进入两层住宅图。

## Focused region comparison evidence

- 查找状态：`/private/tmp/wangwuyou-one-screen-audit-20260731/21-production-final-search-390.png`
  - “找”使用深琥珀撞色；搜索结果为浮层，不推移户型。
  - “开瓶器”正确命中客厅边柜，家具入口以琥珀色慢闪高亮。
  - 点击“定位”后浮层关闭，焦点落在对应家具入口，查询和高亮保留。
- 左侧栏：`/private/tmp/wangwuyou-one-screen-audit-20260731/24-production-final-sidebar-viewport.png`
  - 唯一一级导航为：首页、冰箱、物品、待办、设置。
  - 抽屉从左侧进入，触控项大于 48 px；Esc 可关闭并将焦点返回“忘”。
- 最窄手机：`/private/tmp/wangwuyou-one-screen-audit-20260731/18-production-final-320.png`
  - CSS viewport 320 × 568；浏览器截图内容区 305 × 568；`scrollHeight = 568`。
  - 320 px 下隐藏房间副标签，保留家具名和 48 px 入口，减少重叠。
- 桌面：`/private/tmp/wangwuyou-one-screen-audit-20260731/15-production-desktop-1024.png`
  - 1024 × 900 下左栏固定为 84 px，正文从 `x = 84` 开始，无 SSR 首屏塌缩。

## Required fidelity surfaces

- Fonts and typography：继续使用系统中文字体栈；可见首页操作只有“记 / 找”单字，粗细与尺寸区分明确；完整语义通过隐藏 h1 和 aria-label 提供。
- Spacing and layout rhythm：12–15 px 手机边距、8 px 主区间距、44–48 px 触控高度；圆角、描边、阴影继续沿用现有设计 token。390、375、320 默认态均无纵向溢出。
- Colors and visual tokens：“记”沿用品牌绿，“找”使用 `#8a4e27` 深琥珀，白字对比充足；选中态同时依靠颜色、图标和 `aria-pressed`，不只靠颜色表达。
- Image quality and asset fidelity：继续直接使用受保护的 Home Assistant 全灯户型素材；两层均保持 16:9、清晰且无拉伸、裁切错位或替代图形。
- Copy and content：删除用户指出的冗余标题；一级导航没有重复文案；可见操作文字严格为“记 / 找”。
- Accessibility and interaction：首页有隐藏 h1；户型/空间采用普通按钮组和 `aria-pressed`；抽屉具备焦点约束、Esc 关闭和焦点返回；动画遵守 `prefers-reduced-motion`。

## Comparison history

1. 初始对照
   - [P1] 首页在 390 × 844 下高达 1302 px，主任务无法在一屏完成。
   - [P1] 桌面栏、手机底栏、右侧入口重复；记录、冰箱、待办出现多处入口。
   - [P2] 查找结果参与文档流，继续推高页面。
   - 修复：移除冗余标题、右上角菜单和底栏；建立唯一左侧栏；将记录与查找放到顶部双按钮；搜索结果改为浮层。
   - 证据：`/private/tmp/wangwuyou-one-screen-audit-20260731/11-final-default-dev-390.png`。
2. 响应式与交互复核
   - [P1] 桌面 SSR 时左栏尚未挂载，正文可能暂时落入 84 px 网格列。
   - [P2] 窄屏点击查找结果时，浮层不关闭且目标可能在视口外。
   - [P2] 首页缺少 h1，单字按钮和 tab 语义信息不足。
   - [P2] 320 × 568 默认态曾多出 4 px 纵向滚动。
   - 修复：桌面正文固定到第 2 网格列；定位后关闭浮层并按减少动态效果偏好滚动；补齐隐藏标题、完整名称和按钮组语义；收紧无底栏后的底部留白。
   - 修复后证据：`19-production-final-390.png`、`18-production-final-320.png`、`21-production-final-search-390.png`、`24-production-final-sidebar-viewport.png`。
3. 最终复核
   - 同尺寸 source / implementation 已再次放入同一比较输入。
   - 未发现新的 P0、P1 或 P2 差异，未再进行视觉修改。

## Primary interactions tested

- “记”展开：储物格选择、物品输入、提交按钮和 AI/拍照识别入口均存在；AI 入口进入兼容的 `#record` 页面。
- “找”展开：输入、真实 API 结果、家具映射、慢闪高亮、定位、浮层关闭均正常。
- 左侧栏：5 个唯一入口、从左侧打开、Esc 关闭、焦点返回均正常；待办角标与当前 0 项一致。
- 路由：`#home`、`#spaces`、`#record`、`#tasks`、`#settings` 继续兼容；异常 hash 回退首页。
- 响应式：320 × 568、375 × 667、390 × 844、1024 × 900。
- 浏览器页面未出现可见运行时错误；生产健康接口和 Docker 容器状态另行通过工程验收。

## Implementation checklist

- [x] 删除两组占高标题。
- [x] 删除右上角菜单和手机底栏。
- [x] 合并为单一左侧导航并删除重复“识别”入口。
- [x] 顶部仅保留撞色“记 / 找”。
- [x] 双层数字孪生默认同时显示。
- [x] 保留物品搜索高亮与窄屏定位反馈。
- [x] 完成移动端、桌面端、键盘和旧路由回归。

## Open questions

- 无阻塞问题。

## Follow-up polish

- P3：若未来需要兼容更矮的横屏设备，可把“记 / 找”展开面板进一步改为底部 sheet；当前家庭主要 iPhone 的纵向使用不受影响。

final result: passed
