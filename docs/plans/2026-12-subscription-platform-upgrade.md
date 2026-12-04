# AIHOT 整体订阅能力升级方案

- 状态：设计方案（待评审，尚未实施）
- 基线分支：`dev`
- 专有分支：`feature/subscription-platform-upgrade`
- 文档日期：2026-12-04
- 目标：在保留现有飞书订阅能力的前提下，升级为支持多订阅、多内容域、多渠道、可靠投递和可运营的统一订阅平台。

## 1. 背景与现状（基于 dev 分支检查）

当前仓库已经有订阅基础模块，不能从零重建。已检查的主要路径：
- `modules/subscriptions/server.ts`
- `modules/subscriptions/data.ts`
- `modules/subscriptions/auth.ts`
- `modules/subscriptions/web/subscriptions.tsx`
- `packages/contracts/src/subscriptions.ts`

现状概述：
1. 使用飞书 OAuth/Session 识别用户。
2. `reader_subscriptions` 保存用户订阅配置；当前通过 user_id 唯一冲突更新，实质上每位用户一份配置。
3. 支持 all/categories/topics 范围及 Daily/Weekly/Monthly 频率。
4. 当前实际投递渠道为飞书单聊；邮件尚未实现。
5. 使用 pg-boss 队列，包含 `DELIVER_QUEUE`、`DELIVER_SCHEDULE`、`sweepSubscriptions()`、`deliverOne()` 和周期 sweep。
6. 内容主要从已经生成的日报/周报/月报中匹配，不是法规事件直接触发。
7. `reader_deliveries` 已有投递台账、重复发送控制和失败状态处理。

本方案保留已有身份、队列和投递基础，分阶段扩展，不一次性推翻当前实现。实施前需重新核对最新 dev schema 和函数签名。

## 2. 产品目标与边界

### 2.1 目标
- 一位用户可创建多份独立订阅。
- 同时支持普通资讯订阅和法规事件订阅。
- 每份订阅独立设置筛选条件、频率、时区、渠道和启停状态。
- Daily 是默认推送方式；支持 Weekly/Monthly 和可选重大法规即时提醒。
- 保留飞书，新增邮件渠道时使用统一 Channel Adapter。
- 具备投递预览、投递历史、失败重试、补发和可追溯明细。
- 同一事件不会重复成功投递。
- 订阅配置变更后可明确控制是否影响已排队的投递。

### 2.2 非目标
- 不负责全球信源采集器实现；由 `feature/global-regulatory-sources` 负责。
- 不在本阶段引入复杂的营销自动化、短信或企业级多租户计费。
- 不保证邮件服务商在未配置账号/域名验证前即可生产发送。
- 不把 AI 生成的法律结论直接作为推送事实。

## 3. 关键产品原则

1. **多订阅而不是多条件堆在单配置**：用户可分别管理多个订阅方案。
2. **内容域分流**：普通资讯从现有报告体系获取；法规订阅从法规事件流获取。
3. **配置与投递解耦**：匹配、聚合、渲染、发送分别处理。
4. **幂等优先**：数据库唯一约束保障投递不重复。
5. **可解释**：每条内容显示命中哪些订阅条件、来源和原文。
6. **用户时区优先**：计划时间以订阅自身 IANA timezone 解释。
7. **可靠投递**：重试有上限、失败可见、可人工补发。
8. **向后兼容**：已有 reader_subscriptions 和历史 reader_deliveries 不丢失。

## 4. 目标架构

```text
User / Subscription UI
        |
Subscription Service
        |
  Subscription Definitions
        |
  +-------------------------+
  |                         |
News Matcher            Regulation Matcher
  |                         |
Existing Reports        Regulation Events
  |                         |
  +-----------+-------------+
              |
       Digest / Delivery Planner
              |
       Delivery Outbox / Queue
              |
       Renderer + Channel Adapter
          |             |
        Feishu         Email
              |
       Delivery Ledger / History
              |
       Retry / Replay / Observability
```

核心职责：
- Subscription Service：校验和保存用户配置。
- Matcher：把新内容与订阅条件匹配，产生待投递 item。
- Planner：按用户时区和频率聚合。
- Renderer：生成飞书卡片或邮件 HTML/text。
- Channel Adapter：封装渠道鉴权、发送、限流和错误分类。
- Delivery Ledger：记录任务、项目和渠道级状态。

## 5. 订阅产品模型

