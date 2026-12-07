# 全球汽车法规生命周期追踪系统：详细实施计划

- 状态：实施设计（待评审；本文件不代表代码已实施或线上已启用）
- 目标分支：`feature/global-regulatory-sources`
- 基线：本分支现有法规信源策略、`industry/sources.json` 与现有 AIHOT TypeScript monorepo
- 优先司法辖区：欧盟（EU）、美国（US）、UNECE/WP.29、中国（CN）、韩国（KR）、日本（JP）
- 文档日期：2026-12-07
- 核心目标：把“法规相关新闻/公告列表”升级为“以法规为中心、可追溯版本与法律状态的持续事件流”。

> 本计划只定义设计、实施顺序、数据契约和验收标准。实施阶段必须先核对 `dev` 最新代码、数据库迁移、API 契约和运行时行为。不得将配置中 `enabled: true` 等同于线上已成功采集；每个来源均须有真实试抓证据。

## 1. 产品目标与明确边界

### 1.1 用户最终应看到什么

一项法规不再以若干互不相关的资讯卡片出现，而应形成一个持续更新的法规档案（Regulation Dossier），至少展示：

- 法规身份：司法辖区、发布机构、官方编号、正式名称、常用简称、主题与适用对象。
- 生命周期时间线：立项/提案、草案、征求意见、意见截止、通过/采纳、正式公布、修订/勘误、生效、过渡期、适用日期、废止/替代。
- 文件版本：每个正式文件的原文、语言、版本标识、发布日期、修订关系、内容哈希及历史版本。
- 法律状态：当前状态、状态生效日期、证据出处、核验等级与最后核验时间。
- 跨体系关系：例如 UNECE UN Regulation 与 EU 法规引用/采纳关系、美国联邦规则与 NHTSA docket 关系、中国/韩国/日本对相应技术要求的本地化实施。
- 变化摘要：与上一版本相比修改了什么、影响哪些条款/车辆类别/系统、何时开始适用。
- 证据链：每一项重要事实均可点击回到官方文件或官方元数据。

### 1.2 不做什么

- 不把媒体文章、RSS 摘要或 AI 推断作为法律状态的最终证据。
- 不把 UNECE 工作组讨论稿、提案、会议议程等误判为已通过或已生效法规。
- 不将召回、缺陷调查、事故报告、NCAP 测试规程混为法规事件；它们可以关联法规档案，但保留独立事件类型。
- 不试图在首期覆盖六个体系内所有法律主题；首期限定汽车整车、零部件、车辆安全、型式认证、排放/能耗、网络安全/软件更新、自动驾驶、电动汽车/动力电池及相关标准。
- 不承诺所有官方站点都有稳定免费 API；授权、许可、配额、再分发和访问限制必须逐源核验。

## 2. 设计决策（必须遵守）

1. **Regulation-first，而非 Article-first**：法规档案是主聚合实体；文章/网页只是发现入口或证据材料。
2. **Document 与 Event 分离**：文件是证据载体，事件是法规生命周期中的一次变化；一份文件可触发多个事件，一个事件可由多份文件共同证明。
3. **版本不可覆盖**：任何已保存的原始文件都不可原位更新；新内容生成新版本，保留历史快照与哈希。
4. **司法辖区语义独立**：统一事件框架，但不强行把六个体系的程序阶段映射成同一套法律术语；保留原始阶段与标准化阶段两套字段。
5. **官方证据优先级**：S1 官方法律数据库/公报/正式法规文本；S2 主管机构正式公告/官方 docket；S3 官方技术机构/标准组织；S4 媒体与行业来源。等级由原始发布机构决定，经过 RSSHub 不改变等级。
6. **AI 只辅助，不裁决**：AI 可做分类、实体抽取、翻译、摘要、差异解释和候选关联；法律效力、生效日、适用范围、废止关系必须由官方字段/文本证据确认，低置信度进入人工核验。
7. **原始语言为准**：保留原文与原始字符编码；翻译是衍生字段，永不替换原文。
8. **幂等且可审计**：重复发现不能重复建档；人工合并/拆分/更正均须有操作者、时间、前后值和理由。
9. **不另建第二套资讯采集平台**：复用现有 source registry、各类 collector、ingest 路径、PostgreSQL 和后台信源管理能力；新增法规领域模型和工作流。
10. **法律事件不受热度过滤**：法规候选与确认事件走法规专用入库通道，不由普通资讯评分、热度或多源转载门槛决定是否保存。

## 3. 六大体系：官方信源接入矩阵

下列是机构/数据产品级优先清单，不代表已逐条完成线上验证。Phase 0 必须登记具体 endpoint、字段、认证、许可、速率、分页、增量机制、历史覆盖和样本响应。

