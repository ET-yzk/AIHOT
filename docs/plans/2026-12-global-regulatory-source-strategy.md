# 全球汽车法规信源订阅与采集能力升级方案

- 状态：设计方案（待评审，尚未实施）
- 基线分支：`dev`
- 专有分支：`feature/global-regulatory-sources`
- 文档日期：2026-12-04
- 目标：将 AIHOT 现有汽车行业资讯信源体系扩展为可运营、可核验、可追踪版本的全球汽车法规信源网络。

## 1. 背景与现状

当前 `dev` 已有汽车行业分类、主题配置和约 28 个来源，配置入口主要在 `industry/sources.json`，筛选逻辑在 `industry/selection.ts`。已覆盖的来源包括工信部相关入口、Euro NCAP、C-NCAP、全国汽车标准化技术委员会、全国网络安全标准化技术委员会、工信部装备工业发展中心、中汽中心、交通运输部、中国汽车工业协会等。

现有采集以通用 RSS、网页列表和部分 API 为主。历史维护记录显示：
- 国家标准全文公开系统旧接口曾长期返回无新增数据，不能仅因接口仍可访问就视为健康；
- C-NCAP 旧 API 曾失效，当前已转为官网 Next.js 页面采集，需持续监测栏目 ID 和页面结构；
- 法规类内容仍主要进入通用资讯筛选流程，不能保证每一条官方法规事件都被法规专用逻辑识别。

本方案是在现有信源体系上扩展，不另建第二套资讯采集平台，不删除原有 28 个来源。实施前须以 `dev` 最新配置重新盘点并逐项核对来源状态。

## 2. 目标与非目标

### 2.1 目标
1. 建立统一、可扩展的全球法规信源目录。
2. 将官方法律数据库、主管机关公告、标准化机构文件库和行业辅助来源分级管理。
3. 支持 REST/JSON、RSS/Atom、网页列表、文件库/PDF 等不同采集器。
4. 形成法规文件唯一标识、内容指纹、版本链和变更事件。
5. 为每个信源提供健康度、解析质量和覆盖情况监控。
6. 将采集结果通过现有 AIHOT ingest 路径进入平台，避免平行建设资讯库。
7. 让官方法规事件不受热度分数或媒体转载量门槛限制。

### 2.2 非目标
- 本分支不负责重构用户订阅、飞书推送或邮件渠道；这些由 `feature/subscription-platform-upgrade` 负责。
- 不把所有政府公告都自动判定为已生效法律。
- 不将召回、缺陷调查、投诉等安全情报混为法规。
- 不承诺所有司法辖区均有免费、稳定、无授权限制的全文 API；须逐项核查开放许可、速率限制、认证要求和再分发条件。

## 3. 设计原则

1. **Official-first**：法规原文和法律状态以主管机关/官方数据库为准。
2. **Evidence-preserving**：保留原始 URL、原始文件、抓取时间、语言、文件编号和内容哈希。
3. **Event-oriented**：法规发布、修订、勘误、征求意见、通过、生效、废止等分别建模。
4. **Version-aware**：同 URL 内容变化也必须识别，不能只按 URL 去重。
5. **Collector diversity**：按来源能力选择 API、RSS、网页和文件库采集器，不强行统一 RSS。
6. **No popularity gate for legal records**：经官方来源确认的法规文件可进入法规记录流程，不受普通资讯热度阈值限制。
7. **Fail visibly**：采集成功但零新增、解析失败、接口返回陈旧数据和真实无更新必须区分。

## 4. 信源分级与角色

### 4.1 信源等级
- S1：官方法律数据库、官方公报、正式法规/标准文件库。可作为法规事实主证据。
- S2：政府主管机构、法定标准化机构的正式公告。可发现事件，关键法律字段须链接或核对原文。
- S3：官方技术机构、NCAP、行业组织。用于技术规则、测试规程、解释和辅助发现。
- S4：媒体、咨询机构、行业网站。只作线索和背景，不单独确立法律状态。

### 4.2 regulatoryRole
建议枚举：
`legal_database`、`official_gazette`、`regulatory_notice`、`standards_catalog`、`standards_committee`、`working_document_repository`、`technical_guidance`、`safety_recall`、`industry_context`。

