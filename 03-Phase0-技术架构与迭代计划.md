# 忘无忧 Phase 0：技术架构与迭代计划

> 版本：v0.1  
> 日期：2026-07-21  
> 状态：技术方案草案，技术栈待最终确认

## 1. 架构目标

- 在 Mac mini 上通过 Docker Compose 一键启动；
- iPhone 无需安装原生应用即可完成核心操作；
- Home Assistant 可以提交事件、触发查询和发送通知；
- 核心数据在局域网内可用，NAS 不在线时仍可工作；
- AI 模型和存储方式可替换；
- 自动推断与人工事实严格分层；
- 能够备份、恢复和迁移。

## 2. 推荐总体架构

```mermaid
flowchart TD
    I["iPhone PWA"] --> A["应用 API"]
    HA["Home Assistant"] -->|"Webhook / REST / WebSocket"| A
    NR["Node-RED"] -->|"自动化事件"| A
    XA["小爱 / 米家设备"] --> HA

    A --> D["领域服务"]
    A --> O["观察与 AI 处理"]
    D --> PG[("PostgreSQL")]
    O --> Q["后台任务"]
    Q --> AI["可替换 AI 适配层"]
    Q --> FS["媒体存储适配层"]
    O --> D

    PG --> B["备份任务"]
    FS --> B
    B --> NAS["NAS 加密备份 / 媒体归档"]
    D -->|"通知动作"| HA
    HA --> IP["iPhone Companion App"]
```

## 3. 架构风格

Phase 0 采用模块化单体，而非微服务。应用可以分为 Web、API 和 Worker 三个进程，但共享同一代码仓库、领域模型和数据库。

模块边界：

- `identity`：本地家庭和成员；
- `spaces`：空间树；
- `resources`：资源、实例和批次；
- `events`：领域事件与状态变更；
- `observations`：原始输入和 AI 推断；
- `confirmations`：冲突、确认和拒绝；
- `search`：结构化与自然语言查询；
- `reminders`：到期和任务；
- `integrations`：Home Assistant、Node-RED、模型与存储适配器；
- `audit`：操作历史、幂等与恢复。

## 4. 推荐技术栈

这是默认方案，可以在实施前替换：

| 层 | 推荐 | 说明 |
|---|---|---|
| Web/PWA | TypeScript + React/Next.js | iPhone 移动端优先，支持添加到主屏幕 |
| API | TypeScript 模块化服务 | 与 Web 共享类型，保持单仓库开发效率 |
| 数据库 | PostgreSQL | 支持事务、JSON、全文检索及后续向量扩展 |
| 数据访问 | Drizzle ORM 或同类轻量方案 | 显式 schema 和迁移 |
| 后台任务 | PostgreSQL 持久化任务队列 | Phase 0 避免额外引入 Redis |
| 媒体存储 | 本地目录 + 可替换存储适配器 | 后台同步或归档到 NAS |
| AI | 统一模型适配接口 | 支持云端模型与本地模型切换 |
| 鉴权 | 局域网本地账户/会话 | 后续再接入完整身份体系 |
| 测试 | 单元测试 + API 集成测试 + Playwright | 覆盖核心闭环和移动端浏览器 |
| 部署 | Docker Compose | `web/api-worker/db`，可按负载合并进程 |

Phase 0 优先接入 MiniMax 中国站 Token Plan API，默认模型为 `MiniMax-M3`，OpenAI 兼容地址为 `https://api.minimaxi.com/v1`。M3 原生支持文本、图片和视频输入，因此文字抽取与图片盘点可以复用同一供应商；应用仍保留模型适配层，避免领域逻辑绑定单一模型。

## 5. 数据模型原则

### 5.1 当前状态与事件并存

系统不采用纯事件溯源，但每次关键变化必须生成不可变事件。资源表保存便于查询的当前状态，事件表保存依据与历史。

```text
观察 Observation
    ↓ 解析、匹配、确认
事件 ResourceEvent
    ↓ 事务内投影
资源当前状态 ResourceState
```

### 5.2 核心表建议

- `households`
- `members`
- `spaces`
- `resources`
- `resource_instances`
- `resource_batches`
- `resource_relations`
- `observations`
- `observation_candidates`
- `resource_events`
- `confirmation_tasks`
- `reminders`
- `attachments`
- `integration_connections`
- `idempotency_keys`
- `audit_logs`

### 5.3 空间树

Phase 0 可用 `parent_id` 邻接表保存空间树，并为常用路径维护派生字段或递归查询。暂不引入图数据库。

### 5.4 身份匹配

物品身份必须与名称分离。一个名称可能对应多个资源实例；AI 只能提出匹配候选，不能仅凭名称合并记录。

## 6. 观察到事实的写入协议

每个外部输入先写入 `observation`，再进行处理：

```json
{
  "source": "text | image | home_assistant | manual",
  "occurred_at": "ISO-8601",
  "actor_id": "member-or-integration-id",
  "raw_content_ref": "optional-media-or-redacted-text-ref",
  "idempotency_key": "source-unique-key",
  "privacy_class": "normal | sensitive",
  "processing_status": "pending"
}
```

处理器生成候选动作，而不是直接更新资源：

```json
{
  "action": "create | move | adjust_quantity | confirm_presence",
  "resource_candidates": [],
  "space_candidates": [],
  "proposed_changes": {},
  "confidence": 0.0,
  "risk_level": "low | medium | high",
  "conflicts": [],
  "requires_confirmation": true
}
```

只有规则允许自动执行或用户完成确认后，系统才在同一事务中写入事件并更新当前状态。

## 7. Home Assistant 集成