### 3.1 欧盟 EU

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | EUR-Lex / Official Journal / Cellar | 法规、指令、决定、修订/合并文本、官方公报 | Cellar REST/元数据；EUR-Lex webservice（注册后）；预定义 RSS；必要时网页/文档 | 法律文件主证据、CELEX/ELI 身份、OJ 公布信息 |
| P0 | EUR-Lex ELI / ELI-DL / ELI-Impact 元数据 | 正式法规、草案标识、法规影响关系 | ELI URI/元数据与关联文档 | 连接草案、正式法案及修改影响 |
| P0 | 欧委会 DG GROW | 车辆型式认证、市场监管、汽车产业法规实施 | 官方 RSS/栏目列表；跟随原文回 EUR-Lex | 发现委员会执行文件、指南与政策动作 |
| P1 | DG MOVE | 道路交通、车辆与移动出行相关政策 | 官方 RSS/栏目列表 | 补充政策及提案线索 |
| P1 | 欧委会法规提案/咨询入口 | 立法倡议、公众咨询、影响评估 | 官方提案/咨询页面 | 追踪正式立法前阶段 |
| P1 | EU OJ L/C | 正式法规公布与相关通知 | 官方公报 Feed/Cellar 查询 | 作为发布时点交叉校验 |

实施注意：
- EUR-Lex 自定义 RSS alert 需要注册登录；不能伪造用户专属 Feed。先使用公开预定义 RSS 和 Cellar/ELI 可用数据。
- CELEX、ELI、OJ 引用应作为 EU 文档身份关键字段。合并文本（consolidated text）是便于阅读的整合版本，须同时关联原始法规及后续 amendment/corrigendum，不能将整合文本误作新法规。
- ELI- DL 与 ELI-Impact 可作为关系建模参考，但是否能直接获得结构化数据需用样本验证。
- 区分委员会提案、理事会/议会通过、Official Journal 公布和生效日期。

### 3.2 美国 US

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | Federal Register API | Proposed Rule、Final Rule、Notice、Correction | 官方 API（增量按发布日期/机构/主题查询） | 联邦规则正式公布证据 |
| P0 | NHTSA Rulemaking / Dockets / Regulations | FMVSS、规则提案、最终规则、解释文件 | NHTSA 官方页面/API；docket 关联 | 车辆安全规则的机构和程序上下文 |
| P0 | Regulations.gov | Docket、提案、公众意见与附件 | 官方 API（核验 API key/配额/条款） | 提案、意见期与程序状态 |
| P1 | eCFR / GovInfo | 49 CFR 及相关法规的现行/历史文本 | 官方 API/批量数据 | 编纂法规的当前文本及版本核验 |
| P1 | EPA | 排放、温室气体、燃油经济性与相关车辆规则 | 官方规则页面/API + Federal Register 关联 | 环境法规证据 |
| P1 | NHTSA Recalls / Investigations | 召回、缺陷调查、缺陷投诉 | 官方 API | 安全情报，独立于法规事件 |

实施注意：
- 以 Federal Register 文件 ID、agency、document number、RIN（如有）、docket ID 和 CFR citation 建立关联；不能仅靠标题。
- Proposed Rule、Final Rule、Interim Final Rule、Notice、Correction 等原始文件类型必须保留。
- 规则公布日、effective date、compliance date、comment due date 是不同字段，不得混用。
- 召回和调查作为 SafetyCase/SafetyEvent，允许关联相关 FMVSS/法规条款，但不得变成 amended/effective 事件。

### 3.3 UNECE / WP.29

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | WP.29 正式文件与会议页 | 议程、正式工作文件、会议报告、通过结果 | UNECE 官方文档库/会议页 | 全球法规协调流程主入口 |
| P0 | TRANS/WP.29/343 状态文件及更新 | 1958 Agreement 下 UN Regulations、缔约方适用状态、修订及生效情况 | 官方 PDF/表格解析 + 快照比较 | UN Regulation 状态与生效核验 |
| P0 | UN Regulations / UN GTRs / UN Rules 正式文本 | 原始法规、修订系列、Supplement、Revision、Corrigendum | 官方法规文件页/ODS 文档 | 法规原文和版本链 |
| P0 | GRVA / GRSP / GRPE | 自动驾驶/车辆控制/网络安全软件更新、被动安全、排放能耗 | 工作组正式文件库 | 主题级提案、讨论、建议与文件进展 |
| P1 | GRE / GRSG / GRBP | 灯光、一般安全、噪声/轮胎 | 工作组文件库 | 扩展技术主题覆盖 |
| P1 | 1958/1997/1998 Agreements | 型式认证、定期检验、全球技术法规框架 | 官方协议文本和状态文档 | 解释适用范围和缔约方关系 |

实施注意：
- 文件号如 ECE/TRANS/WP.29/… 是重要身份字段。另存文件类别（official working document、informal document、session report、adopted proposal 等）。
- WP.29 通常每年三次会议；工作组提案经过相关 GR 和 WP.29/AC.1 程序，不同文件阶段不得混同。
- 对 UN Regulation 必须分别处理 Revision、Amendment/Supplement、Corrigendum。UNECE FAQ 明确指出，理解现行条文需综合 Revision 与后续 Corrigenda/Amendments；生效日期需依据正式文件首页及 TRANS/WP.29/343 状态信息。
- “被 WP.29 采纳”与“根据协定对缔约方生效”不是同一时间点；必须按协定和 Depositary Notification 证据建模。
- 1998 Agreement 下 UN GTR 的程序和适用方式不同于 1958 Agreement 下 UN Regulations，不能共用单一的“批准/生效”推断。