`sourceTier` 表示可信度/证据等级，`regulatoryRole` 表示来源职能，二者不能混为一个字段。

## 5. 全球信源目录与接入清单

优先级：P0 = 第一阶段核心法规来源；P1 = 主管机构公告补充；P2 = 技术/行业辅助。标记“现有”表示前次对 `dev` 配置的检查中发现相关入口；实施前仍需核对具体 source id、URL 和启用状态。新增项须先验证官方入口、API 文档、许可和技术限制。

### 5.1 中国大陆
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| 工业和信息化部 MIIT | 汽车产业政策、产品准入、公告、技术规范 | 现有 JSON/API + 官网列表 | P0 | 现有 |
| 工信部装备工业发展中心 | 汽车产品准入与技术管理公告 | 官网列表/详情页 | P0 | 现有 |
| 国家标准化管理委员会 SAC | 国家标准发布、修订、征求意见 | 官方列表/API + 文件解析 | P0 | 现有相关入口；旧接口需重验 |
| 全国汽车标准化技术委员会 TC114 | 汽车标准计划、制修订、征求意见 | 栏目列表/附件解析 | P0 | 现有 |
| 市场监管总局 SAMR | 强制性标准、产品质量监管、召回公告 | 官网列表/API | P0 | 待补齐/核验 |
| 交通运输部 MOT | 营运车辆、道路运输及车辆技术要求 | RSS/官网列表 | P1 | 现有 |
| 全国网络安全标准化技术委员会 | 网络安全、数据安全相关标准 | 官网列表/附件 | P0 | 现有 |
| 中国汽车技术研究中心 CATARC | 汽车法规标准信息、技术研究和解读 | 官网栏目 | P1 | 现有 |
| 中国汽车工业协会 CAAM | 行业政策动态和背景 | RSS/官网列表 | P2 | 现有 |
| C-NCAP | 评价规程、测试规则和结果 | 当前 Next.js 页面采集 | P2 | 现有，需结构监控 |

中国来源特别要求区分标准计划、征求意见稿、正式发布、实施和废止。国家标准全文公开系统旧接口历史上曾出现长期无新增的情况；不得直接重新启用，应通过官方公告、标准目录和文件库进行交叉验证。

### 5.2 欧盟
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| EUR-Lex / Cellar | EU 法规、指令、决定、官方公报和元数据 | Cellar REST、SPARQL、RSS（先验证接口条款） | P0 | 新增 |
| 欧盟委员会 DG GROW | 汽车工业、型式认证、市场准入 | RSS/官网列表 | P0 | 新增 |
| 欧盟委员会 DG MOVE | 交通、车辆安全、移动出行 | RSS/官网列表 | P0 | 新增 |
| 欧盟委员会相关技术法规公告 | 车辆安全、环保、排放、型式认证 | 官方公告列表 | P0 | 新增/细化 |
| Euro NCAP | 评价规程、测试协议和结果 | RSS/官网列表 | P2 | 现有 |

EUR-Lex 为欧盟法规主入口。采集时应按文件类型、主题、发布日期和 CELEX/ELI 等标识过滤；不能把整个法律数据库无差别导入。EUR-Lex 公告、委员会新闻和最终法规原文应分别记录。

### 5.3 UNECE / WP.29
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| WP.29 | 全球车辆技术法规协调及正式文件 | 文件库/会议文件列表 | P0 | 新增/增强 |
| GRVA | 自动驾驶、车辆控制、网络安全、软件更新 | 工作组文件库 | P0 | 新增/增强 |
| GRSP | 被动安全、碰撞安全 | 工作组文件库 | P0 | 新增/增强 |
| GRPE | 排放、能源和环境性能 | 工作组文件库 | P0 | 新增/增强 |
| GRE | 灯光及光信号 | 工作组文件库 | P1 | 新增/增强 |
| GRSG | 一般安全规定 | 工作组文件库 | P1 | 新增/增强 |
| GRBP | 噪声和轮胎 | 工作组文件库 | P1 | 新增/增强 |

