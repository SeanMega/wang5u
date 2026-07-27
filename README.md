# 忘无忧

忘无忧是一个本地优先的家庭资源数字孪生系统。Phase 0 仅服务一个真实家庭，用日常使用验证“找得到、低负担更新、记录可信”三个核心价值。

## 产品文档

1. [产品需求规范 v0.1](./忘无忧-产品需求规范-v0.1.md)
2. [Phase 0 产品决策与范围](./01-Phase0-产品决策与范围.md)
3. [MVP 用户故事与关键流程](./02-MVP-用户故事与关键流程.md)
4. [Phase 0 技术架构与迭代计划](./03-Phase0-技术架构与迭代计划.md)
5. [需求复盘与设计确认 v0.2](./04-需求复盘与设计确认-v0.2.md)

## 当前状态

- 首批使用范围：产品发起者自己的家庭；
- 主入口：iPhone 响应式 Web/PWA；
- 自动化与通知：Home Assistant；
- 主要运行节点：Mac mini + Docker Compose；
- 数据备份与媒体归档：NAS；
- AI 文本入口：MiniMax 订阅 API，模型 ID 可配置；
- 当前阶段：家庭实用版收口中，Docker、数据库、PWA、持久 AI 队列、批次库存与多输入通道已接入。

## Phase 0 核心闭环

```text
放置、移动或消耗物品
→ 用文字、图片或自动化事件告诉系统
→ 系统形成可追溯的家庭资源状态
→ 家庭成员查询并找到物品
→ 发现偏差后低成本纠正
```

## 本地运行

首次运行：

```bash
cp .env.example .env
npm install
npm run docker:up
```

`npm run docker:up` 会先重新构建应用和迁移镜像，并等待数据库与应用健康后再返回，避免源码已更新但仍运行旧镜像。只在源码和依赖确定没有变化时，才使用 `npm run docker:up:no-build` 快速重启。

访问地址：`http://localhost:3100`。