### 3.4 中国 CN

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | 工信部 MIIT（装备工业一司、政策文件、公告） | 汽车产品准入、公告、产业政策、技术规范 | 已有 JSON/API、官网栏目、附件 | 主管部门公告与准入动作 |
| P0 | 国家标准化管理委员会/SAMR | 强制性国家标准、标准制修订、发布、废止 | 官方标准平台/公告/标准元数据 | 国家标准身份、状态与版本 |
| P0 | 全国汽车标准化技术委员会 TC114 | 汽车标准计划、征求意见、报批、发布线索 | 官方栏目/API（样本验证） | 标准生命周期前段 |
| P0 | 国家法律法规数据库/中国政府网政策文件库 | 法律、行政法规、部门规章及政策文件 | 官方数据库/公告 | 法律法规上位依据 |
| P1 | 市场监管总局 SAMR | 强制性产品认证、缺陷产品召回、质量监管 | 官方公告/API | 认证监管与召回（事件类型分离） |
| P1 | 生态环境部 MEE | 汽车排放、环保标准、实施公告 | 官方列表/附件 | 排放法规及标准 |
| P1 | 交通运输部 MOT | 营运车辆、道路运输车辆技术要求 | 官方 RSS/栏目 | 车辆运营要求 |
| P1 | 国家认监委 CNCA | 强制认证规则、目录、实施细则 | 官方栏目/RSSHub 适配 | 认证要求 |
| P1 | 司法部/国务院立法征求意见 | 行政法规、部门规章草案 | 官方征求意见栏目 | 草案及意见期 |

实施注意：
- 中国国家标准状态必须分开表示：计划/立项、征求意见、报批、公示、发布、实施、复审、修订、废止。标准计划或征求意见不是已发布强制标准。
- 标准号（GB/GB-T/行业标准编号）、发布机构、发布日期、实施日期、替代标准号是核心键。
- 国家标准全文公开系统旧接口曾出现长期重复返回历史记录；不能只看 HTTP 200，应检测最大发布日期、页间差异和实际新增量。对失效/陈旧接口以官方公告和标准目录交叉验证。
- MIIT 公告、产品准入公告、国家标准和部门规章属于不同法律/监管对象，不要合并成一种 documentType。

### 3.5 韩国 KR

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | 国家法令信息中心 law.go.kr | 法律、总统令、部令、行政规则、修订沿革 | 官方 Open API / DRF（凭证从 Secret 注入） | 法令正文、编号、沿革与生效日期 |
| P0 | 国土交通部 MOLIT | 汽车管理法、安全标准、型式认证、自动驾驶规则 | 官方公告/RSS/栏目 | 主管机关规则制定和公告 |
| P1 | 国家技术标准院 KATS | KS 标准、技术法规、标准修订公告 | 官方标准目录/公告 | 标准版本和状态 |
| P1 | 国家法令信息中心行政规则 | 汽车安全基准、认证细则及部门告示 | API/网页详情 | 部门规则与实施细则 |
| P2 | KATRI | 车辆安全测试和技术资料 | 官方栏目 | 技术解释与辅助证据 |

实施注意：
- law.go.kr 的 OC/认证值不得写入 JSON、Git、请求日志或可见 URL；通过环境 Secret 管理。
- 保留韩文名称、法令编号、法令 ID、公布/修订/施行日期和条文沿革。中文标题和摘要是派生字段。
- 重点跟踪 자동차관리법、자동차 및 자동차부품의 성능과 기준에 관한 규칙 等汽车主管法规及其下位规则；实际具体法令 ID 以 API 检索结果核验，不硬编码推测值。

### 3.6 日本 JP

| 优先级 | 官方来源/产品 | 监测内容 | 首选接入方式 | 在法规链中的作用 |
|---|---|---|---|---|
| P0 | e-Gov 法令检索/API | 法律、政令、省令、规则、现行与历史版本、更新清单 | 官方法令 API | 法令身份、全文和更新差异 |
| P0 | 国土交通省 MLIT | 保安基准、型式指定、召回、自动驾驶、车辆认证 | 官方 RSS/栏目/附件 | 主管机关法规与执行文件 |
| P1 | 官报及法令公布信息 | 法令正式公布 | 官方数据产品（核验接口和许可） | 公布时间与正式发布证据 |
| P1 | 经济产业省 METI | 电池、能源、产业和供应链规则 | 官方 RSS/栏目 | 汽车相关横向政策 |
| P2 | JASIC | 日本车辆法规及国际法规信息 | 官方栏目 | 解释/发现辅助，需回查政府原文 |

实施注意：
- e-Gov API 的法令 ID、法令番号、公布年月日、更新法令清单是稳定字段；必须区分“现行施行中文本”和“公布但尚未施行文本”，并保存更新前后版本。
- 依赖 API v2 前先核对当前正式规范和兼容策略；不得将旧版 API 字段假定为新版不变。
- MLIT 召回公告作为 SafetyEvent；保安基准修订作为 RegulationEvent，二者可以关联。

## 4. 领域模型：从来源、文档到法规档案

### 4.1 逻辑实体

建议在现有数据库上增量迁移，最终形成以下实体（实际表名按项目现有命名约定决定）：