追踪 UN Regulations、UN Global Technical Regulations、Amendments、Corrigenda、Working Documents、Informal Documents、议程和会议报告。会议提案/工作文件不等于已通过法规；必须保存文件类型、会议阶段、通过状态和正式发布依据。已有 CATARC 的 WP.29 相关信息可作为辅助来源，但应补充 UNECE 官方原始文件。

### 5.4 美国
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| NHTSA | FMVSS、规则制定、车辆安全法规 | API + 官方列表/详情 | P0 | 新增 |
| Federal Register | Proposed Rule、Final Rule、法规公告 | 官方 API/RSS | P0 | 新增 |
| NHTSA Rulemaking / Dockets | 提案、公众意见、规则制定过程 | 官方 docket 页面/API（核验可用接口） | P0 | 新增 |
| EPA | 汽车排放、温室气体、燃油经济性 | 官方列表/API | P1 | 新增 |
| NHTSA Recalls | 车辆、轮胎和设备召回 | 官方 API | P1 | 新增，独立事件类型 |
| NHTSA Investigations | 缺陷调查 | 官方 API | P1 | 新增，独立事件类型 |

必须区分 `regulation`、`proposed_rule`、`final_rule`、`recall`、`investigation`、`complaint`。召回和调查可进入汽车安全情报，但不得伪装成法规修订。

### 5.5 韩国
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| law.go.kr 国家法令信息中心 | 法律、总统令、部令、行政规则、修订历史 | 官方开放 API | P0 | 新增 |
| 国土交通部 MOLIT | 汽车管理、车辆安全、自动驾驶和交通政策 | RSS/官网列表 | P0 | 新增 |
| 国家技术标准院 KATS | KS 标准及技术标准公告 | 官方公告/目录 | P1 | 新增 |
| KATRI | 车辆安全测试和技术资料 | 官网栏目 | P2 | 新增 |
| 韩国 NCAP | 安全评价规程和测试结果 | 官网列表 | P2 | 新增 |

保留韩文原文、原始文件和官方编号；中文翻译是派生内容，不可替代原文。法律状态和实施日期必须从官方字段/原文核验。

### 5.6 日本
| 来源 | 内容范围 | 建议采集器 | 优先级 | 状态 |
|---|---|---|---|---|
| e-Gov 法令检索 | 法律、政令、省令、历史版本 | 法令 API v2（核验现行文档） | P0 | 新增 |
| 国土交通省 MLIT | 汽车安全、自动驾驶、车辆认证、交通政策 | RSS/官网列表 | P0 | 新增 |
| 经济产业省 METI | 电池、能源、产业和技术政策 | RSS/官网列表 | P1 | 新增 |
| JASIC | 日本汽车法规及国际法规信息 | 官网栏目 | P2 | 新增 |

保留日文原文、公布编号、修订历史和版本日期；按历史时点获取的能力构建法规版本记录。

### 5.7 原有 28 个来源的处理原则
- 逐项盘点原始 source id、URL、采集器、最近成功时间、最近新增时间和启用状态。
- 默认保留，不因本方案替换或批量删除。
- 失效源进入 `degraded` 或 `disabled_pending_review`，记录原因和替代来源。
- 新增官方来源应尽量与原来源建立 `supersedes` / `corroborates` 关系。
- 本文件列出的来源是需纳入的目标目录；若原配置中已有相同机构的不同栏目，应合并评估，避免重复采集。

## 6. 统一 Source Schema

在现有 `industry/sources.json` 及其 schema/validator 上扩展，不允许仅修改 JSON 而不更新运行时类型和校验。

建议字段：
```ts
type SourceTier = "S1" | "S2" | "S3" | "S4";
type CollectorType = "rss" | "atom" | "rest_api" | "web_list" | "document_repository";
type RegulatoryRole =
  | "legal_database" | "official_gazette" | "regulatory_notice"
  | "standards_catalog" | "standards_committee"
  | "working_document_repository" | "technical_guidance"
  | "safety_recall" | "industry_context";

interface RegulatorySourceConfig {
  id: string;
  name: string;
  region: "CN" | "EU" | "UNECE" | "US" | "KR" | "JP";
  authorityCode: string;
  sourceTier: SourceTier;
  regulatoryRole: RegulatoryRole;
  collectorType: CollectorType;
  endpointOrFeed: string;
  documentTypes: string[];
  domains: string[];
  updateIntervalMinutes: number;
  timezone?: string;
  languageCodes: string[];
  verificationRequired: boolean;
  enabled: boolean;
  rateLimit?: { requestsPerMinute?: number; concurrency?: number };
  notes?: string;
}
```