### 7.1 忘无忧接收 HA 事件

- 提供带签名或独立令牌的 webhook；
- 每个事件包含幂等键；
- webhook 立即确认接收，耗时解析进入后台任务；
- Node-RED 可负责将不同设备事件转换成统一 payload；
- 原始事件按最小必要原则保存。

### 7.2 忘无忧调用 HA

- 通过最小权限的长期访问令牌或代理 webhook；
- 发送 iPhone 通知；
- 创建“待确认”“临期”“盘点”通知动作；
- 可将聚合状态暴露为 HA 传感器，例如待确认数量、临期数量；
- 不把 HA 实体状态当作应用数据库的唯一事实来源。

### 7.3 小爱同学验证路径

按成本从低到高验证：

1. 检查现有 `xiaomi_home` / `xiaomi_miot` 实体与事件是否包含可用指令信息；
2. 通过 HA/Node-RED 创建明确的主动触发指令；
3. 若无法获取转写文本，评估自建语音入口或 iPhone/Siri 快捷指令；
4. 不通过抓取连续家庭对话实现功能。

现有 `xiaomi_miot` 日志存在面向未来 Home Assistant 版本的兼容性警告，因此该集成只能作为适配层输入，不能成为核心领域模型依赖。

## 8. iPhone 体验与 PWA 限制

- 主要操作针对竖屏和单手使用设计；
- 相机拍摄、图片选择和分享入口优先；
- PWA 通知能力不足或配置复杂时，使用 HA Companion App 发送通知；
- 离线阶段至少允许打开最近数据和暂存记录，完整双向同步延后；
- Siri 快捷指令作为 P1 快速录入入口，通过 webhook 提交文本；
- 原生 iOS App 仅在 PWA 无法满足核心体验时启动。

## 9. 安全与隐私

- Phase 0 默认仅监听局域网接口；
- 不直接将数据库或管理端口暴露到公网；
- API 凭据通过 Docker secret 或受控环境变量注入；
- 日志对令牌、原始对话和敏感物品名称进行脱敏；
- 图片上传云端前明确标记并按配置执行；
- 敏感观察不用于自动更新；
- 数据导出、备份与 NAS 归档需要访问控制；
- 外网访问若有需求，单独选择受控 VPN 或身份代理方案。

## 10. Docker Compose 逻辑服务

```text
wangwuyou-app       Web + API
wangwuyou-worker    AI、提醒、媒体和集成任务
wangwuyou-db        PostgreSQL
wangwuyou-backup    定时备份与恢复校验
```

Phase 0 可让 `app` 与 `worker` 使用同一镜像、不同启动命令。Home Assistant 保持在现有 Compose 项目中，通过局域网 API 通信，避免部署生命周期相互影响。

## 11. 迭代计划

### Iteration 0：工程基础

- 建立单仓库、环境配置和 Docker Compose；
- 建立数据库迁移、种子数据和备份脚本；
- 建立 PWA 壳、移动端布局和基础会话；
- 建立事件、审计和幂等基础设施；
- 用模拟数据跑通部署和恢复。

完成标准：Mac mini 上可以启动、升级、备份和恢复空系统。

### Iteration 1：找得到

- 空间树；
- 资源 CRUD、移动和归档；
- 搜索和资源详情；
- 事件历史；
- “找到了/位置不对”反馈。

完成标准：录入首批 30 个物品，并在 iPhone 上完成真实查找。

### Iteration 2：低负担更新

- 文字观察入口；
- 自然语言解析适配层；
- 候选匹配、冲突与确认；
- 自动修改撤销；
- Siri 快捷指令或 HA webhook 原型。

完成标准：用自然语言完成新增、移动、消耗三种真实事件。

### Iteration 3：图片盘点

- iPhone 拍照上传；
- 图片观察与候选识别；
- 与空间已有资源对比；
- 批量确认；
- 媒体归档到 NAS。

完成标准：在一个真实抽屉完成首次图片盘点，错误不会自动污染事实。

### Iteration 4：提醒与 HA 闭环

- 保质期与批次；
- 提醒任务；
- HA Companion App 通知动作；
- Node-RED 事件原型；
- HA 仪表盘快捷入口。

完成标准：一条真实临期提醒能在 iPhone 上处理并回写事件。

### Dogfood：4～8 周家庭实测

- 使用日志和失败事件；
- 每周检查错误、放弃记录和过时状态；
- 调整默认操作与确认阈值；
- 完成一次 NAS 恢复演练；
- 决定是否进入第二家庭测试。

## 12. 测试策略

### 自动化测试

- 空间树移动和循环保护；
- 数量、批次与归档规则；
- 事件写入和状态投影的事务一致性；
- 幂等 webhook；
- 冲突判断和风险分级；
- 撤销的补偿事件；
- 到期时间及时区边界；
- 备份恢复基本验证。

### 真实家庭测试

- iPhone Safari 与主屏幕 PWA；
- Mac mini 或容器重启恢复；
- NAS 离线与恢复；
- HA 重复或延迟事件；
- 网络中断时的用户反馈；
- 图片误识别和同名物品；
- 敏感资源不会自动更新。

## 13. 实施前待确认

只有以下选择会明显改变技术方案：

以下关键选择已经确认：允许调用云端模型；应用不负责公网访问；采用 TypeScript + PostgreSQL；首轮空间为楼下卧室、客厅边柜、客厅立柜和冰箱；OrbStack 常驻运行。

剩余待确认项：

1. 图片盘点时默认采用 `low`、`default` 还是 `high` 视觉细节；
2. 小爱同学首先承担主动记录还是查询播报。