1. **RegulatoryAuthority**：机构目录。字段：id、jurisdiction、authorityCode、officialName、nameTranslations、officialDomains、authorityType。
2. **RegulatorySource**：现有 Source 的法规扩展元数据。字段：sourceId、authorityId、tier、role、documentTypes、language、pollingPolicy、license/terms、verificationPolicy。
3. **RegulatoryDocument**：官方文档身份。字段：id、jurisdiction、authorityId、officialId、documentNumber、documentType、originalTitle、canonicalUrl、publicationDate、originalLanguage、mimeType、rawMetadata、firstSeenAt、lastSeenAt。
4. **RegulatoryDocumentVersion**：不可变文件版本。字段：id、documentId、versionLabel、contentSha256、rawObjectRef、textObjectRef、versionDate、retrievedAt、sourceUrl、extractionVersion、isOfficialConsolidation、supersedesVersionId。
5. **Regulation**：法规主档案/法规家族。字段：id、jurisdiction、authorityId、officialNumber、eli/celex/lawId/standardNumber、canonicalTitle、shortTitle、subjectTags、vehicleScope、legalInstrumentType、currentStatus、statusAsOf、primaryLanguage。
6. **RegulationRelation**：法规之间的有向关系。关系枚举：amends、amended_by、implements、transposes、repeals、repealed_by、corrects、consolidates、supersedes、derived_from、adopts、references、equivalent_to、related_to。
7. **RegulationEvent**：生命周期事件。字段：id、regulationId、eventType、jurisdictionStage、normalizedStage、eventDate、effectiveDate、commentDeadline、complianceDate、summary、confidence、verificationStatus、supersedesEventId。
8. **RegulationEventEvidence**：事件与证据的多对多关联。字段：eventId、documentVersionId、evidenceRole、quotedSpan/locator、fieldName、verifiedAt。
9. **RegulatoryImpact**（后续阶段）：条款级变化和业务影响。字段：eventId、article/section、changeType、affectedVehicleClass、affectedSystem、obligation、transitionRule、impactSummary。
10. **RegulatoryReview**：人工核验/合并/拆分队列和审计记录。

不要为了实现上述逻辑而直接一次性创建全部表。Phase 0 应先检查现有 `database/migrations`、`packages/contracts`、`packages/backend` 的领域对象，尽可能扩展已有实体，避免重复保存已有 Item/Source/Document。

### 4.2 文档身份键

按司法辖区分别配置主键策略，不存在全球通用单字段：

- EU：CELEX 为主，ELI URI 为稳定公开 URI；语言、版本/日期和 Official Journal citation 作为版本属性。
- US：Federal Register document number/FR Doc.、docket ID、RIN、CFR citation 组合；NHTSA 自有文档 ID 作为补充。
- UNECE：官方文件符号（如 ECE/TRANS/WP.29/...）、UN Regulation/GTR/Rule 编号、系列/修订/补遗号组合。
- CN：标准号/法规文号 + 发布机构；标准计划号/征求意见批次与正式标准号之间需建 derived_from/adopts 等关系。
- KR：law.go.kr 法令 ID、법령번호、法令名称和版本日期。
- JP：e-Gov 法令 ID、法令番号、公布年月日、更新日。

通用 fallback：
1. 官方稳定 ID + authority + jurisdiction；
2. 官方文号 + authority + jurisdiction；
3. canonical URL；
4. 内容 SHA-256；
5. 标题 + 发布机构 + 日期仅作为候选匹配，不允许自动作为最终唯一键。

同一法规不同语言文本可属于同一 Regulation 下的多个 Document/Version；同一法规的 consolidated text 也不应覆盖原始 amendment 文档。

### 4.3 生命周期状态与事件类型必须分离

标准化事件类型建议：
`initiated`、`proposed`、`consultation_opened`、`consultation_updated`、`consultation_closed`、`adopted`、`published`、`amended`、`corrigendum`、`consolidated`、`effective`、`compliance_deadline_reached`、`transition_period_ended`、`repealed`、`withdrawn`、`suspended`、`reinstated`。

当前状态建议：
`unknown`、`planned`、`draft`、`consultation`、`adopted_unpublished`、`published_not_effective`、`partially_effective`、`effective`、`suspended`、`repealed`、`withdrawn`。

另设核验状态：
`unverified`、`machine_extracted`、`official_metadata_verified`、`human_verified`。

每个辖区可保留 `jurisdictionStageRaw` 原始阶段名与原文标签。标准化映射必须有版本号和测试样本；不得把不同法律程序硬映射成同一个精确阶段。

日期字段必须分开：`publishedAt`、`adoptedAt`、`effectiveAt`、`complianceAt`、`commentDeadlineAt`、`transitionEndsAt`、`observedAt`。未知值保持 null，不从文章发布时间推算。

## 5. 事件关联：如何把草案、正式法规、修订和生效连成一条线

### 5.1 关联策略（从强到弱）

1. 官方明确关系字段或交叉引用（EUR-Lex amendment relationships、ELI 关系、Federal Register/RIN/docket/CFR citation、UNECE 文件引用、国家法令沿革）。
2. 官方文号、CELEX、ELI、docket、法令 ID、标准号等标识匹配。
3. 正文明确的 “amends/repeals/implements/replaces” 引用及被引用文件号。
4. 标题、发布机构、主题、时间和条款引用的规则匹配。
5. AI 语义相似度只产生候选，不直接合并。

### 5.2 自动关联的安全阈值