配置中不应保存密钥；API Key 应使用部署环境变量/secret。每个来源还需记录服务条款、许可、请求频率、robots/访问限制、数据再分发限制和责任人。

## 7. 采集器架构

建议抽象统一接口，适配现有 ingestion：
```ts
interface SourceCollector {
  validateConfig(config: RegulatorySourceConfig): Promise<ValidationResult>;
  collect(input: CollectInput): Promise<RawDocument[]>;
  healthCheck(config: RegulatorySourceConfig): Promise<SourceHealthResult>;
}
```

统一输出 `RawDocument`：
- sourceId
- sourceDocumentId
- officialDocumentNumber
- title
- canonicalUrl
- originalUrl
- publicationDate
- updatedAt
- language
- documentType
- mimeType
- rawMetadata
- contentLocation / rawContentHash
- discoveredAt

采集器分层：
1. API Collector：分页、时间窗口、游标和限流。
2. Feed Collector：RSS/Atom GUID、ETag、Last-Modified。
3. Web List Collector：分页、详情链接、DOM 结构版本和选择器健康。
4. Document Repository Collector：PDF/附件下载、文件类型校验、文本抽取和 OCR 回退。

采集器只负责发现和抓取，不负责最终法律结论。原始文档经统一规范化和法规事件识别后，使用现有 AIHOT ingest 接口入库。

## 8. 法规文档身份、去重与版本

建议将法规文件和法规事件分开。一个文件可以产生多个事件，一个事件也可能关联多个来源文件。

文件身份优先级：
1. 官方文档编号 + 发布机构/司法辖区；
2. 官方数据库稳定 ID（如 CELEX、e-Gov 法令 ID、NHTSA docket/规则标识等）；
3. 规范化 URL；
4. 标题 + 发布机构 + 日期作为弱匹配，不作为最终唯一依据。

建议字段：
- `source_document_id`
- `official_document_number`
- `document_version`
- `canonical_url`
- `content_sha256`
- `publication_date`
- `effective_date`
- `last_seen_at`
- `last_changed_at`
- `supersedes_document_id`
- `legal_status`
- `verification_status`

规则：
- 同 URL、不同 SHA256：生成版本变更，不覆盖旧文件。
- 同一官方编号、多个语言版本：关联为同一法规家族下的语言版本。
- 修订、勘误、合并文本和原始法规分别保存。
- URL 变化但文件指纹/官方编号一致时，尝试归并并保留历史 URL。
- 对弱匹配结果进入人工审核队列，不自动合并。

## 9. 法规事件分类和状态机

建议事件类型：
`published`、`proposed`、`consultation_opened`、`consultation_closed`、`adopted`、`amended`、`corrigendum`、`effective`、`implementation_deadline_changed`、`repealed`、`withdrawn`、`recalled`、`investigation_opened`、`investigation_closed`。

建议法律状态：
`draft`、`proposed`、`adopted_not_published`、`published_not_effective`、`effective`、`partially_effective`、`repealed`、`withdrawn`、`unknown`。

另设核验状态：
`unverified`、`machine_extracted`、`official_metadata_verified`、`human_verified`。

不得把事件类型和法律状态混为一个字段。例如，`amended` 是事件类型，修订后的法规可能仍处于 `published_not_effective` 状态。

## 10. 监控与质量指标

每次采集记录：
- lastAttemptAt / lastSuccessAt
- HTTP 状态、响应耗时、请求次数
- itemsDiscovered / itemsDownloaded / itemsParsed / itemsAccepted
- newDocuments / changedDocuments / duplicateDocuments
- latestPublicationDate / oldestPublicationDateSeen
- parserVersion / selectorVersion
- contentHashChanges
- errorCategory / errorMessage

健康状态：
- `healthy`：按预期采集和解析；
- `healthy_no_updates`：采集正常且确无新内容；
- `stale_suspected`：长期无新增或数据日期异常；
- `degraded`：部分页面/API/解析步骤失败；
- `failed`：无法完成采集；
- `disabled_pending_review`：待人工复核，不应计为健康。

