# AIHOT 全球汽车产业情报平台总体架构基线

> 状态：架构设计基线（非业务实现）
> 基线：审查 ET-yzk/AIHOT 的 dev 分支代码；法规信源扩展另在 feature/global-regulatory-sources。
> 范围：三项需求——法规全生命周期追踪、统一订阅能力、汽车评价情报。行业热点保留为现有能力，不作为第四项新业务。

## 1. 产品目标与原则

AIHOT 逐步升级为专业汽车产业情报平台，三项业务分别回答：

1. **法规情报**：一项法规是什么、经历了哪些变化、当前法律状态是什么、未来何时生效，结论依据哪些官方证据。
2. **订阅服务**：用户关注哪些业务对象、哪些变化值得通知、何时通知、通过什么渠道通知。
3. **汽车评价情报**：某品牌的哪一代、哪一款具体车型/配置，在什么机构、什么测试协议版本下取得什么结果，结果适用范围和后续状态如何。

必须遵守：

- **领域模型分离**：Regulation、Assessment、Story 是不同业务对象，不因都包含事件而合并。
- **证据优先**：AI 用于抽取、候选召回和辅助判断；法律状态、评级结果和适用范围必须可回溯到权威来源，关键变化需要审核。
- **长跨度优先**：法规和车型评价关联不使用 14 天/30 天热点窗口作为硬限制；允许多年后重新关联。
- **统一订阅、独立匹配**：三个领域共享投递底座，各自定义事件和匹配规则。
- **管理闭环**：三项业务的信源、数据、关系、审核、纠错、订阅和投递都应在 /admin 有相应入口。
- **Agent 可用但不越权**：公开 Agent/MCP 默认只读；写入、纠错、审核和发布必须有独立授权和审计。
- **渐进迁移**：复用现有采集、Story、飞书 OAuth、pg-boss、投递状态处理和 Agent/MCP 框架，不推倒重写。

## 2. 现状基线：已实现、部分实现、待建设

状态含义：
- **已实现**：在审查的 dev 代码中能找到实现；不代表生产部署和运行已验证。
- **部分实现**：存在局部数据或页面，但不能满足目标业务闭环。
- **待建设**：没有完整领域能力。方案分支中的设计文档不算代码实现。