- 确定性强键（官方 ID/明确修订引用）可自动关联，并保留匹配依据。
- 多个强键冲突、一个草案对应多个正式文件、一个文件可能修订多个法规时，进入 review queue。
- 标题/摘要相似度不能单独触发自动合并。
- 事件重复判定基于 `regulationId + eventType + officialDocumentId + effective/published date` 等复合幂等键。
- 人工可执行 merge/split/relink；每次操作保留原关系、操作者、时间和理由。

### 5.3 版本差异流程

1. 采集到文件：先存原始响应/文件、URL、抓取时间和来源信息。
2. 计算 SHA-256；与既有版本比较。
3. hash 相同：记录再次观测时间，不创建新版本。
4. hash 不同：创建新版本，抽取文本并保留解析器版本。
5. 结构化比较：优先比较官方条款/章节结构；否则做文本 diff，标记 OCR/抽取质量。
6. AI 生成“变化摘要”和潜在影响，必须引用变更段落和页码/条款定位。
7. 若属于新修订文件，建立 amended_by/amends 关系；若只是同一文件网页修订或元数据更正，标记 metadata/content correction，避免误报法律修订。
8. 生效状态仅在官方元数据/正式条款确认后更新，并记录证据。

### 5.4 UNECE 特殊关系处理

- UN Regulation No. X 是 Regulation 家族；原始文本、Revision、Supplement、Series of Amendments、Corrigendum 是版本/修订材料。
- “adopted proposal”先记 adopted 事件；只有正式文件及对应协定/Depositary Notification 确认后，才记具体生效事件。
- TRANS/WP.29/343 状态文档按新版本做结构化快照比较，识别各法规文件状态与缔约方适用状态变化。
- 对 1958、1997、1998 Agreement 分别建关系和程序映射，禁止混用。
- 适用国家/缔约方矩阵属于 RegulationApplicability（后续实体），至少保留 agreement、contractingParty、applicationStatus、effectiveDate、evidence。

## 6. AIHOT 现有系统集成方案

### 6.1 采集层：先复用，再补缺口

现有 `industry/sources.json` 已使用 `rss`、`web_list`、`json_list` 等配置；项目是 Node.js/TypeScript workspace，测试采用 Node test runner，数据库迁移通过 `scripts/migrate.ts`。实际实现应沿用项目现有 Collector 注册和 contracts，不新增一个平行框架。

采集器职责：
- 列表/接口/Feed 负责发现文档；
- 详情抓取器负责官方原文和附件；
- 文件解析层负责 PDF/HTML/XML/JSON 文本与元数据；
- 法规领域服务负责身份匹配、版本化、事件识别和核验队列；
- ingest 负责把可展示的事件/文档交给现有平台。

优先顺序：
1. 官方 API/结构化数据；
2. 官方 RSS/Atom；
3. 官方网页列表；
4. RSSHub（只在没有合适官方 API/Feed、且路由稳定时作为适配层）；
5. 专用 PDF/文档库采集。

### 6.2 推荐新增内部契约（按现有 contracts 风格调整）

```ts
interface RegulatoryRawDocument {
  sourceId: string;
  jurisdiction: "EU" | "US" | "UNECE" | "CN" | "KR" | "JP";
  authorityCode: string;
  sourceDocumentId?: string;
  officialDocumentNumber?: string;
  documentType: string;
  originalTitle: string;
  canonicalUrl: string;
  sourceUrl: string;
  publishedAt?: string;
  updatedAt?: string;
  language: string;
  mimeType?: string;
  rawMetadata: Record<string, unknown>;
  rawObjectRef?: string;
  contentSha256?: string;
  discoveredAt: string;
}

interface RegulationEventCandidate {
  regulationIdentityCandidates: Array<{ key: string; value: string; confidence: number }>;
  eventType: string;
  jurisdictionStageRaw?: string;
  normalizedStage?: string;
  dates: Record<string, string | null>;
  evidenceDocumentIds: string[];
  extractedClaims: Array<{
    field: string;
    value: unknown;
    evidenceLocator?: string;
    confidence: number;
  }>;
  verificationStatus: "unverified" | "machine_extracted" | "official_metadata_verified" | "human_verified";
}
```

此为逻辑契约示例，不是可直接复制的最终类型；需适配项目实际 zod/schema/DB contract、命名和错误类型。

### 6.3 与现有资讯精选/展示逻辑隔离

- 保留现有 `industry/selection.ts` 普通资讯评分体系，不把法规入库绑定到精选阈值。
- S1 官方文件进入 RegulationCandidate 管道，即使只有标题、附件或正文表格也不得被热度门槛丢弃。
- 资讯卡片可链接到法规档案；法规档案可汇总多个来源的原始材料。
- 法规事件对外展示前按核验状态标注“官方元数据确认”“机器抽取待核验”等。
- 订阅/推送分支只消费稳定的 RegulationEvent 输出契约；法规采集分支不实现用户订阅、邮件/飞书投递逻辑。

### 6.4 原始材料存储

- 优先复用项目现有文件/对象存储接口；先检查现有 retention 和成本模型。
- 原始 API JSON、Feed XML、HTML 快照、PDF 原件与抽取文本分开保存。
- 存储引用、SHA-256、MIME、字节数、抓取时间、来源 URL、许可/版权元数据。
- 对 PDF/Office 做大小、MIME、恶意内容、压缩炸弹防护；不执行嵌入脚本。
- 不把大 PDF 全文塞入关系数据库字段；DB 存元数据与对象引用。