监控规则应按来源更新规律配置，不能对低频来源使用统一的“24 小时无新增即告警”。

每周生成 Source Quality Report：可用率、解析率、新增率、重复率、日期覆盖、文件下载成功率、异常列表及待复核来源。

## 11. 与现有 AI 选择逻辑的关系

`industry/selection.ts` 中的普通资讯阈值和热度排序继续用于普通资讯。法规路径独立：
- S1 官方文件：进入法规候选处理，不受普通资讯 browseFloor/热度门槛拦截。
- S2 公告：经官方文件链接或元数据核验后进入正式法规事件；未核验的保留候选状态。
- S3/S4：仅作为发现线索或背景，需关联官方证据。
- AI 用于分类、抽取、翻译、摘要和影响分析，不可单独确认法律效力、生效日期或废止状态。
- `regulationWeight` 不能被视为法规入库开关；若未来接入，仅用于精选排序。

## 12. 安全、合规和运行约束

- 尊重 API 使用条款、许可、限流和数据再分发约束。
- 设置每源并发、超时、重试、退避和熔断。
- 对 PDF/Office 文件做 MIME、大小、压缩炸弹和恶意文件防护。
- 将原始内容视为不可信数据，不执行文档中的指令或脚本。
- 保留原文链接和版权/许可元数据。
- 不在日志中输出 API 密钥、认证头或个人信息。

## 13. 分阶段实施计划

### Phase 0：盘点与契约（预计 2–3 个工作日）
- [ ] 从最新 dev 导出全部 28 个 source 配置和 source schema。
- [ ] 核对每个 source 的实际 endpoint、采集器、状态和最后成功时间。
- [ ] 为目标信源建立 source inventory，标注官方入口、文档、许可、认证、限流、语言和优先级。
- [ ] 定义 Source Schema、Collector interface 和 RawDocument contract。
- [ ] 验证现有 ingestion 接口和测试夹具。

验收：现有来源无静默丢失；所有新增来源有官方入口证据或明确标记待验证；schema 变更有单测。

### Phase 1：Source Registry 与健康度（预计 3–5 个工作日）
- [ ] 扩展类型、schema、配置校验和管理输出。
- [ ] 增加统一采集运行记录和 health 状态。
- [ ] 增加 RSS/API/Web List 基础采集器的可观测性。
- [ ] 为 C-NCAP 页面结构和中国标准接口建立专门健康检查。
- [ ] 增加每周信源质量报告。

验收：每个来源可查采集状态；成功但无新增与失败可区分；schema 向后兼容原有配置。

### Phase 2：P0 核心法规源（预计 1–2 周）
- [ ] EUR-Lex/Cellar。
- [ ] UNECE WP.29 文件库及 GRVA/GRSP/GRPE。
- [ ] NHTSA 与 Federal Register。
- [ ] 中国 MIIT/SAMR/SAC/TC114 官方入口补齐和交叉核验。
- [ ] 每个采集器建立 fixture、分页、限流、重试和回归测试。

验收：每个 P0 来源至少能发现、下载/读取、规范化并推送一组测试文档；有来源级采集指标和官方原文链接。

### Phase 3：韩国与日本 P0（预计 1 周）
- [ ] law.go.kr 官方 API。
- [ ] e-Gov 法令 API v2。
- [ ] MOLIT、MLIT 官方公告入口。
- [ ] 原文语言、编码、时区和日期解析测试。

验收：保留韩文/日文原文和官方 ID，翻译内容与原文分离。

### Phase 4：文件版本与事件识别（预计 1–2 周）
- [ ] 文件哈希、版本表和关联关系。
- [ ] 法规事件类型/法律状态/核验状态。
- [ ] 修订、勘误、替代、废止关联。
- [ ] 人工核验队列和事件审计记录。
- [ ] 法规事件通过现有 ingest 路径入库。

验收：同 URL 内容变化可产生新版本；同一法规多来源可关联；未核验字段不会被标为确定事实。

### Phase 5：P1/P2 扩展与运营（持续）
- [ ] DG GROW/DG MOVE、EPA、KATS、METI。
- [ ] KATRI、JASIC、NCAP 和行业组织辅助来源。
- [ ] 监控覆盖、成本、配额和采集器升级。
- [ ] 来源停用/替换流程和运营手册。