### 5.1 订阅类型
- `news_digest`：普通汽车行业资讯，继续从日报/周报/月报内容中匹配。
- `regulation_digest`：法规事件，直接从法规事件流匹配。
- 未来可扩展 `safety_alert`、`standards_watch`，第一阶段不单独实现，先由法规事件筛选条件覆盖。

### 5.2 配置模型
建议核心字段：
```ts
type SubscriptionKind = "news_digest" | "regulation_digest";
type DeliveryFrequency = "daily" | "weekly" | "monthly" | "immediate";
type DeliveryChannel = "feishu" | "email";

interface SubscriptionDefinition {
  id: string;
  userId: string;
  name: string;
  kind: SubscriptionKind;
  enabled: boolean;
  filters: NewsFilters | RegulationFilters;
  frequency: Exclude<DeliveryFrequency, "immediate">;
  timezone: string;              // IANA，例如 Asia/Seoul
  deliveryLocalTime: string;     // HH:mm
  channels: ChannelConfig[];
  createdAt: string;
  updatedAt: string;
}
interface RegulationFilters {
  regions: string[];             // CN, EU, UNECE, US, KR, JP
  domains: string[];              // safety, ADAS, cybersecurity, battery...
  documentTypes: string[];        // law, regulation, standard, draft...
  eventTypes: string[];           // published, amended, consultation...
  legalStatuses?: string[];
  importance?: string[];
  authorities?: string[];
  languages?: string[];
}
interface ChannelConfig {
  channel: "feishu" | "email";
  enabled: boolean;
  destinationRef: string;         // 引用已验证的用户渠道身份，不明文保存 access token
  options?: Record<string, unknown>;
}
```

用户可创建多份订阅，建议名称唯一性只在同一用户范围内提示，不强制全局唯一。过滤器应版本化或保存快照，避免用户改配置后历史投递失去可解释性。

### 5.3 频率和时区
- Daily：默认每天用户指定本地时间投递。
- Weekly：指定星期几 + 本地时间。
- Monthly：指定每月日期 + 本地时间；不存在的日期采用明确策略（建议当月最后一天）。
- Immediate：不是通用订阅频率，作为法规重大事件的独立即时提醒开关；与 Daily Digest 可并存。
- 所有调度保存 IANA timezone，不使用固定 UTC offset。
- 夏令时跳过/重复时间需要有统一策略并测试。

## 6. 数据模型建议

优先评估能否扩展现有表，避免平行双系统。建议目标逻辑模型如下；最终 SQL 必须基于仓库真实 migration 工具和现有表定义编写。

### 6.1 subscription_definitions
若将 `reader_subscriptions` 改为多记录模型：
- id UUID/ULID PK
- user_id FK
- name
- kind
- enabled
- filters JSONB（配合 schema validation）
- frequency
- timezone
- delivery_local_time
- weekly_day / monthly_day（按需要）
- config_version
- created_at / updated_at

迁移策略：为每条旧 `reader_subscriptions` 生成一条 `news_digest` 订阅，保留旧 id/筛选范围/频率；不要直接删除旧表，先通过兼容视图或双读/单写阶段过渡。

### 6.2 subscription_channels
- id
- subscription_id
- channel_type
- destination_ref
- enabled
- channel_options JSONB
- verified_at
- created_at / updated_at

### 6.3 subscription_matches
记录某个内容与订阅的匹配结果：
- id
- subscription_id
- content_type
- content_id
- matched_at
- filter_snapshot
- match_reason
- status（pending / included / suppressed / expired）

唯一约束建议：`(subscription_id, content_type, content_id)`。

### 6.4 delivery_batches
一次订阅的一次计划投递：
- id
- subscription_id
- scheduled_for
- timezone
- channel_type
- status（pending / processing / sent / partial / failed / cancelled）
- content_snapshot
- idempotency_key
- attempt_count
- next_retry_at
- sent_at / failed_at
- last_error_code / last_error_message

唯一约束：`(subscription_id, scheduled_for, channel_type)` 或基于稳定窗口键的唯一约束，确保 sweep 重复运行不重复建任务。

### 6.5 delivery_items
- id
- delivery_batch_id
- content_type
- content_id
- content_version
- rank
- importance
- title_snapshot
- source_snapshot
- official_url
- summary_snapshot
- delivery_status

唯一约束：`(delivery_batch_id, content_type, content_id, content_version)`。