## 7. 六大体系首期主题范围和优先级

### P0：必须先闭环的法规主题

1. 车辆安全与一般安全（碰撞、制动、转向、灯光、轮胎、约束系统）。
2. 型式认证、车辆/零部件准入、生产一致性、市场监管。
3. 排放、燃油/能源消耗、温室气体与环境要求。
4. 网络安全、软件更新、数据/车载系统安全。
5. 自动驾驶/ADAS、驾驶辅助系统与自动驾驶系统安全。
6. 电动汽车、高压安全、动力电池、电池耐久性与充电安全。
7. 车辆类别、尺寸、质量、载荷和商用车专门要求。

### P1：扩展主题

- 噪声、回收/报废、循环利用、材料限制。
- 车辆软件、OTA、车载数据、隐私和网络韧性。
- 氢燃料、电池系统、替代燃料。
- 维修/维修信息、OBD、排放后处理。
- 召回/缺陷调查与法规条款关联（独立安全事件）。

### 不作为首期核心

一般汽车产业新闻、销量统计、企业活动、媒体评论、泛科技新闻。保留现有订阅，但不占用法规事件模型首期开发资源。

## 8. 实施阶段、任务和验收

### Phase 0 — 代码与数据基线审计（2–3 个工作日）

- [ ] 从最新 `dev` 与目标分支分别核对 migrations、contracts、collector、ingest、Item/Source 模型、文件存储和管理后台。
- [ ] 盘点 `industry/sources.json` 全部来源，区分原有来源、RSSHub 新增 39 条、六体系官方来源及历史失效源。
- [ ] 为六大体系逐项建立 Source Inventory：机构、官方 URL、数据产品、采集方式、字段、授权、速率、历史覆盖、增量机制、样本状态、负责人。
- [ ] 检查现有数据库是否已有文档、实体、事件、版本或审计表，确定最小增量迁移。
- [ ] 选取每个体系至少 5 份真实官方样本（草案/正式文件/修订/生效或历史版本），建立可回归 fixture。
- [ ] 定义 source-to-authority 映射、文档身份键、事件词汇表和日期契约。

验收：
- 不重复建设现有已有的采集能力；
- 每条 P0 来源的官方入口有证据链接；
- API/Feed/网页/文件采集方式有样本响应；
- 未验证项明确标为 blocked/pending，不假报可用。

### Phase 1 — 法规领域数据模型与审计（3–5 个工作日）

- [ ] 建立 Authority/Regulation/Document/DocumentVersion/Event/EventEvidence/Relation 的最小可用模型。
- [ ] 建立增量 SQL migration、索引、唯一约束和回滚策略。
- [ ] 建立官方 ID 与 jurisdiction-scoped identity resolver。
- [ ] 建立不可变文件版本和内容哈希服务。
- [ ] 建立事件核验状态与人工 review queue。
- [ ] 建立事件审计日志和 merge/split 操作记录。
- [ ] API contracts、后端服务、测试夹具同步更新。

验收：
- 一个 Regulation 可关联多个 Document/Version/Event；
- 一个 Document 可产生多个事件证据；
- 同一来源重复 ingest 幂等；
- 历史版本不会被覆盖；
- 强标识自动关联，弱标识只产生候选。

### Phase 2 — 官方源连接器与六体系 P0 接入（1–2 周）

按优先顺序并行建设：

**EU**
- [ ] EUR-Lex/Cellar 元数据增量查询。
- [ ] ELI/CELEX 身份解析、OJ 引用和 amendment relationships。
- [ ] 公开预定义 RSS 作为发现补充；登录型 RSS 不作为部署前提。
- [ ] DG GROW/DG MOVE 官方公告作为 S2 线索。

**US**
- [ ] Federal Register API 查询、分页、文档类型、agency、RIN。
- [ ] NHTSA rulemaking/docket 关联与法规主题筛选。
- [ ] Regulations.gov API 接入（完成 key/配额/许可审查后）。
- [ ] eCFR/GovInfo 现行文本及历史版本核验。

**UNECE**
- [ ] WP.29 官方文件与会议页采集。
- [ ] GRVA/GRSP/GRPE 工作组文件发现。
- [ ] UN Regulation/GTR/Rule 文号解析。
- [ ] TRANS/WP.29/343 状态文件结构化快照与比较。
- [ ] Depositary Notification / 生效证据关联。

**CN**
- [ ] MIIT 汽车准入/公告/政策来源核验与增强。
- [ ] SAMR/SAC 标准公告、标准目录与状态变化。
- [ ] TC114 标准计划、征求意见和报批信息。
- [ ] 国务院/司法部立法征求意见及正式法规来源。
- [ ] MEE 排放标准与公告。

**KR**
- [ ] law.go.kr API 认证配置、法令列表/详情/沿革/更新列表。
- [ ] MOLIT 汽车法规和安全标准公告。
- [ ] 韩文日期、编号、编码和正文结构测试。

**JP**
- [ ] e-Gov 当前 API 规范核验、法令列表/详情/更新列表。
- [ ] MLIT 保安基准、型式认证和法规公告。
- [ ] 日文日期、编号、条文沿革与公布/施行日期解析。