## 14. 测试策略

- 单元测试：URL 规范化、日期/时区解析、文件指纹、文档身份、事件分类。
- 合约测试：每种 Collector 的 RawDocument 输出符合契约。
- Fixture 测试：保存脱敏的官方 API 响应、RSS 和 HTML/PDF 样本。
- 回归测试：原有 28 个来源配置仍可解析。
- 故障测试：429、5xx、超时、分页断点、HTML 结构变化、PDF 损坏、同 URL 文件变化。
- 幂等测试：重复抓取不重复创建文件/事件。
- 安全测试：恶意 HTML/PDF 内容不执行；日志不泄露 secret。

## 15. 风险与待决策事项

1. 各官方 API 的具体授权、认证、配额、再分发条款需实施前核查。
2. UNECE 文件库可能存在不同文件类型和会话页面，需要通过样本验证采集可行性。
3. 中国标准全文公开系统接口历史稳定性不足，需要多源交叉发现。
4. 部分法规的合并文本、语言版本和实施条款复杂，需要人工核验能力。
5. 大量 PDF 下载和 OCR 会带来存储、算力和运行成本，需要设置限额和按需处理。
6. 目标来源清单是机构级范围，不意味着每个机构只有一个 feed；应在 Phase 0 按栏目拆成实际 source records。

## 16. 完成定义（Definition of Done）

- 原有 28 个来源已盘点并保留或有明确迁移记录。
- P0 来源均有可运行采集器、监控和测试；不可用项有阻塞说明，不伪报已接入。
- Source Schema、Collector contract 和法规事件模型通过类型与测试验证。
- 原始文件、官方 ID、URL、内容哈希和版本链可追溯。
- 法律状态有证据来源和核验状态。
- 官方法规事件不受普通资讯热度过滤。
- 采集失败、解析失败、陈旧数据和正常无更新可区分。
- 文档、配置和代码实现保持一致。

## 附录 A：官方入口核验清单

以下为实施前需核验的官方入口类型，不在设计阶段臆造具体 endpoint：
- EUR-Lex / Cellar REST、SPARQL、RSS 文档与访问条款；
- UNECE WP.29 和各 GR 工作组正式文件页面；
- NHTSA API、Rulemaking/Dockets 和 Federal Register API；
- law.go.kr Open API 目录与认证/配额说明；
- e-Gov 法令 API v2 文档；
- MIIT、SAMR、SAC、TC114、MOLIT、MLIT 等官方公告栏目；
- EPA、KATS、METI 等相关官方法规/标准栏目。

## 附录 B：关联工作

法规信源采集和法规事件模型由本分支负责。用户订阅配置、多订阅管理、推送聚合、飞书卡片、邮件渠道、投递重试与投递历史由 `feature/subscription-platform-upgrade` 负责。两分支通过稳定的法规事件和统一 ingest 契约集成。


## 附录 C：接入用户自建 RSSHub 实例（ET-yzk/RSSHub）

### C.1 定位与边界

用户已提供自建 RSSHub 代码仓库 `ET-yzk/RSSHub` 和部署实例 `https://rss-hub-kappa-ebon.vercel.app/`。RSSHub 纳入本方案，作为法规信源的**Feed 发现与抓取适配层**，不是法规权威性等级，也不是法规事实数据库。

- RSSHub 可以将支持路由的网页栏目或第三方平台转换为 RSS/Atom，降低 AIHOT 为每个栏目编写网页解析器的成本。
- Source 的 `sourceTier` 仍由原始发布机构决定。例如，RSSHub 输出的 EUR-Lex 官方法规 feed 仍可归属 S1；RSSHub 输出的行业媒体 feed 仍是 S4。不能因为经过自建 RSSHub 就提高来源可信度。
- AIHOT 应保存原始发布机构、原始页面 URL、RSSHub feed URL、采集时间和原始条目元数据；最终法律状态仍须回到官方文件/元数据核验。
- 订阅平台分支不直接访问 RSSHub；它只消费 AIHOT 规范化后的资讯和 RegulationEvent。