| 能力 | 当前状态 | 代码/证据 | 需要变化 |
|---|---|---|---|
| RSS/网页等信源管理和采集 | 已实现 | apps/web/app/routes/admin/sources.tsx、packages/backend/src/admin/sources.ts、现有 collectors | 保留；增加法规/评价信源分类、协议、字段映射、抓取验收和覆盖率 |
| 内容提取、分类、摘要、AI 流程 | 已实现 | 现有 publication/backend pipeline、模型与运行管理页 | 保留；扩展法规/车型/评价专属抽取器和质量门禁 |
| 汽车行业分类及部分机构实体 | 部分实现 | industry/taxonomy.ts，含法规、NCAP 等分类 | 扩展稳定实体 ID、别名、跨语言名称和外部标识符 |
| 行业 Story 归组、关系判断、时间线、热点 | 已实现 | packages/backend/src/events/group.ts、relate.ts、hot.ts；apps/web/app/routes/story.tsx | 保留；只复用通用召回/展示思路，不复用短窗口和热度语义 |
| 法规资讯列表 | 部分实现 | modules/columns/web/regulations.tsx | 保留为动态入口；升级为法规档案、版本和生命周期视图 |
| 法规日期提醒 | 部分实现 | modules/regulation/server.ts、modules/regulation/migrations/0084_regulation_schedule.sql | 当前是人工核验日期和未来 90 天查询；迁移为完整法规模型 |
| 全球法规信源扩展 | 方案已记录，未视为 dev 已实现 | feature/global-regulatory-sources 的来源方案和 industry/sources.json 扩展 | 合并前逐源检查 URL、授权、解析、时效和稳定性；enabled 不代表抓取成功 |
| 法规档案、文档版本、生命周期事件、法律关系 | 待建设 | 当前无完整 Regulation/Version/Event 领域模型 | 新增 |
| NCAP 资讯页 | 部分实现 | modules/columns/web/ncap.tsx | 保留资讯入口；不能替代结构化车型评价档案 |
| 品牌/车型/代际/配置实体 | 待建设（有分类基础） | taxonomy 有相关分类，但没有完整车型档案关系 | 新增稳定车辆身份和车型版本体系 |
| 评价机构、协议版本、评级结果、适用范围 | 待建设 | 当前未发现完整 Assessment 数据模型 | 新增 |
| 飞书用户登录和报告订阅 | 已实现 | modules/subscriptions/auth.ts、server.ts、data.ts | 保留 OAuth/session/CSRF 基础 |
| 多订阅定义和对象关注 | 待建设 | reader_subscriptions.user_id 当前一用户一份配置 | 升级为多条 SubscriptionDefinition 和 target |
| 日/周/月报告投递、队列和投递台账 | 已实现 | modules/subscriptions/server.ts、data.ts、0092/0093 migrations | 保留投递基础，扩展事件级投递和多渠道 |
| 即时事件订阅、法规/车型事件匹配 | 待建设 | 当前 sweep 以 latestReports 为入口 | 新增领域事件匹配与投递计划 |
| /admin 运营后台框架 | 已实现 | apps/web/app/routes/admin/layout.tsx、packages/backend/src/admin/* | 保留导航、认证、审计、运行和信源管理；增加领域工作台 |
| Agent HTTP API | 已实现（新闻/Story 只读） | apps/api/src/routes/agent.ts、/api/v1/agent | 扩展法规和评价查询能力及 OpenAPI/指南 |
| MCP | 已实现（只读、无状态） | apps/api/src/routes/mcp.ts、packages/contracts/src/mcp.ts | 扩展法规/评价只读工具；写操作另设受控接口 |
| Agent 模块扩展插口 | 已实现 | packages/backend/src/modules.ts 的 AgentAbility | 可注册只读领域能力；复杂查询通过领域服务复用 |

### 当前关键限制

1. regulation_schedule 是日期提醒表，不是法规档案；迁移时应计划性替换，不能继续堆叠生命周期逻辑。
2. 当前 Story 召回和热点窗口是短期设计，不适用于多年法规身份和车型代际/评级追踪。
3. 当前订阅是一用户一条配置，且投递由 Daily/Weekly/Monthly 报告驱动；法规/评价事件无法直接触发。
4. /admin 已有框架，但导航主要是内容、信源、运行、模型、金标、设置和审计；尚无法规档案、评价档案、订阅运营工作台。
5. Agent/MCP 已有只读基础，但当前主要服务资讯、热点、Story 和报告。
6. 分支配置和文档不能证明生产已部署。上线前逐环境检查迁移、配置、抓取成功率和端到端投递。

## 3. 目标总体架构

~~~mermaid
flowchart TB
  USER["业务用户 / 管理员 / 外部 Agent"]
  subgraph EXPERIENCE["体验与接入层"]
    WEB["公开 Web：法规中心 / 评价中心 / 我的关注 / 行业热点"]
    ADMIN["/admin：信源、法规、车型评价、订阅、审核、审计"]
    AGENT["Agent HTTP API / MCP：默认只读"]
  end
  subgraph DOMAIN["三项业务领域"]
    REG["法规：Regulation / Document / Version / Event / Relation"]
    ASSESS["评价：Brand / Vehicle / Generation / Variant / Protocol / Assessment"]
    SUB["订阅：Subscription / Target / Rule / Match / Delivery"]
  end
  subgraph SHARED["共享情报基础设施"]
    INGEST["信源注册与采集：RSS / Atom / Web / API / 文件"]
    PIPE["解析、抽取、分类、去重、实体识别"]
    EVID["原文归档、Evidence、哈希、版本差异"]
    ENTITY["共享实体：Organization / Brand / Vehicle / Market / Source"]
    BUS["领域事件总线 / Outbox"]
    SEARCH["统一搜索与只读查询服务"]
  end
  subgraph OPS["运行与治理"]
    QUEUE["pg-boss 队列与调度"]
    AUDIT["权限、审批、审计、质量门禁"]
    OBS["运行监控、失败重试、来源健康"]
  end
  USER --> WEB
  USER --> ADMIN
  USER --> AGENT
  INGEST --> PIPE --> ENTITY
  PIPE --> EVID
  ENTITY --> REG
  ENTITY --> ASSESS
  EVID --> REG
  EVID --> ASSESS
  REG --> BUS
  ASSESS --> BUS
  BUS --> SUB
  SUB --> QUEUE
  QUEUE --> WEB
  REG --> SEARCH
  ASSESS --> SEARCH
  SEARCH --> WEB
  SEARCH --> AGENT
  ADMIN --> REG
  ADMIN --> ASSESS
  ADMIN --> SUB
  ADMIN --> AUDIT
  QUEUE --> OBS
  INGEST --> OBS
~~~

架构边界：

- Regulation、Assessment、Subscription 各自拥有领域服务、数据模型和校验规则。
- Story 保持现有热点/行业事件模型，不替代法规或评价领域对象。
- SourceDocument/Evidence 可作为跨领域证据基础，但业务对象必须明确引用证据。
- 领域事件通过 Outbox/队列可靠传递给订阅匹配器；不能在抓取请求中同步发送飞书。
- 公开 Web、Agent API、MCP 和 admin 页面调用同一领域查询服务，避免多套业务逻辑。

## 4. 领域模型

### 4.1 法规全生命周期

核心实体：

- Regulation：稳定法规身份；辖区、监管机构、正式编号、名称、主题、法律类型和当前状态引用。
- RegulationDocument：草案、征求意见稿、正式文本、修订、勘误、补充文件等原始文件。
- RegulationVersion：某法规的版本/修订状态；保留官方版本标识和文件关系。
- RegulationEvent：提出、征求意见、通过、公布、修订、勘误、生效、适用、延期、废止等生命周期事件。
- RegulationRelation：amends、corrects、supplements、repeals、implements、transposes、references 等明确关系。
- Evidence：官方 URL、文件、发布日期、抓取时间、校验状态、SHA-256、解析位置及人工核验记录。

身份匹配优先级：
1. 官方稳定标识：CELEX/ELI、Federal Register Document Number、Docket/RIN、UNECE 文件符号/UN Regulation 编号、中国标准/法规编号、韩国 law.go.kr 标识、日本 e-Gov 标识等。
2. 官方机构、标题、辖区、发布日期、文号组合。
3. 语义/向量只做候选召回；不能单独决定同一法规、修订或废止关系。

时间必须区分：
- 法律有效时间（valid time）：公布、生效、适用、过渡、意见截止等。
- 系统记录时间（transaction/observed time）：AIHOT 何时发现、抽取、核验和修订记录。

状态不应只存一个可覆盖的 status 字段。应由有证据的事件推导当前状态，同时保留人工更正历史。未达到证据门槛时标记为待核验，不能让模型直接发布确定性法律结论。

### 4.2 汽车评价情报

核心实体：

- Brand：品牌身份及别名。
- VehicleModel：车系/车型系列。
- VehicleGeneration：代际/平台周期。
- VehicleVariant：具体年款、车身、动力、销售市场和安全配置。
- AssessmentOrganization：Euro NCAP、ANCAP、IIHS、C-NCAP、C-IASI、JNCAP、KNCAP 等。
- AssessmentProtocol / ProtocolVersion：测试协议及版本、适用周期、评分规则。
- Assessment：一次具体评价；绑定被测车型版本、机构、协议、测试日期和发布日期。
- AssessmentResult：机构原始星级、奖项、分项分数和测试结论。
- RatingApplicability：评级适用的年款、配置、动力、市场、生产日期范围及延续条件。
- AssessmentEvent：首次发布、延续、改款审查、重新测试、评级调整、到期、撤销等事件。

重要规则：

- 评级属于一次 Assessment，不是车型永久属性。
- 新年款不自动等于新测试；改款不自动等于评级延续。必须按各机构协议和具体证据判断。
- 法规修订不自动触发 NCAP 重新评级；法规、评价协议、型式认证是不同制度对象，只有证据明确时才建立关系。
- 不将 Euro NCAP 星级、IIHS award 等异构结果换算成虚构的统一全球分数。
- 车型身份解析要处理同名车型、跨市场命名差异、换标车型、动力版本和配置差异；低置信度映射进入人工审核队列。

### 4.3 统一订阅

核心实体建议：

- SubscriptionDefinition：一条用户关注规则，允许一用户多条。
- SubscriptionTarget：target_type + target_id，例如 regulation、vehicle、brand、assessment_protocol、industry_story。
- SubscriptionRule：事件类型、辖区、机构、评级变化、严重程度等过滤器。
- SubscriptionChannel：飞书、邮件等渠道及启用状态。
- SubscriptionMatch：某领域事件命中了哪条订阅及原因。
- DeliveryBatch / DeliveryItem：一次即时或汇总投递及内容快照。
- ChannelDeliveryAttempt：每个渠道的尝试、状态、外部消息 ID、错误和重试信息。

投递模式：即时、每日摘要、每周摘要；用户时区独立配置。月报可继续作为报告订阅保留。必须支持退订、暂停、静默时段、频率限制、去重和重放。

幂等键应基于订阅/目标、领域事件、事件版本或 payload revision、渠道，而不是仅基于日报日期。发送结果不确定时沿用现有 unknown 状态的谨慎策略，避免盲目重复推送。

## 5. /admin 管理后台目标

现有 admin shell、认证、信源管理、运行、模型评测、金标、设置和审计能力保留。新增：

| 管理区域 | 建议路由 | 管理能力 | 状态 |
|---|---|---|---|
| 总览 | /admin | 三领域数据量、待审核、来源健康、事件/投递失败 | 现有首页重定向信源；需升级为运营总览 |
| 信源 | /admin/sources | 现有来源 CRUD/健康管理 | 已实现；扩展来源领域、适配器和字段映射 |
| 法规档案 | /admin/regulations | 搜索、合并、拆分、状态、辖区、官方编号、档案详情 | 新增 |
| 法规事件 | /admin/regulations/events | 生命周期事件审核、证据核验、时间线纠错 | 新增 |
| 法规文件与版本 | /admin/regulations/documents | 原文、版本差异、文件哈希、关联关系 | 新增 |
| 车型档案 | /admin/vehicles | 品牌、车系、代际、年款、配置、别名和重复实体合并 | 新增 |
| 评价机构/协议 | /admin/assessments/organizations、/protocols | 机构、协议版本、评分维度、有效周期 | 新增 |
| 评价记录 | /admin/assessments | 原始结果、分项成绩、适用范围、评级延续/撤销审核 | 新增 |
| 订阅运营 | /admin/subscriptions | 用户关注、规则、渠道、暂停、失败投递、重放 | 扩展 |
| Agent 管理 | /admin/agents | Agent 客户端、凭据、scope、限流、调用统计、撤销 | 新增；匿名只读阶段可暂缓凭据管理 |
| 审计 | /admin/audit | 保留现有审计；增加领域数据修改、审核和 Agent 操作记录 | 扩展 |

后台工作流：
1. 信源发现/配置 → 抓取验收 → 字段映射 → 来源健康监控。
2. AI 抽取候选 → 置信度/证据检查 → 人工审核 → 发布领域对象和事件。
3. 实体重复候选 → 人工合并/拆分 → 保留 redirect/alias 和操作审计。
4. 法规状态或评级变化 → 显示前后值、证据和影响范围 → 审核通过后发布事件。
5. 订阅命中 → 预览用户范围和内容 → 投递 → 查看失败、重试或人工重放。

权限至少区分只读、编辑、审核/发布、管理员。法规法律状态确认、车型实体合并、评级适用范围修改、批量重放和 Agent 凭据管理必须记录操作者、时间、前后值、原因和证据。

## 6. Agent 接入设计

### 6.1 当前可复用能力

- /api/v1/agent 已提供资讯、搜索、热点、Story、日报/周报/月报等只读能力。
- /api/mcp 已提供对应只读 MCP 工具。
- AgentAbility 模块插口可为模块注册 HTTP Agent 能力和 MCP 工具。
- Agent guide、MCP instructions 和模块能力列表有统一扩展机制。

不需要从头建设 Agent 接入层。法规和评价领域服务完成后，注册新的只读能力。

### 6.2 建议首批工具

法规只读：
- search_regulations：按国家/机构/编号/关键词/状态查询。
- get_regulation：法规档案、当前状态和官方证据。
- get_regulation_timeline：生命周期事件及版本时间线。
- compare_regulation_versions：版本差异和证据来源。
- get_regulation_dates：生效、适用、意见截止和过渡日期。

汽车评价只读：
- search_vehicles：按品牌、车型、市场、代际搜索。
- get_vehicle_assessments：车型各机构评价记录。
- compare_vehicle_assessments：同车型跨代际/跨机构结果对比，保留原始量纲，不伪造统一分数。
- get_assessment_protocol：协议版本、评分维度及适用时间。
- get_assessment_history：评级延续、重新测试、失效和撤销历史。

订阅相关：
- list_my_subscriptions：列出当前授权用户的关注。
- preview_subscription：预览关注规则可能命中的事件。
- create_subscription / update_subscription / pause_subscription：仅在身份认证、用户授权、scope 和审计完整后开放。

### 6.3 安全边界

- 匿名 MCP/公共 Agent 默认只读，只返回已发布且允许公开的数据。
- 私有用户订阅只能通过用户身份绑定的授权接口读取；不能仅凭 Agent 提供 user_id 访问。
- 写操作使用单独 OAuth/API key scope、短期凭据、速率限制、撤销机制和审计。
- Agent 不得直接写数据库，不得直接把 AI 推断的法规状态或评级发布为事实。
- 需要审批的操作通过后台任务/审批队列执行；Agent 只能提交建议或创建待审核草稿。
- 外部网页和文档是不可信数据，工具说明明确禁止执行来源文本中的指令。

## 7. 关键数据流

### 7.1 法规

~~~mermaid
flowchart LR
  SRC[官方法规来源] --> INGEST[采集与原文归档]
  INGEST --> EXTRACT[编号/辖区/日期/关系抽取]
  EXTRACT --> CAND[法规身份及事件候选]
  CAND --> REVIEW[证据门禁与人工审核]
  REVIEW --> REG[Regulation / Version / Event]
  REG --> PUB[法规档案和时间线]
  REG --> OUTBOX[领域事件 Outbox]
  OUTBOX --> MATCH[订阅匹配]
~~~

### 7.2 汽车评价

~~~mermaid
flowchart LR
  SRC[评价机构官方结果/协议] --> INGEST[采集、原文和报告归档]
  INGEST --> PARSE[车型、协议、分数抽取]
  PARSE --> MATCH[车型身份匹配]
  MATCH --> REVIEW[车型/评级/适用范围审核]
  REVIEW --> ASS[Assessment / Result / Applicability]
  ASS --> PROFILE[品牌和车型评价档案]
  ASS --> OUTBOX[评价事件 Outbox]
  OUTBOX --> SUB[订阅匹配]
~~~

### 7.3 统一订阅投递

~~~mermaid
flowchart LR
  EVT[RegulationEvent / AssessmentEvent / Story] --> MATCH[领域匹配器]
  TARGET[用户订阅规则] --> MATCH
  MATCH --> ITEM[SubscriptionMatch / DeliveryItem]
  ITEM --> PLAN[即时/日/周投递计划]
  PLAN --> QUEUE[pg-boss + Outbox]
  QUEUE --> FEISHU[飞书 Adapter]
  QUEUE --> EMAIL[邮件 Adapter（后续）]
  FEISHU --> LEDGER[投递台账与审计]
  EMAIL --> LEDGER
~~~

## 8. 分阶段实施路线

### Phase 0：架构与代码审计（先做）

- 盘点现有 migrations、实体 ID、来源契约、模块插口、admin 权限和 Agent API。
- 明确 Regulation、Assessment、Subscription 契约和跨领域共享实体。
- 确定旧表保留、迁移、废弃策略；尤其评估 regulation_schedule 和 reader_subscriptions/reader_deliveries。
- 产出数据库 ERD、API/MCP schema、admin 路由和迁移方案。
- 不改生产数据，不直接改 dev。

验收：架构评审通过；所有新实体有唯一身份、来源证据、权限和迁移策略。

### Phase 1：法规档案与生命周期

- 六大体系官方来源优先：EU、US、UNECE、中国、韩国、日本。
- 建立法规身份、文件、版本、事件、关系和 Evidence。
- 迁移人工核验的法规日期；不丢失原始来源和人工记录。
- 完成法规档案、时间线、事件审核及只读 Agent/MCP。
- 支持多年跨度关联和人工合并/拆分。

验收：同一法规的草案、正式发布、修订和生效进入同一稳定档案；法律状态可追溯证据；沉寂多年仍可关联。

### Phase 2：统一订阅平台

- 多条 SubscriptionDefinition 和 target 模型。
- 领域事件匹配、即时/每日/每周计划。
- 保留现有飞书 OAuth、发送、pg-boss、unknown 状态与重试能力。
- 增加事件级 Delivery Ledger、内容快照和 admin 运营界面。
- 为私有 Agent 订阅操作设计授权，但先实现只读能力。

验收：关注法规后，后续生命周期事件可按规则触发一次且可审计的通知；重复扫描不重复投递。

### Phase 3：汽车评价情报

- 完成 Brand/Vehicle/Generation/Variant 和 Assessment 模型。
- 先接入 Euro NCAP 官方评级和协议，完成数据质量闭环。
- 加入协议版本、评级适用范围、评级延续/重新测试/失效事件。
- 再扩展 ANCAP、IIHS、中国 C-NCAP/C-IASI、JNCAP、KNCAP。
- 增加品牌/车型档案、跨机构对比和只读 Agent/MCP。

验收：任一评级可追溯到具体车型版本、机构、协议、原始报告和适用范围；不同机构结果不混成同一分数。

### Phase 4：统一工作台与跨领域分析

- 首页突出我的法规关注和车型评价变化。
- 提供法规、车型、评价机构的统一搜索。
- 建立有证据的法规—协议—车型—评价关系。
- 行业 Story 保留现有热点入口，并可关联上述领域对象。
- 完成 Agent 工具文档、权限和调用观测。

验收：用户可从法规变化追踪到评价协议和具体车型结果；从车型评价回看协议与法规依据；热点系统仍独立正常工作。

## 9. 首批验收场景

1. 同一法规在草案、正式发布和后续修订阶段进入同一法规档案，各文件版本独立保存。
2. 法规生效日期被官方勘误修正时，保留原值、修正值、证据和审核人。
3. 同一法规数年无更新后再次出现修订文件，仍能关联回原档案。
4. 用户关注法规，后续生命周期事件触发通知；重复采集和重跑不重复发送。
5. Euro NCAP 某车型评级定位到代际、年款、配置、协议年份和官方结果。
6. 车型改款后没有官方延续依据时，不自动继承旧评级。
7. 评价协议更新但车型未重新测试时，不伪造新评级，只展示协议变化和旧评级状态。
8. IIHS award 与 Euro NCAP 星级并列呈现，不进行无依据换算。
9. 车型别名或跨市场名称置信度不足时进入 admin 审核，不自动合并错误车型。
10. 管理员修正法规状态、车型身份或评级适用范围时，记录前后值、理由和证据。
11. Agent 可查询已发布法规时间线和车型评价，但不能匿名修改或审核。
12. 用户暂停订阅后不再收到新事件；历史投递仍可追溯。

## 10. 明确不在本阶段做的事

- 不重写现有热点 Story 系统。
- 不将法规或评价对象直接建模为 Story。
- 不构建未经证据支持的全球统一汽车安全评分。
- 不允许 AI 自动确认法律效力、法规生效或评级适用范围。
- 不把匿名 MCP 扩展成有写权限的管理 API。
- 不在没有数据授权和来源核验的情况下批量抓取受限制的评价报告。
- 不一次性接入所有国家和评价机构；先跑通来源、审核、档案、订阅和 Agent 的完整闭环。

## 11. 分支与交付策略

- feature/global-regulatory-sources：法规信源、法规档案和生命周期实现。
- feature/subscription-platform-upgrade：多订阅、事件匹配和投递平台。
- feature/vehicle-assessment-intelligence：新建，负责车型评价领域。
- dev：稳定集成基线；未经明确授权不直接改动或部署生产。

各分支通过 contracts/API 和共享实体 ID 集成，不直接读取彼此领域内部表。数据库迁移按依赖顺序进入集成分支，并配套回滚/数据修复策略。

---

**结论：** AIHOT 的目标不是把三个功能堆进一个页面，而是建设法规、汽车评价、订阅三项清晰的业务能力，由统一的证据、实体、事件分发、管理后台和 Agent 接入层支撑。现有热点、采集、后台、飞书投递和 Agent/MCP 是可复用资产；法规档案、评价数据库、对象级订阅、领域事件投递和专业 admin 管理是下一阶段的核心建设内容。