当前 `.env` 已包含本地数据库配置。将 MiniMax 中国站 Token Plan Key 写入 `MINIMAX_API_KEY` 后重新启动应用，文字观察和图片盘点即可进入 AI 解析流程。默认使用 `https://api.minimaxi.com/v1` 和 `MiniMax-M3`。图片输入依赖 M3，请勿为图片盘点改用 M2 系列；消息格式和 10 MB 上限参见 [MiniMax OpenAI SDK 官方文档](https://platform.minimaxi.com/docs/api-reference/text-openai-api)。

配置 Key 后，可在本机查询订阅实际开放的模型名称：

```bash
npm run ai:models
```

选择返回结果中的模型 ID 写入 `MINIMAX_MODEL`。请勿把 API Key 提交到版本库或发送到聊天中。

常用检查：

```bash
curl http://localhost:3100/api/health
docker compose ps
npm run check
```

Docker 镜像构建也会自动执行代码检查、单元测试和 Next.js 生产构建；任一项失败都不会产生新的运行镜像。

## 家庭访问保护与 Web 安全

默认 `APP_ACCESS_TOKEN` 为空，局域网内保持无需登录的单家庭模式。若服务会经 NAS 反向代理访问，建议先生成一个高强度随机口令并写入 `.env`：

```bash
openssl rand -base64 32
```

将输出仅写入 `APP_ACCESS_TOKEN`（不要加 `NEXT_PUBLIC_` 前缀，也不要提交到版本库），然后重新构建并启动：

```bash
npm run docker:up
```

启用后，页面和普通 API 都需要先登录；`/api/health`、PWA 静态资源与使用自身 Webhook Secret 的 `/api/integrations/home-assistant/webhook` 保持最小放行。登录状态保存在 HttpOnly、SameSite=Strict Cookie 中，Cookie 里是从口令派生的会话值而非原始口令；修改 `APP_ACCESS_TOKEN` 会使已有登录自动失效。退出接口为同源 `POST /api/auth/logout`。

生产 Cookie 强制使用 Secure，因此启用访问保护时应通过 NAS 提供的 HTTPS 地址访问。把主要外部地址写入 `APP_ORIGIN`（例如 `https://home.example.com`）；如果还需要从 Mac mini 的局域网地址访问，把完整来源加入逗号分隔的 `APP_ALLOWED_ORIGINS`。生产环境只信任这两个固定配置，不会把客户端可伪造的 `Host` 或 `X-Forwarded-*` 当作同源依据。所有普通写请求都会验证 `Origin`；命令行调用写接口时也需显式提供允许的 `Origin` 请求头。Home Assistant Webhook 不走浏览器同源校验，但必须由其接口校验 `HOME_ASSISTANT_WEBHOOK_SECRET`。

应用统一发送 CSP、禁止嵌入、MIME 嗅探、权限限制、无引用来源和 HSTS 等安全响应头。`APP_ACCESS_TOKEN` 不得放入网址、localStorage、响应内容或日志。

## 图片盘点与媒体

`POST /api/observations/image` 接收 `multipart/form-data`，文件字段名为 `image`，可选位置说明字段为 `context`。仅接受文件内容确实为 JPEG、PNG 或 WebP 的图片，单张不超过 10 MB。文件以哈希加随机 ID 命名保存在 `MEDIA_ROOT`，原始磁盘路径不会返回给客户端。

```bash
curl -X POST http://localhost:3100/api/observations/image \
  -F 'image=@/path/to/inventory.jpg' \
  -F 'context=冰箱上层'
```

响应中的每个识别候选都会生成独立观察和待确认任务；在家庭成员确认前，图片识别不会新增或修改正式物品。媒体只能通过不可猜测的资产 ID 从 `GET /api/media/{id}` 读取，响应禁用公共缓存和 MIME 嗅探。

## Home Assistant 集成

先生成独立随机值写入 `.env` 的 `HOME_ASSISTANT_WEBHOOK_SECRET`，重新启动应用。Webhook 地址为 `POST /api/integrations/home-assistant/webhook`，每次请求必须同时携带 `X-HA-Webhook-Secret` 和唯一的 `X-Idempotency-Key`。服务只保存请求哈希和响应用于幂等重放，不在应用日志打印完整语音文本或查询词。

文字观察会经过 MiniMax 并进入待确认队列：

```bash
curl -X POST http://localhost:3100/api/integrations/home-assistant/webhook \
  -H 'Content-Type: application/json' \
  -H 'X-HA-Webhook-Secret: <仅从本地配置读取的随机值>' \
  -H 'X-Idempotency-Key: ha-text-00000001' \
  -d '{"type":"text","text":"把备用电池放到了客厅立柜"}'
```

查询物品位置和获取定时提醒摘要：

```bash
curl -X POST http://localhost:3100/api/integrations/home-assistant/webhook \
  -H 'Content-Type: application/json' \
  -H 'X-HA-Webhook-Secret: <仅从本地配置读取的随机值>' \
  -H 'X-Idempotency-Key: ha-query-00000001' \
  -d '{"type":"query","mode":"resource","query":"备用电池"}'

curl -X POST http://localhost:3100/api/integrations/home-assistant/webhook \
  -H 'Content-Type: application/json' \
  -H 'X-HA-Webhook-Secret: <仅从本地配置读取的随机值>' \
  -H 'X-Idempotency-Key: ha-summary-00000001' \
  -d '{"type":"query","mode":"summary"}'
```

摘要包含已过期、即将到期、低库存和待确认数量，适合 HA 定时拉取后通知。`configuration.yaml` 可配置通用 REST command；秘密应放在 HA 的 `secrets.yaml`：

```yaml
rest_command:
  wangwuyou_webhook:
    url: "http://host.docker.internal:3100/api/integrations/home-assistant/webhook"
    method: POST
    headers:
      X-HA-Webhook-Secret: !secret wangwuyou_webhook_secret
      X-Idempotency-Key: "{{ idempotency_key }}"
    content_type: "application/json"
    payload: "{{ payload | to_json }}"
```

调用示例：

```yaml
action: rest_command.wangwuyou_webhook
data:
  idempotency_key: "summary-{{ now().strftime('%Y%m%d%H%M') }}"
  payload:
    type: query
    mode: summary
response_variable: wangwuyou_summary
```

本机 Home Assistant 已完成正式接线：`/Users/sean/docker/homeassistant/config/configuration.yaml` 中注册了 `rest_command.wangwuyou_webhook`，`automations.yaml` 中的“忘无忧接收小爱对话”监听三台小爱音箱的 conversation sensor。自动化只处理以“忘无忧”开头的语句，其余日常对话不会发送给本应用；结果通过触发该对话的同一台音箱对应 `play_text` 实体简短回复。

可直接使用这些说法：

- “忘无忧记录备用电池放在客厅立柜”——经 MiniMax 解析后进入待确认，确认前不会修改家庭事实；
- “忘无忧查找备用电池”或“忘无忧备用电池在哪里”——读取正式物品的位置、数量和同名结果；
- “忘无忧提醒”——播报已过期、近期到期、低库存和待确认的数量摘要。

Webhook Secret 的值必须同时存在于应用 `.env` 的 `HOME_ASSISTANT_WEBHOOK_SECRET` 和 HA `secrets.yaml` 的 `wangwuyou_webhook_secret`，两边保持一致，但不要把值写入自动化、README 或版本库。修改应用 `.env` 后需重建或强制重建 app 容器，单纯重启旧容器不会载入新环境变量：

```bash
docker compose up -d --no-deps --force-recreate app
docker exec homeassistant python -m homeassistant --script check_config -c /config
docker restart homeassistant
```

无需让音箱播报即可安全验收链路：在 HA 开发者工具中调用 `rest_command.wangwuyou_webhook`，传入唯一的 `idempotency_key` 和摘要查询 `payload`，检查返回状态为 200 且 `content.kind` 为 `summary`。若某台音箱的 conversation sensor 或 `play_text` 实体为 `unavailable`，该台暂时不能接收或回复，但不会影响其余在线音箱。

`GET /api/settings` 仅返回 MiniMax、后台任务、媒体、HA、飞书与备份的配置/连接状态，不返回 Token、Webhook Secret、内部 URL 或文件路径。追加 `?check=true` 才会进行一次最长三秒的 HA API 连通性检查。

### 小爱历史对话收件箱

“任务 → 输入收件箱”可以由家庭管理员主动扫描 HA Recorder 中的小爱 conversation sensor。默认读取最近 7 天，最多 30 天；读取范围还会受 HA Recorder 实际保留期限制。

- 扫描只读取白名单实体的 `attributes.content`，不会读取或导入音箱回答；
- 默认先在 Mac mini 本地排除播放、设备控制、天气和闹钟等内容，只展示疑似物品记录；
- 扫描和浏览不会写数据库，也不会调用 MiniMax；
- 只有手工勾选并点击导入的对话才会进入持久 AI 队列；
- 外部消息只保存不可逆 SHA-256 去重值，POST 会重新向 HA 读取并校验服务端哈希，浏览器不能伪造原文。

如家中的实体名称有变化，可用逗号分隔配置：

```env
HOME_ASSISTANT_CONVERSATION_ENTITIES=sensor.xiaomi_lx06_0d1e_conversation,sensor.xiaomi_lx06_1b3b_conversation
```

### Home Assistant 每日主动提醒

独立的 `reminder-worker` 会在每天 09:00（默认 `Asia/Shanghai`）汇总已过期、未来提醒期内到期、低库存和待确认事项，并调用一个明确配置的 HA `notify` 服务。没有任何事项时不会发送空通知；相同本地自然日、相同摘要只会投递一次，容器重启或手工重跑不会造成重复通知。未配置通知服务时，worker 以健康的 `not_configured` 状态等待，不影响应用、AI worker 或飞书 Bot。

把目标服务名写入服务器 `.env`。只填写服务名，不要把 HA Token 写入 README、Compose 或源码；`mobile_app_beee` 与 `notify.mobile_app_beee` 两种形式都支持：

```env
HOME_ASSISTANT_NOTIFY_SERVICE=mobile_app_beee
HOME_ASSISTANT_REMINDER_TIME=09:00
HOME_ASSISTANT_REMINDER_TIME_ZONE=Asia/Shanghai
```

应用 `.env` 中原有的 `HOME_ASSISTANT_URL` 和 `HOME_ASSISTANT_TOKEN` 也必须有效，并需在“设置 → 提醒与集成偏好”中启用 Home Assistant。关闭该开关时 worker 会保持健康的 `disabled` 状态且不会外发通知。配置后重建并启动独立 worker：

```bash
docker compose up -d --no-deps --force-recreate reminder-worker
docker compose ps reminder-worker
```

可随时手工验收一次。该命令同样遵守“空摘要不打扰”和“当天相同摘要不重复”；只输出 `sent`、`empty`、`duplicate`、`disabled` 或 `not_configured` 等结果，不输出通知正文或凭据：

```bash
docker compose exec reminder-worker npm run reminder:once
```

运行状态写入私有、原子替换的 `data/ha-reminder-worker-status.json`，投递幂等账本写入 `data/ha-reminder-ledger.json`；二者权限均为 `0600`，只保存状态、日期和 SHA-256 摘要，不保存通知正文。失败会在 5 分钟后重试，错误在落盘前会脱敏。HA 移动端通知可能经过外部推送基础设施，通知正文只包含必要的物品名称、位置、数量和到期日，不包含价格、备注或原始对话。

### Home Assistant 户型数字孪生

首页会显示来自 HA `picture-elements` 面板的一楼、二楼真实俯视户型。应用不是截取某一刻的明暗状态，而是按照 HA 自己的 `mix-blend-mode: lighten` 规则，把每层底图和全部开灯图层合成为明亮的 WebP；这样暗区不会影响储物空间识别，也无需为了刷新应用持续开灯。

Mac mini 上可随时重新同步 HA 素材：

```bash
npm run floorplan:sync
```

默认读取 `~/docker/homeassistant/config/www/floorplan`；若 HA 配置在其他位置，可设置 `HOME_ASSISTANT_CONFIG_ROOT`。同步后的两张图片位于 `public/floorplan/`，通过普通受保护路径读取，不经过公开的 Next 图片优化端点。

每个空间可以保存 `1F/2F + 万分比坐标`。首页点“布置入口”，选择空间，再点按户型图中的实际位置即可新增或微调入口；点击绿色门形标记会直接进入该空间。坐标绑定原图比例，因此在 iPhone、桌面和 NAS 远程访问时保持一致。下方传统空间列表始终保留，即使图片加载失败仍可进入和管理物品。

## 飞书 Bot 集成

飞书入口采用企业自建应用机器人和官方 Node SDK 的长连接。Mac mini 只需能访问公网，不需要向公网暴露忘无忧，也不需要配置回调域名。实现依据可参见飞书官方的[机器人概述](https://open.feishu.cn/document/client-docs/bot-v3/bot-overview?lang=zh-CN)、[Echo Bot Node.js 示例](https://open.feishu.cn/document/develop-an-echo-bot/explanation-of-example-code?lang=zh-CN)和[开发工具概述](https://open.feishu.cn/document/tools-and-sdks/developer-tools-portal)。

配置步骤：

1. 在飞书开放平台创建企业自建应用并开启机器人能力；
2. 按最小权限启用“获取用户发给机器人的单聊消息”“获取用户在群组中 @ 机器人的消息”和机器人回复消息所需权限；
3. 在事件与回调中选择“使用长连接接收事件”，订阅“接收消息 v2.0”（`im.message.receive_v1`）；
4. 创建并发布可用版本，将自己的飞书账号加入应用可用范围；
5. 将 App ID 与 App Secret 只写入服务器 `.env`，然后重新创建 Bot 容器：

```env
FEISHU_APP_ID=cli_xxx
FEISHU_APP_SECRET=<仅保存在 Mac mini 的密钥>
# 可选：只允许指定私聊或群聊，会话 ID 以逗号分隔
FEISHU_ALLOWED_CHAT_IDS=
```

```bash
docker compose up -d --no-deps --force-recreate feishu-bot
docker compose ps feishu-bot
```

私聊文字默认会被识别；群聊只处理明确 @机器人或以“忘无忧”开头的内容。可以发送：

- “备用电池放在客厅立柜第二层”——持久化后进入 AI 待确认，不直接改正式库存；
- “备用电池在哪里”——只读查询已确认的家庭事实；
- “冰箱里有什么”——按空间名称列出其中已确认的物品；
- “冰箱还有多少牛奶”——由 MiniMax 基于已确认的家庭物品上下文进行只读自然问答；
- “提醒”——返回已过期、临期、低库存和待确认数量。

只有包含明确物品变化动作的陈述才会进入待确认队列；问候、自然问答和无法识别的文字默认走只读对话，不会触发写入。MiniMax 只能依据已确认的家庭物品上下文回答，信息不足时必须说明不知道。消息 ID 只以 SHA-256 形式用于幂等，Bot 自身消息和非文字消息会忽略。未配置飞书凭据时，`feishu-bot` 容器会以 `not_configured` 安全运行，不影响核心应用。

## PWA 安装与离线说明

- iPhone 在 Safari 中打开应用，选择“分享 → 添加到主屏幕”；
- 通过 NAS 远程访问时应使用 HTTPS，否则浏览器不会启用 Service Worker；
- 断网时会显示离线说明页。家庭资源数据不缓存到浏览器，查询和写入仍需要连接家中服务，避免展示过期状态。

## 数据备份与恢复

默认备份保存到项目的 `data/backups` 目录。`.env` 中的 `MEDIA_ROOT=data/uploads` 和 `BACKUP_ROOT=data/backups` 使用相对路径：在 Mac 主机上分别是项目内的 `data/uploads` 和 `data/backups`，在容器内则自然解析到 `/app/data/...`。备份命令会自动读取 `.env`；旧配置中的 `/app/data/uploads` 和 `/app/data/backups` 在 Mac 主机执行时也会安全映射回项目的 `data` 目录。

若 NAS 已挂载到 Mac mini，可在命令中将 `BACKUP_ROOT` 指向 NAS 的专用子目录：

```bash
BACKUP_ROOT="/Volumes/NAS/忘无忧备份" npm run db:backup
```

当前 Mac mini 已将极空间的 `BACKUP/忘无忧` 设为正式备份目录，并配置 launchd 每天 03:15 执行 `npm run db:scheduled-backup`，最多保留 30 份。`BACKUP_REQUIRED_MOUNT` 会在 NAS 未挂载时直接中止，避免误把备份写到本机同名路径。任务定义保存在 `scripts/com.wangwuyou.backup.plist`。

每次备份会生成一个 `wangwuyou-<时间>.wwbackup` 备份包目录，其中包含：

- PostgreSQL 自定义格式归档 `database.dump`；
- `data/uploads` 中的全部图片媒体；
- 非敏感配置清单 `manifest.json`，仅记录模型名、功能是否已配置及所需环境变量名；
- 覆盖数据库、清单和每个媒体文件的 `checksums.sha256`。

为保证数据库和图片一致，备份期间会短暂停止 app 容器，完成后自动启动。脚本不会复制 `.env`，不会将数据库密码、MiniMax Key、HA Token、Webhook Secret 或应用访问口令写入备份。备份仍包含家庭物品和图片，应限制 NAS 目录的访问权限。

可先执行完全只读的验证，它会检查目录越界、符号链接、清单一致性、每个文件的 SHA-256 以及 PostgreSQL 归档格式，不会改动当前数据：

```bash
BACKUP_ROOT="/Volumes/NAS/忘无忧备份" \
npm run db:verify-backup -- wangwuyou-2026-07-22T01-02-03-456Z.wwbackup
```

恢复会覆盖当前数据库和媒体，因此必须显式确认：

```bash
BACKUP_ROOT="/Volumes/NAS/忘无忧备份" \
RESTORE_CONFIRM=RESTORE_WANGWUYOU \
npm run db:restore -- wangwuyou-2026-07-22T01-02-03-456Z.wwbackup
```

恢复时会暂停应用写入，先以原子目录切换替换媒体，再在单一数据库事务中恢复数据，随后执行当前版本的数据库迁移，全部成功后才重启应用。若数据库恢复失败，媒体目录会回滚；若恢复后的迁移失败，应用会保持停止以避免不兼容读写。为兼容旧版，仍可指定位于 `BACKUP_ROOT` 中的 `.dump` 和同名 `.sha256` 文件；旧备份只恢复数据库，不改动媒体目录。

## 当前实现

- iPhone 优先的响应式界面、PWA manifest、安装图标与离线状态页；
- 首页、空间、记录、任务和设置五个入口；
- 楼下卧室、客厅边柜、客厅立柜和冰箱四个试用空间；
- PostgreSQL 领域数据结构和可重复迁移；
- 资源、空间、观察、事件及待确认任务基础模型；
- MiniMax-M3 OpenAI 兼容文字与图片适配器；
- 图片安全存储、逐候选待确认和私有媒体读取；
- Home Assistant 幂等文字观察、物品位置查询与提醒摘要；
- Home Assistant 小爱历史对话主动扫描、规则筛选与勾选导入；
- 飞书 Bot 长连接文字记录、查询与提醒入口；
- 持久 AI 任务 worker、自动重试、失败查看与人工重试；
- 物品批次入库、FEFO 消耗、批次到期日和一致性撤销；
- 无 API Key 时安全保存观察，不自动修改家庭事实；
- Docker 生产构建、应用健康检查、NAS 备份/恢复与可重复启动流程。