### C.2 本轮仓库检查结果与限制

本轮已检查 ET-yzk/RSSHub 仓库、上游比较、工作流和主要法规相关路由：

- ET-yzk/RSSHub 是 DIYgod/RSSHub 的 Fork，默认分支为 master。
- 当前 Fork HEAD 为 f4e6c4d149f0dcebdec4ee7b2d881e58abd88f79，与上游 DIYgod/RSSHub:master 比较为 identical；本轮检查时不存在落后或本地超前提交。
- .github/workflows/sync-fork.yml 已存在且 GitHub Actions 状态为 active；工作流每日定时运行，并支持 workflow_dispatch。它优先使用 SYNC_TOKEN，否则回退到 GITHUB_TOKEN。未读取仓库 Secret，故不能确认 SYNC_TOKEN 是否已配置；缺少该 Secret 时，普通同步可用默认令牌，但上游若更新 .github/workflows/ 下文件，可能因权限不足而失败。
- 仓库沿用上游 vercel.json 与 vercel-build 构建配置，没有发现为 AIHOT 专门添加的 Vercel 部署配置。
- 当前可识别的汽车/交通相关路由包括汽车召回网 /qiche365/recall/:channel、工信部政策文件 /gov/miit/zcwj、工信部文件公示 /gov/miit/wjgs、交通运输部栏目 /gov/mot/:category。另有 CAAC 公众留言等交通领域信息路由。
- 对路由目录按 NHTSA、EUR-Lex、UNECE、Federal Register、MLIT、MOLIT 等机构/关键词检索，未发现对应的专用法规路由；当前 Fork 与上游一致，也没有独立于上游的汽车法规自定义路由。

部署实例 https://rss-hub-kappa-ebon.vercel.app/ 的根路径和候选 Feed 路径在本轮检查环境中无法完成 DNS/HTTP 访问，因此不能据此判断实例在线或离线，也不能确认 Vercel 实际部署的 commit、环境变量、Access Key、缓存配置和 Feed 响应。需要从可正常访问的网络或 Vercel 项目部署记录补验。

结论：Fork 的上游同步链路和代码版本目前正常；主要缺口不是 RSSHub 核心配置，而是实例运行状态尚未完成外部验证，以及 RSSHub 现有汽车法规路由覆盖范围不足。

### C.3 复用 AIHOT 现有 RSS Collector

检查 AIHOT 当前 main 分支后，确认已有通用 RSS/Atom/RDF 采集能力，不需要为 RSSHub 新增独立的 collectorType: rsshub 或新的 SourceRow.kind：

- SourceRow.kind 已支持 rss。
- config-keys.ts 已允许 RSS 信源使用 feedUrl、summaryIsBody、分类过滤、发布日期时区等字段，并会拒绝未知配置键。
- sources/rss.ts 已解析 RSS 2.0、Atom 和 RDF，保留 GUID/Atom ID、原始链接、作者、发布日期、摘要与媒体，并使用条件请求验证器处理未修改的 Feed。
- 因此 RSSHub 的输出只需登记为普通 RSS 来源，最小配置是 kind=rss 且 config.feedUrl 指向已验证的 RSSHub Feed URL。路由未实际验证前，不要将占位 URL 启用。

RSSHub 只是 Feed 生成端，AIHOT 继续使用现有 RSS Collector、去重、内容读取和入库链路。

需要记录的 rsshubInstanceId、路由路径、上游机构、原始栏目 URL、最后验证时间和替代来源等信息，应放入信源登记/来源元数据层；不要未经 schema 扩展就塞入 RSS config，否则会被当前 unsupportedConfig 校验拒绝。若后续确需在数据库中一等化管理这些字段，再单独设计兼容迁移。

RSSHub 的 Access Key 不应写入 Git、普通来源 JSON 或日志。若实例启用了访问控制，应通过 AIHOT 的 secret 管理能力注入请求凭据；在当前配置契约尚未支持安全凭据引用前，不要把带明文 key 的 URL 存入可导出配置。

### C.4 信源接入决策顺序

每个法规栏目按以下优先顺序选择采集方式：