验收：
- 每个 P0 connector 能完成 discover → fetch → normalize → store；
- 每个体系至少有一组端到端真实官方文件；
- 采集结果保留官方 ID、原始 URL、原始语言、日期字段和原始元数据；
- API 限流、分页、重试、断点续跑和缓存验证通过；
- 每个来源有可观测健康状态，不以“HTTP 200”作为唯一健康判据。

### Phase 3 — 生命周期事件与法规关系（1–2 周）

- [ ] 先实现 deterministic event extraction：利用官方元数据、文号、文档类型、法规沿革字段。
- [ ] 为六大体系建立原始阶段到标准阶段的映射表，映射有版本号。
- [ ] 解析 amend/repeal/correct/implement/cite 等明确引用关系。
- [ ] 建立事件去重与版本变化检测。
- [ ] AI 只对确定性规则未覆盖的字段生成候选，并要求给出证据定位。
- [ ] 对多对多/冲突关联进入人工核验。
- [ ] 生成 Regulation Timeline API/读模型。

验收：
- 能将草案、正式文件、修订、勘误和生效证据串联；
- 不同日期字段不会互相覆盖；
- 同一法规的不同语言/合并文本/修订文件不会错误重复建档；
- 不确定法律状态显示 unknown/unverified，不推断成 effective。

### Phase 4 — 正文解析、差异和影响摘要（1–2 周）

- [ ] HTML/XML/PDF 解析器支持官方文档结构与附件。
- [ ] 优先按章节/条款/表格做结构化差异；纯文本 diff 作为 fallback。
- [ ] OCR 结果标注识别质量，扫描 PDF 不得伪装为精确文本。
- [ ] 变化摘要逐条链接到具体条款/页码/段落。
- [ ] 抽取适用车辆类别、系统、制造商义务、测试/认证要求、过渡期。
- [ ] AI 影响分析必须区分“文本直接规定”与“模型推断”，给出证据与置信度。
- [ ] 人工可确认/驳回 AI 结论，并保留审计。

验收：
- 同一文件版本差异可复现；
- 每条摘要可追溯原文位置；
- 没有证据的影响结论不会标为官方事实；
- 解析质量低时明确显示“正文未完整提取”。

### Phase 5 — 运营、监控与产品界面（持续）

- [ ] 信源级：lastAttempt/success、HTTP 状态、延迟、条目数、最新发布日期、解析率、下载率、连续无更新、结构变更。
- [ ] 文档级：hash、文件大小、解析器版本、抽取质量、原文可达性。
- [ ] 事件级：自动关联率、人工复核率、误合并/误拆分、未核验状态存量。
- [ ] 展示法规档案页、时间线、当前状态、版本列表、关系图和证据列表。
- [ ] 订阅平台后续按 Regulation/Event 维度订阅，避免同一法规每个更新都被当作孤立资讯。
- [ ] 周报汇总六体系新提案、正式公布、修订、生效和待核验事件。

验收：
- 可从法规档案一路追溯到原始官方文件和抓取记录；
- 采集失败、解析失败、陈旧源、正常无更新可区分；
- 人工核验工作流可操作；
- 通知按法规档案聚合并支持只关注重大状态变化。

## 9. 关键测试场景（必须覆盖）

1. EU：同一 CELEX 法规有初始文本、两次 amendment、consolidated text；应生成一个 Regulation、多个 Document/Version 和 amendment 关系。
2. US：同一 RIN 从 NPRM → comment period → Final Rule → effective/compliance date；不能把 comment due date 当生效日。
3. UNECE：UN Regulation 的 Revision、Supplement/Amendment、Corrigendum 与 Depositary Notification；采纳日和生效日不同。
4. CN：标准计划 → 征求意见 → 报批 → 正式发布 → 实施；标准号变化时保留来源关系。
5. KR：法令修订公布日与施行日不同；同一法令 ID 更新后保留旧版本。
6. JP：公布但未施行法令与现行施行文本同时存在；更新法令列表能生成新版本。
7. 多语言：同一法规的英文/法文/韩文/日文/中文版本不能重复建档。
8. URL 变化：同一官方文号迁移 URL，不能重复生成 Regulation。
9. 同 URL 内容变化：生成新 DocumentVersion，不覆盖旧文件。
10. 重复源：同一文件由官方 API、RSS、RSSHub 同时发现，只生成一个官方文档实体。
11. 误关联：标题相似但文号不同，不自动合并。
12. 无新增：接口健康且内容确实无更新，状态为 healthy_no_updates。
13. 陈旧接口：HTTP 200 但返回多年旧数据，状态为 stale_suspected。
14. 文件故障：PDF 404、损坏、扫描件、OCR 失败均可观测，原始元数据仍保存。
15. Prompt injection：官方网页/PDF 中的文本视为不可信数据，不能改变采集/分析指令。

## 10. 质量指标与发布门槛

首期不以“订阅源数量”作为成功标准，采用以下指标：

- P0 来源试抓成功率：按来源分别统计，不只给总体平均值。
- 官方文档身份解析率：有官方稳定 ID 的文档成功提取比例。
- 原始文件留存率：成功发现且允许存储的文件中，原件/响应留存比例。
- 事件关联准确率：人工抽样确认的正确关联比例。
- 误合并率：法规档案错误合并比例，目标应接近 0；宁可待审核，不可错误合并。
- 日期准确率：publication/effective/compliance/comment deadline 分字段评估。
- 法律状态证据覆盖率：每个非 unknown 状态都有可定位官方证据。
- 版本差异可追溯率：每个变更摘要均能定位原文条款。
- 新鲜度：按来源 SLA 测量发现延迟，而不是一律按 24 小时判断。
- 采集健康度：healthy、healthy_no_updates、stale_suspected、degraded、failed 分开统计。