### 6.6 channel_delivery_attempts
- id
- delivery_batch_id
- channel_type
- attempt_number
- request_id / provider_message_id
- status
- error_code / error_message
- started_at / finished_at
- latency_ms

### 6.7 与现有 reader_deliveries 的关系
先确认 `reader_deliveries` 的真实 schema 和依赖。若它已有稳定幂等与重试能力，应优先扩展并逐步迁移；不要同时保留两套互相矛盾的发送状态。建议将它定位为兼容层或统一 delivery ledger，最终由一套任务主表负责状态。

## 7. 匹配与投递工作流

### 7.1 普通资讯
1. 继续从现有日报/周报/月报内容读取。
2. Matcher 根据订阅 filters 选择内容。
3. 将命中内容写入 subscription_matches。
4. Planner 按用户本地时间聚合。
5. Renderer 生成渠道内容并创建 delivery batch。
6. Channel Adapter 发送并更新状态。

### 7.2 法规事件
1. 法规采集分支产生已规范化的法规事件。
2. 事件进入统一 ingest / regulation event store。
3. 发布事件触发或周期 matcher 扫描。
4. 根据地区、领域、文件类型、事件类型、状态、重要度匹配。
5. 重要事件可即时提醒；其他事件进入 Daily/Weekly Digest。
6. 每条推送必须附官方原文链接、发布日期、状态和核验标记。
7. 未核验字段明确显示“待核验”，不允许 AI 自动补齐为确定值。

### 7.3 幂等与去重
幂等键由 subscription_id + channel + scheduled_window + content set/version 等稳定字段构成。发送前写入 outbox/任务表；成功后记录 provider message id。若 provider 请求超时、无法确认是否发送成功，应进入 `unknown`/人工核对状态或使用 provider idempotency key，不能盲目重发造成重复消息。

同一用户可在不同订阅中收到同一法规事件，这是用户主动创建不同订阅的结果；可提供跨订阅去重偏好，但默认不擅自合并不同订阅。

### 7.4 重试与补发
- 仅对可重试错误重试：网络错误、429、部分 5xx。
- 认证失败、目标用户不可达、配置错误进入需要用户操作的失败状态。
- 指数退避 + jitter，最大尝试次数可配置。
- 超过次数进入 dead-letter/failed 状态，保留错误详情。
- 用户可对失败批次执行重试；管理员可执行补发。
- 已确认成功的 item 不得随整批重试再次发送；需支持部分成功的 item 级状态。

## 8. 渠道适配

### 8.1 飞书（现有）
保留现有 OAuth/Session 和单聊能力，重点改进：
- 用户绑定状态与接收目标校验；
- access token 生命周期与刷新错误处理；
- 飞书 API 限流和错误码分类；
- 卡片消息版本化和长度限制；
- 消息发送成功后的 provider message id；
- 发送结果与内容 item 的可追溯关系。

飞书卡片内容：
- 简报名称、日期、时区和新增条数；
- 重大/重要/一般分组；
- 每条事件标题、地区、机构、事件类型、法规状态、发布日期；
- 2–3 句摘要和影响分析；
- 官方原文链接；
- 核验状态；
- 查看完整报告入口。

### 8.2 邮件（新增）
采用 provider-neutral Email Adapter：
- provider 通过环境配置选择，不把 SMTP/服务商绑定到订阅模型。
- 发送地址、域名验证、退信和投诉处理由部署配置完成。
- 支持 HTML + text 双格式、退订/暂停入口和发送日志。
- 邮件地址必须经验证；密钥不存数据库明文。
- 第一版可选一个邮件服务商实现，接口保持可替换。

## 9. 用户体验

订阅管理页面建议包括：
1. 订阅列表：名称、类型、频率、下次发送时间、渠道、状态。
2. 创建订阅向导：选择资讯/法规、地区、主题、文件类型、事件类型。
3. 推送预览：保存前展示模拟匹配结果和卡片样式。
4. 订阅详情：显示筛选规则、最近投递和命中原因。
5. 投递历史：成功/部分成功/失败、时间、渠道、条目数。
6. 失败处理：重试、编辑渠道、重新验证飞书绑定/邮箱。
7. 静默时段：即时重大事件之外可配置免打扰时间。
8. 暂停/恢复/删除：删除需软删除或保留审计历史。