1. **官方 API / 官方结构化数据优先**：如 EUR-Lex/Cellar、NHTSA、Federal Register、law.go.kr、e-Gov 等，优先由 AIHOT 原生 Collector 直连，以保留完整字段、分页游标、官方 ID 和更新时间。
2. **官方 RSS/Atom 次之**：若官方已提供稳定 Feed，直接订阅，不必绕经 RSSHub。
3. **RSSHub 适配**：官方无 API/Feed、RSSHub 已有稳定路由且路由抓取对象确为官方栏目时，使用自建实例。
4. **AIHOT 专用 Web/PDF Collector**：RSSHub 无路由、路由不稳定、或需要抓取法规正文/附件/历史版本时，使用专用采集器。RSSHub Feed 只作为发现入口时，也必须沿原文链接回抓正式文件。

RSSHub 路由目录应记录 route path、上游站点、栏目、地区、语言、路由维护状态、最近验证时间、实际 Feed URL 模板、预期更新频率和替代采集方案。每条路由必须经过样本验证后才能启用。

### C.5 Feed 解析、幂等与法规回查

- 保存 RSS/Atom 原始条目的 `guid/id`、`link`、`title`、`published`、`updated`、摘要、作者及原始 XML/JSON（按存储策略）。
- 幂等键优先使用 `source_id + upstream_guid`；缺少 GUID 时使用规范化原文 URL，不能只用标题。
- RSSHub Feed 的发布日期可能来自上游页面，也可能是路由解析结果；保留原始值并标记日期字段来源，不能将抓取时间当作发布日期。
- 对命中法规主题的条目，跟随原始官方链接抓取详情、附件和 PDF；计算 SHA-256，建立文档身份与版本记录。
- 若 RSSHub Feed 只提供摘要或遗漏官方编号、生效日期、修订状态，事件保持候选/待核验，不得仅依赖摘要形成确定法律结论。
- 同一栏目若官方 API 与 RSSHub 同时采集，需配置主备关系和跨源去重，不得重复生成法规事件。

### C.6 缓存、时效和运行监控

RSSHub 的缓存有助于减少上游请求，但缓存也可能使法规公告的发现时间晚于原站。对 P0 高优先级法规源：
- 优先走官方 API；若只能走 RSSHub，设置较短但尊重上游限制的轮询周期，并定期直接抽查官方栏目。
- 记录 `feed_published_at`、`feed_updated_at`、`fetched_at`、`upstream_document_date`，监控发现延迟。
- 监控实例可用率、HTTP 状态、响应时间、Feed XML/Atom 解析成功率、条目数、最新条目时间、连续无新增时长、路由异常和原文链接可达率。
- 区分 RSSHub 实例故障、单条 route 故障、上游站点改版、正常无新增和缓存陈旧；不要把这些情况统一标成“信源无更新”。
- 实例/路由升级后运行回归样本，避免上游 RSSHub 更新导致已有路由结构变化而静默丢失数据。

### C.7 实施任务与验收补充

在 Phase 0–1 增加：
- [ ] 确认 `ET-yzk/RSSHub` 的 upstream、当前 commit、上游同步 workflow 和 Vercel 部署 commit。
- [ ] 从实际部署实例读取路由目录/健康状态；整理汽车法规相关路由清单，逐条验证是否指向官方上游栏目。
- [ ] 登记 RSSHub 实例及密钥引用；核对 Access Key、限流、缓存、超时和 Vercel 部署限制。
- [ ] 将已验证的 RSSHub Feed URL 登记为普通 kind=rss 信源，复用现有 RSS/Atom 解析、幂等和采集运行记录；不要重复实现 RSSHub 专用 Collector。
- [ ] 为每个 RSSHub 路由建立样本 fixture、原文链接回查和路由健康检查。
- [ ] 对 P0 官方来源建立 API 优先或原站定期复核策略。

验收标准：
- AIHOT 能区分 RSSHub 实例健康与具体路由健康；
- 每个 RSSHub 条目都可追溯至原始发布机构和原文链接；
- 同一官方文档通过 API、原生 Feed 和 RSSHub 多路发现时不会重复入库；
- RSSHub 缓存或路由故障不会被误判为官方机构长期无更新；
- 未经官方原文/元数据核验的法律状态保持未核验；
- 实例凭据不进入仓库、日志和用户可见链接。