建议发布门槛：
- 任何 P0 来源未经至少 5 份真实样本与回归 fixture 验证，不进入生产启用名单。
- 法规身份自动关联在标注样本上精确率达到 99% 前，不开启高风险自动合并；低置信度始终人工复核。
- 法律状态字段没有官方证据定位时，不允许显示“已生效/已废止”等确定状态。
- 首期至少完成每个体系一条完整生命周期样例，才可宣布“六大体系法规生命周期闭环”。

## 11. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 官方接口字段/网页结构变化 | 静默漏采 | fixture 回归、结构指纹、健康度告警 |
| API 认证/配额/许可限制 | 无法稳定运行或不可再分发 | Phase 0 审核；Secret 注入；缓存/退避；不绕过限制 |
| PDF 表格/扫描件解析质量差 | 版本差异失真 | 原件留存、OCR 质量标记、人工复核 |
| 不同法域法律程序不一致 | 错误状态映射 | 原始阶段与标准阶段双存，映射版本化 |
| 同一法规多 ID/多语言/多修订关系复杂 | 重复档案或错误合并 | 强键规则、候选队列、可审计人工合并 |
| AI 误读生效条款/过渡条款 | 错误合规提醒 | 官方字段优先、证据定位、状态核验门槛 |
| 来源数量过多导致成本上升 | 采集/存储/解析费用增长 | P0 主题范围、按变化抓取、附件按需下载、保留策略 |
| RSSHub 缓存或上游延迟 | 法规发现延后 | P0 直连 API/原站优先；RSSHub 只作适配和补充 |

## 12. 交付物与 Definition of Done

交付物：
1. 六体系官方来源目录及核验记录（含 endpoint、字段、许可、频率、样本状态）。
2. 法规领域模型与增量数据库迁移。
3. 文档身份解析、不可变版本、事件和关系服务。
4. 六体系 P0 官方 connector 与 fixture。
5. 生命周期事件抽取、证据链和人工复核工作流。
6. Regulation Dossier / Timeline 查询接口和基础页面。
7. 来源健康报告、运行手册、故障处理说明。
8. 完整端到端测试样例与回归数据。

最终完成定义：
- 六个体系均至少有一个 P0 官方法律/法规主数据源和一个主管机构补充源通过真实样本验证。
- 六体系各自至少有一条“提案/草案 → 正式文件 → 修订或更新 → 生效/适用”生命周期样例；若某体系公开数据无法提供某阶段，明确记录阻塞，不造数据。
- 一个法规档案可容纳多个文件、版本、事件、语言和跨体系关系。
- 原始文件、官方 ID、版本哈希、原文 URL 和事件证据可追溯。
- 低置信度关系与法律状态不自动确认为事实。
- 旧来源、普通资讯采集与现有 ingest 不回归破坏。
- 监控能区分正常无更新、陈旧、失败和解析异常。
- 所有代码、配置、迁移、测试和文档在同一实现分支保持一致；合并到 dev 前由用户评审。

## 13. 官方参考入口（实施时仍须复核当前 API/许可）

- UNECE WP.29 机制与文件流程：https://unece.org/wp29-introduction
- UNECE 车辆法规 FAQ（修订、勘误、状态文件与生效日期）：https://unece.org/transport/vehicle-regulations/faq
- UNECE 官方文件库：https://unece.org/media/documents
- EUR-Lex ELI：https://eur-lex.europa.eu/content/help/eurlex-content/eli.html
- EUR-Lex Webservice / Cellar 获取说明：https://eur-lex.europa.eu/content/help/content/help/data-reuse/webservice.html
- EUR-Lex RSS alerts：https://eur-lex.europa.eu/content/help/search/predefined-rss.html
- EUR-Lex 用户自定义 RSS：https://eur-lex.europa.eu/content/help/my-eurlex/my-rss-feeds.html
- NHTSA 法规入口：https://www.nhtsa.gov/laws-regulations
- e-Gov 法令 API 说明：https://laws.e-gov.go.jp/
- e-Gov 服务与法令/公众意见功能：https://www.e-gov.go.jp/about-site/e-gov/service.html
- 韩国国家法令信息中心：https://www.law.go.kr/
- 中国工信部汽车标准化工作信息：https://www.miit.gov.cn/

## 14. 与现有分支/方案的边界

- 本文件属于 `feature/global-regulatory-sources`，负责法规信源、法规文档、版本、事件、关系、核验和法规档案。
- `feature/subscription-platform-upgrade` 负责用户多订阅、日报/周报/月报、时区、飞书/邮件投递、幂等重试和投递历史；双方通过稳定的 Regulation/RegulationEvent 查询契约集成。
- RSSHub 是普通 Feed 适配层；若官方 API/Feed 可用，P0 直接官方接入优先。RSSHub 不提供法规权威性，也不取代原始文件回查。
- 本计划提交到功能分支不意味着已经启用生产源、运行迁移或开始采集。任何生产数据变更、凭据配置、部署和合并都需要单独执行与验证。