第一阶段 UI 不必一次完成全部功能；先做多订阅 CRUD、类型与筛选配置、渠道绑定、预览和投递历史。

## 10. 现有代码改造映射

| 现有位置 | 改造方向 |
|---|---|
| `modules/subscriptions/server.ts` | 保留服务入口，拆出定义管理、匹配、调度、投递服务 |
| `modules/subscriptions/data.ts` | 扩展 repository，支持多订阅和迁移兼容 |
| `modules/subscriptions/auth.ts` | 保留 Feishu 身份校验，抽象 channel identity |
| `modules/subscriptions/web/subscriptions.tsx` | 从单配置表单升级为订阅列表、创建/编辑和历史 |
| `packages/contracts/src/subscriptions.ts` | 增加 SubscriptionKind、filters、frequency、channel 等契约 |
| pg-boss queues | 保留已有队列，增加 match/plan/deliver/retry 边界和幂等 |
| `reader_subscriptions` | 兼容迁移为多订阅模型 |
| `reader_deliveries` | 核查后扩展为统一投递台账或兼容迁移 |

注意：上述是目标职责映射，不代表当前仓库已经存在这些拆分文件或接口。

## 11. 分阶段实施计划

### Phase 0：代码和数据基线确认（预计 1–2 个工作日）
- [ ] 重新读取最新 dev 的 subscriptions 模块、SQL migrations、pg-boss 注册和 Feishu API 封装。
- [ ] 绘制当前完整调用链与状态流转。
- [ ] 确认 reader_subscriptions、reader_deliveries 的真实约束、索引和历史数据量。
- [ ] 列出现有接口调用方、前端契约和测试覆盖。
- [ ] 明确与法规信源分支共享的 RegulationEvent contract。

验收：有真实 schema 图和迁移策略；没有根据旧快照臆造 SQL。

### Phase 1：订阅模型多记录化（预计 3–5 个工作日）
- [ ] 增加 subscription kind 和多订阅 ID。
- [ ] 为旧用户订阅做无损 backfill。
- [ ] 增加配置 schema validation 和版本号。
- [ ] 保持旧 API/前端在迁移期兼容。
- [ ] 增加多订阅 CRUD、启停和删除。

验收：旧用户订阅自动迁移且行为一致；一位用户可创建多份不同订阅。

### Phase 2：统一匹配与投递台账（预计 1 周）
- [ ] 抽离 Matcher、Planner、Renderer、Channel Adapter。
- [ ] 增加 subscription_matches 和 item 级投递明细（或等价扩展现有表）。
- [ ] 定义 outbox 和幂等键。
- [ ] 统一 delivery status 和错误分类。
- [ ] 实现部分成功、重试、dead-letter 和人工补发。

验收：重复 sweep、重复队列任务和 worker 重启不会重复成功投递；部分成功不会整批重复发送。

### Phase 3：法规事件订阅（预计 1 周）
- [ ] 对接法规信源分支的稳定事件契约。
- [ ] 增加地区、技术领域、文件类型、事件类型、法律状态和重要度筛选。
- [ ] 新法规事件可不经过日报直接匹配。
- [ ] 支持 Daily/Weekly 汇总。
- [ ] 增加重大事件即时提醒开关。

验收：构造一条不进入日报的法规事件，仍能命中订阅并成功推送；无官方证据的法律字段显示待核验。

### Phase 4：飞书推送体验与可运营性（预计 3–5 个工作日）
- [ ] 结构化飞书卡片。
- [ ] 用户本地时区和下次发送时间展示。
- [ ] 投递历史和单条命中原因。
- [ ] 用户侧失败提示、重试/重新绑定入口。
- [ ] 管理侧投递队列和失败监控。

验收：用户能查看最近投递、条目和失败原因；管理员能定位渠道错误和任务错误。

### Phase 5：邮件渠道（预计 3–5 个工作日，依赖服务配置）
- [ ] 实现 Email Adapter。
- [ ] 邮箱验证和用户目的地管理。
- [ ] HTML/text 模板、退订/暂停入口。
- [ ] 发送状态、退信和 provider message id 记录。
- [ ] 渠道级幂等和限流。

验收：验证邮箱可收到测试订阅；邮件失败不影响同一订阅的飞书渠道。

### Phase 6：灰度与迁移收尾
- [ ] 先内部账号灰度。
- [ ] 对比旧版和新版推送内容/时间。
- [ ] 迁移期间避免双发。
- [ ] 提供 feature flag 和回滚路径。
- [ ] 完成旧接口下线计划，保留必要历史数据。

## 12. 测试计划

### 单元测试
- filter matching、时区/DST、计划窗口、摘要排序、幂等键、重试退避、错误分类。

### 集成测试
- Feishu OAuth/身份映射；
- pg-boss sweep 和 worker 重启；
- outbox 入队、成功、失败、部分成功；
- 多订阅和多渠道；
- 法规事件独立于日报匹配；
- 邮件服务商超时和退信模拟。

### 迁移测试
- 生产形状的旧 reader_subscriptions 数据 backfill；
- 迁移前后配置和投递结果对比；
- rollback/restore 演练；
- 旧 API 兼容测试。

### 验收场景
1. 一个用户创建 3 份不同地区/主题订阅，分别按 Daily/Weekly 调度。
2. 同一法规事件命中两个订阅，按各自规则投递。
3. 一个法规事件不进入热点日报，但法规订阅仍收到。
4. sweep 连续运行多次，成功投递仅一份。
5. 飞书失败、邮件成功时，邮件成功状态保留，飞书可单独重试。
6. worker 在发送后、写成功状态前崩溃时，不盲目重复发送。
7. 用户更改时区/推送时间后，未来批次按新配置计算，历史批次保留旧快照。
8. 旧用户升级后原有 Daily 飞书订阅仍按预期运行。

## 13. 可观测性与运营指标

- active_subscriptions / subscriptions_by_kind
- scheduled_batches / delivered_batches / failed_batches
- delivery_success_rate（按渠道、用户、订阅类型）
- delivery_latency（计划时间至发送完成）
- retry_rate / dead_letter_count
- duplicate_suppressed_count
- match_count / empty_digest_count
- channel_auth_failure_count
- user_unbound_channel_count
- regulation_event_match_latency

告警重点：队列积压、投递失败率升高、飞书认证失效、计划任务未生成、同一窗口重复任务、法规事件匹配延迟。

## 14. 风险与待决策事项

1. 当前表约束是否能安全改为多订阅，需先读 migrations 和生产数据。
2. 飞书单聊 API 的身份、接收者 ID 类型和 token 生命周期需基于当前实现确认。
3. Email provider、发信域名、退信处理和预算需要部署侧决定。
4. 即时提醒可能造成噪声，默认仅重大且已核验事件触发。
5. 同一内容跨订阅重复出现是否允许，默认允许并提供后续偏好。
6. 订阅修改后待投递内容是否按创建时快照执行，建议已创建批次固定快照，新配置只影响未来批次。
7. 法规信源分支与订阅分支需要约定稳定事件契约和集成顺序。

## 15. 完成定义（Definition of Done）

- 旧订阅数据无损迁移。
- 用户可创建、编辑、暂停、恢复和删除多份订阅。
- 普通资讯订阅保持兼容。
- 法规事件可绕过热点日报独立匹配。
- Daily/Weekly/Monthly 的时区调度正确。
- 飞书卡片展示法规原文、状态、发布日期和核验情况。
- 投递任务和条目均有幂等保障、失败分类和重试能力。
- 有投递历史、用户可见错误和运营监控。
- 邮件渠道可独立启停，单渠道失败不影响其他渠道。
- 数据库迁移、回滚、集成测试和运行手册齐备。

## 16. 与全球法规信源分支的集成契约

信源分支负责产出法规事件；订阅分支消费事件。建议双方先约定稳定的最小契约：
```ts
interface RegulationEvent {
  id: string;
  jurisdiction: string;
  authorityCode: string;
  officialDocumentNumber?: string;
  title: string;
  eventType: string;
  documentType: string;
  domains: string[];
  publicationDate?: string;
  effectiveDate?: string;
  legalStatus: string;
  verificationStatus: string;
  importance?: "critical" | "high" | "normal";
  officialUrl: string;
  summary?: string;
  sourceDocumentIds: string[];
  occurredAt: string;
}
```

字段缺失必须允许为空或使用明确 unknown 状态；不允许由消费者侧推断法律事实。事件 ID 和版本标识需稳定，以便订阅匹配和投递幂等。

建议先在双方分支以契约文件/测试 fixture 对齐，再分别实现，最后通过集成分支或 PR 合并。不要直接把一个功能分支合并到另一个功能分支形成长期交叉依赖。
