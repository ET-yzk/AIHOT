# AIHOT 数据库 ERD、核心表结构与迁移设计

> 文档类型：数据库架构设计基线 / 实施前评审稿  
> 代码基线：ET-yzk/AIHOT 的 dev 分支（2026-12-11 审查）  
> 设计范围：法规全生命周期、统一订阅、汽车评价；同时覆盖 /admin、Agent/MCP、证据、审计和现有热点兼容。  
> 重要声明：本文是设计和迁移蓝图，不是已经执行的数据库迁移；不代表生产数据库已变更。

---

## 0. 设计结论先行

本次数据库设计采用 **共享基础数据 + 三个独立领域 + 统一事件/订阅平台**：

1. **法规域**：法规身份长期稳定；官方文件、版本、生命周期事件、日期事实、法规间关系分别建模。状态变化不能覆盖历史。
2. **汽车评价域**：品牌 → 车型系列 → 代际 → 具体版本；评价机构、测试协议版本、评价记录、分项结果、适用范围、评级历史分别建模。
3. **订阅域**：用户可以创建多条订阅；每条订阅可关注多个明确对象、配置多个规则和多个渠道；领域事件触发投递。
4. **共享证据域**：统一保存来源文件快照、哈希、存储位置和抓取信息；法规和评价各自通过领域关联表引用证据。
5. **运营与 Agent**：继续复用 reader_users、admin_users、audit_log、现有 Agent/MCP 接入框架；私有 Agent 操作需独立身份、scope 和审计。

### 最重要的数据库原则

- 法规不是 Article，也不是 Story；Article 可以是报道材料，Regulation 是长期法律身份。
- 评价结果不是车型的一个永久字段；它是某机构依据某个协议版本，对某个被测车辆对象作出的一次评价。
- 订阅目标不能只用不受外键约束的 \`target_type + target_id\` 多态字段。订阅目标使用带类型校验的外键列，确保目标删除/合并时数据库能保护引用。
- 证据资产可以共享，但证据与法规事件、评价记录的关系必须用独立关联表表达，不能使用无法校验的 polymorphic evidence_target。
- 法规/评价事件使用长期稳定 UUID；现有 Story 的 bigint ID、Article 的 text ID 和 Reader 的 bigint ID 保持原样，通过明确适配层连接。
- 法律有效时间、来源发布时间、AIHOT 观察时间、审核时间必须分开保存。
- AI 抽取的数据先进入候选/待审核状态，不能因为写入数据库就成为已确认事实。

## 1. 现有数据库事实与迁移约束

### 1.1 已核对的现有表

| 现有对象 | 当前结构/用途 | 本次处理 |
|---|---|---|
| \`sources\` | 信源注册、采集配置、健康状态 | 保留；法规/评价信源仍复用 |
| \`fetch_runs\` | 每次来源抓取记录 | 保留；不另建重复的采集运行表 |
| \`articles\` / \`article_revisions\` | 新闻/材料和内容修订 | 保留；可作为报道来源或证据入口，但不替代官方法规文件、评价记录 |
| \`stories\` / \`facts\` / \`story_signals\` | 短周期行业事件与事实 | 保留；订阅可关注 Story，不能把法规和评价硬塞进 Story |
| \`reports\` / \`report_revisions\` | 日/周/月报告 | 保留；旧报告订阅继续兼容 |
| \`audit_log\` | 管理员人工变更 before/after/reason | 保留；新领域写入同一审计体系 |
| \`regulation_schedule\` | 人工整理的法规 code/title/effective_on/comment_deadline/source_url | 暂时保留；作为旧数据迁移来源，不直接升级成完整法规档案 |
| \`reader_users\` / \`reader_sessions\` | 飞书读者身份和哈希会话 | 保留；不重建用户身份 |
| \`reader_subscriptions\` | 一用户一条报告订阅设置 | 迁移到多订阅模型；切换前保留 |
| \`reader_deliveries\` | 一用户/报告种类/报告 key 一条投递台账 | 保留历史；映射到统一投递台账后再决定是否只读归档 |
| \`admin_users\` / \`admin_sessions\` | 管理员身份和会话 | 保留；角色权限渐进扩展 |

现有 \`modules/regulation/migrations/0084_regulation_schedule.sql\` 明确注释该表未来应由法规追踪模型取代；但其当前数据只有 code、title、两个日期和 source_url，缺少辖区、官方标识、文件版本和证据核验信息。因此不能不经核验就把每行提升为已确认的 Regulation。

现有订阅迁移为：
- \`0090_reader_users.sql\`
- \`0091_reader_sessions.sql\`
- \`0092_reader_subscriptions.sql\`
- \`0093_reader_deliveries.sql\`

\`reader_subscriptions.user_id\` 是主键，明确限制了一名用户只能有一条订阅；当前投递唯一键为 \`(user_id, kind, report_key)\`。新系统必须改变这个模型，但不能丢失旧投递历史。

### 1.2 项目迁移程序约束

当前 \`scripts/migrate.ts\` 会收集：
- \`database/migrations/*.sql\`
- \`modules/*/migrations/*.sql\`

并按完整文件名排序、以完整文件名写入 \`schema_migrations\`。同名迁移不允许存在于两个目录。迁移文件属于部署历史，不能修改或删除。

当前架构文档规定：
- 从 0055 起，新迁移每个文件只允许一条在线执行语句。
- 普通 DDL 采用短锁超时/短语句超时。
- 并发索引创建单独迁移。
- 给已有表加约束先 \`NOT VALID\`，再单独验证。
- 大批量回填放在可观察、可重跑的数据迁移任务中，不藏在 DDL 迁移里。
- 删除旧表必须单独迁移、不能 \`CASCADE\`，且先证明数据可删除。

**本方案未来新迁移建议从 0200 起编号**（当前 dev 核对到 0198；实际落地前再次检查所有模块分支是否占用了编号）。共享表放 \`database/migrations\`；领域表放所属模块的 \`migrations\`；全仓库文件名仍然全局唯一。

---

## 2. 总体 ERD

### 2.1 三领域与共享基础关系

~~~mermaid
flowchart TB
  subgraph SHARED["共享基础域"]
    J["jurisdictions"]
    O["organizations"]
    S["sources（现有）"]
    A["articles（现有）"]
    EV["evidence_assets"]
    EC["evidence_captures"]
    ADM["admin_users（现有）"]
    AU["audit_log（现有）"]
    RU["reader_users（现有）"]
  end

  subgraph REG["法规域"]
    R["regulations"]
    RI["regulation_identifiers"]
    RD["regulation_documents"]
    RV["regulation_versions"]
    RE["regulation_events"]
    RDATE["regulation_date_facts"]
    RR["regulation_relations"]
    RVE["regulation_event_evidence"]
  end

  subgraph VEH["汽车评价域"]
    B["vehicle_brands"]
    VM["vehicle_models"]
    VG["vehicle_generations"]
    VV["vehicle_variants"]
    AO["assessment_organizations"]
    P["assessment_protocols"]
    PV["assessment_protocol_versions"]
    AS["assessments"]
    AR["assessment_results"]
    AP["assessment_applicabilities"]
    AE["assessment_events"]
    ASE["assessment_evidence"]
  end

  subgraph SUB["统一订阅域"]
    SD["subscription_definitions"]
    ST["subscription_targets"]
    SR["subscription_rules"]
    SCH["subscription_channels"]
    DE["domain_events / outbox"]
    SM["subscription_matches"]
    DB["delivery_batches"]
    DI["delivery_items"]
    DA["channel_delivery_attempts"]
  end

  J --> R
  O --> RD
  R --> RI
  R --> RD
  R --> RV
  RD --> RV
  R --> RE
  R --> RDATE
  R --> RR
  EV --> EC
  S --> EV
  A --> EV
  EV --> RVE
  RE --> RVE

  B --> VM --> VG --> VV
  O --> AO
  AO --> P --> PV
  VV --> AS
  PV --> AS
  AS --> AR
  AS --> AP
  AS --> AE
  EV --> ASE
  AS --> ASE

  RU --> SD
  SD --> ST
  SD --> SR
  SD --> SCH
  RE --> DE
  AE --> DE
  DE --> SM
  ST --> SM
  SD --> SM
  SM --> DI
  SCH --> DB
  DB --> DI
  DI --> DA
  ADM --> AU
~~~

### 2.2 法规域 ERD

~~~mermaid
erDiagram
  JURISDICTIONS ||--o{ REGULATIONS : governs
  REGULATIONS ||--o{ REGULATION_IDENTIFIERS : identified_by
  REGULATIONS ||--o{ REGULATION_DOCUMENTS : has_documents
  REGULATIONS ||--o{ REGULATION_VERSIONS : has_versions
  REGULATION_DOCUMENTS ||--o{ REGULATION_VERSION_DOCUMENTS : supports
  REGULATION_VERSIONS ||--o{ REGULATION_VERSION_DOCUMENTS : contains
  REGULATIONS ||--o{ REGULATION_EVENTS : lifecycle
  REGULATIONS ||--o{ REGULATION_DATE_FACTS : dates
  REGULATIONS ||--o{ REGULATION_RELATIONS : source_regulation
  REGULATIONS ||--o{ REGULATION_RELATIONS : target_regulation
  REGULATION_EVENTS ||--o{ REGULATION_EVENT_EVIDENCE : supported_by
  EVIDENCE_ASSETS ||--o{ REGULATION_EVENT_EVIDENCE : evidence

  REGULATIONS {
    uuid id PK
    uuid jurisdiction_id FK
    text canonical_title
    text lifecycle_status
    text verification_status
    timestamptz first_observed_at
    timestamptz last_observed_at
  }
  REGULATION_IDENTIFIERS {
    uuid id PK
    uuid regulation_id FK
    text scheme
    text normalized_value
    text issuer
  }
  REGULATION_DOCUMENTS {
    uuid id PK
    uuid regulation_id FK
    uuid evidence_asset_id FK
    text document_type
    text official_number
    date published_on
  }
  REGULATION_VERSIONS {
    uuid id PK
    uuid regulation_id FK
    text version_label
    date valid_from
    date valid_to
  }
  REGULATION_EVENTS {
    uuid id PK
    uuid regulation_id FK
    text event_type
    date occurred_on
    timestamptz observed_at
    text verification_status
  }
  REGULATION_DATE_FACTS {
    uuid id PK
    uuid regulation_id FK
    text date_type
    date date_value
    text precision
    text verification_status
  }
  REGULATION_RELATIONS {
    uuid id PK
    uuid from_regulation_id FK
    uuid to_regulation_id FK
    text relation_type
  }
~~~

### 2.3 汽车评价域 ERD

~~~mermaid
erDiagram
  VEHICLE_BRANDS ||--o{ VEHICLE_MODELS : owns
  VEHICLE_MODELS ||--o{ VEHICLE_GENERATIONS : has
  VEHICLE_GENERATIONS ||--o{ VEHICLE_VARIANTS : includes
  ORGANIZATIONS ||--o| ASSESSMENT_ORGANIZATIONS : profile
  ASSESSMENT_ORGANIZATIONS ||--o{ ASSESSMENT_PROTOCOLS : publishes
  ASSESSMENT_PROTOCOLS ||--o{ ASSESSMENT_PROTOCOL_VERSIONS : versions
  ASSESSMENT_PROTOCOL_VERSIONS ||--o{ ASSESSMENTS : governs
  ASSESSMENTS ||--o{ ASSESSMENT_RESULTS : yields
  ASSESSMENTS ||--o{ ASSESSMENT_APPLICABILITIES : applies_to
  VEHICLE_VARIANTS ||--o{ ASSESSMENT_APPLICABILITIES : applicability
  VEHICLE_GENERATIONS ||--o{ ASSESSMENT_APPLICABILITIES : applicability
  ASSESSMENTS ||--o{ ASSESSMENT_EVENTS : history

  VEHICLE_BRANDS {
    uuid id PK
    text canonical_name
    text status
  }
  VEHICLE_MODELS {
    uuid id PK
    uuid brand_id FK
    text canonical_name
  }
  VEHICLE_GENERATIONS {
    uuid id PK
    uuid model_id FK
    text generation_code
  }
  VEHICLE_VARIANTS {
    uuid id PK
    uuid generation_id FK
    uuid market_id FK
    int model_year
    jsonb specification
  }
  ASSESSMENT_PROTOCOLS {
    uuid id PK
    uuid organization_id FK
    text protocol_code
  }
  ASSESSMENT_PROTOCOL_VERSIONS {
    uuid id PK
    uuid protocol_id FK
    text version_label
    date effective_from
    date effective_to
  }
  ASSESSMENTS {
    uuid id PK
    uuid protocol_version_id FK
    uuid tested_variant_id FK
    text status
    date tested_on
    date published_on
  }
  ASSESSMENT_RESULTS {
    uuid id PK
    uuid assessment_id FK
    text metric_code
    numeric value_numeric
    text value_label
  }
~~~

### 2.4 订阅域 ERD

~~~mermaid
erDiagram
  READER_USERS ||--o{ SUBSCRIPTION_DEFINITIONS : owns
  SUBSCRIPTION_DEFINITIONS ||--o{ SUBSCRIPTION_TARGETS : follows
  SUBSCRIPTION_DEFINITIONS ||--o{ SUBSCRIPTION_RULES : filters
  SUBSCRIPTION_DEFINITIONS ||--o{ SUBSCRIPTION_CHANNELS : delivers_to
  DOMAIN_EVENTS ||--o{ SUBSCRIPTION_MATCHES : matches
  SUBSCRIPTION_DEFINITIONS ||--o{ SUBSCRIPTION_MATCHES : receives
  SUBSCRIPTION_TARGETS ||--o{ SUBSCRIPTION_MATCHES : target
  SUBSCRIPTION_CHANNELS ||--o{ DELIVERY_BATCHES : channel
  DELIVERY_BATCHES ||--o{ DELIVERY_ITEMS : contains
  SUBSCRIPTION_MATCHES ||--o{ DELIVERY_ITEMS : materializes
  DELIVERY_ITEMS ||--o{ CHANNEL_DELIVERY_ATTEMPTS : attempts

  READER_USERS {
    bigint id PK
  }
  SUBSCRIPTION_DEFINITIONS {
    uuid id PK
    bigint user_id FK
    text name
    text status
    timestamptz created_at
  }
  SUBSCRIPTION_TARGETS {
    uuid id PK
    uuid subscription_id FK
    text target_type
    uuid regulation_id FK
    uuid vehicle_variant_id FK
    uuid brand_id FK
  }
  SUBSCRIPTION_RULES {
    uuid id PK
    uuid subscription_id FK
    text event_scope
    jsonb filters
  }
  SUBSCRIPTION_CHANNELS {
    uuid id PK
    uuid subscription_id FK
    text channel_type
    text status
  }
  DOMAIN_EVENTS {
    uuid id PK
    text domain
    text aggregate_type
    text aggregate_id
    text event_type
  }
  SUBSCRIPTION_MATCHES {
    uuid id PK
    uuid subscription_id FK
    uuid target_id FK
    uuid event_id FK
  }
  DELIVERY_BATCHES {
    uuid id PK
    uuid channel_id FK
    text status
  }
  DELIVERY_ITEMS {
    uuid id PK
    uuid batch_id FK
    uuid match_id FK
    jsonb payload_snapshot
  }
  CHANNEL_DELIVERY_ATTEMPTS {
    uuid id PK
    uuid delivery_item_id FK
    int attempt_no
    text status
  }
~~~

---

## 3. 共享基础表

### 3.1 \`jurisdictions\`：辖区/市场统一字典

用途：法规辖区、汽车销售市场共用一套可分层的地理/监管辖区身份。不要把 EU、UNECE、US Federal、California、China、Korea、Japan 全部硬编码为国家 ISO 字段。

核心字段：

| 字段 | 类型 | 约束/说明 |
|---|---|---|
| id | uuid | PK |
| code | text | UNIQUE；稳定代码，如 EU、UNECE、US、US-CA、CN、KR、JP |
| name | text | 标准名称 |
| kind | text | union / international / country / state / region / market |
| parent_id | uuid | FK jurisdictions.id，可空 |
| iso_3166_1 | char(2) | 可空；只适用于国家 |
| iso_3166_2 | text | 可空；州/省级代码 |
| metadata | jsonb | 官方站点、别名等非核心属性 |
| created_at / updated_at | timestamptz | 审计时间 |

约束：父级不能指向自身；辖区层级循环由服务层校验。EU 与 UNECE 是不同监管体系，不要误当成一个国家市场。

### 3.2 \`organizations\`：组织统一身份

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 稳定组织 ID |
| canonical_name | text | 规范名称 |
| organization_type | text | regulator / assessment_body / standards_body / other |
| jurisdiction_id | uuid FK | 可空 |
| website_url | text | 官方网站 |
| status | text | active / inactive / merged |
| metadata | jsonb | 扩展字段 |
| created_at / updated_at | timestamptz | |

另建 \`organization_names(id, organization_id, name, language, name_type, normalized_name)\`，用于多语言名称、缩写、历史名称；同一组织的同一规范化别名加唯一约束。

### 3.3 \`evidence_assets\`：证据原件身份

这是共享证据存储，不是法规或评价事实表。一个证据资产可被多个法规事件、版本、评价记录引用。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 证据资产 ID |
| source_id | text FK sources.id | 采集来源，可空仅限人工上传/导入 |
| article_id | text FK articles.id | 关联既有资讯材料，可空 |
| canonical_url | text | 原始官方 URL |
| title | text | 原始标题 |
| document_kind | text | html / pdf / doc / xlsx / json / xml / other |
| language | text | 原始语言 |
| external_identifier | text | 来源系统中的文档 ID |
| first_seen_at | timestamptz | 首次发现时间 |
| latest_seen_at | timestamptz | 最近发现时间 |
| access_policy | text | public_link / internal_only / restricted |
| metadata | jsonb | 来源元数据 |
| created_at | timestamptz | |

建议唯一键：\`(source_id, external_identifier)\`（两者非空时）或来源 URL 规范化后的唯一索引；不能仅按标题去重。

### 3.4 \`evidence_captures\`：不可变证据快照

每次发现原件内容变化，新增一条 capture，不覆盖旧内容。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 快照 ID |
| evidence_asset_id | uuid FK | 所属证据资产 |
| revision_no | integer | 同资产单调递增 |
| content_sha256 | char(64) | 内容哈希 |
| storage_key | text | 对象存储 key；不存大文件二进制 |
| mime_type | text | MIME |
| byte_size | bigint | 大小 |
| fetched_at | timestamptz | 抓取时间 |
| source_last_modified | timestamptz | 来源 Last-Modified，可空 |
| etag | text | 来源 ETag，可空 |
| extraction_status | text | pending / parsed / failed / unsupported |
| extraction_metadata | jsonb | 页数、解析器版本等 |
| created_at | timestamptz | |

唯一键：\`(evidence_asset_id, revision_no)\`、\`(evidence_asset_id, content_sha256)\`。同一内容重复抓取不一定新增 capture；是否保留重复观察由采集策略决定。文件本体放对象存储，数据库只存 key/hash/元数据。

### 3.5 来源与证据关系

- \`sources\` 继续承担来源注册和采集调度。
- \`articles\` 继续承担行业报道和公开资讯。
- \`evidence_assets.article_id\` 只是可选关联；官方原文不要求先成为公开 Article。
- 证据资产、快照和原始文件不等于“已经核验”。核验状态属于法规事件/评价记录与证据关系，不属于文件存在本身。
- \`site_fulltext\` / \`syndicate_fulltext\` 现有许可字段继续生效；证据下载不意味着允许公开全文。

---

## 4. 法规核心表结构

### 4.1 \`regulations\`：稳定法规档案

一项法规的长期身份。标题变化、修订、勘误和实施日期变化都不能新建一个互不相关的法规身份。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 内部稳定 ID |
| jurisdiction_id | uuid FK jurisdictions | 监管辖区 |
| issuing_organization_id | uuid FK organizations | 发布/主管机构，可空 |
| canonical_title | text | 当前规范标题 |
| short_title | text | 简称 |
| instrument_type | text | regulation / directive / law / act / standard / rule / notice / other |
| lifecycle_status | text | draft / proposed / adopted / published / in_force / partially_in_force / repealed / withdrawn / unknown |
| verification_status | text | unverified / needs_review / verified / disputed |
| current_version_id | uuid FK regulation_versions | 当前版本投影，可空 |
| first_observed_at | timestamptz | AIHOT 首次观察 |
| last_observed_at | timestamptz | 最近观察 |
| verified_at | timestamptz | 最近人工/权威核验时间 |
| verified_by | text | 操作者标识，可空 |
| merged_into_id | uuid FK regulations | 合并档案的 redirect；不可循环 |
| metadata | jsonb | 非核心扩展 |
| created_at / updated_at | timestamptz | |

设计说明：
- \`lifecycle_status\` 是供列表查询的当前投影，不是唯一历史事实。历史由 RegulationEvent 保存。
- \`current_version_id\` 与 regulation_versions 有循环引用，落地时先建 regulations，再通过后续单独 ALTER FK 迁移添加。
- merged_into_id 只用于错误重复档案的归并，不删除旧档案；查询服务需要解析 redirect。

### 4.2 \`regulation_identifiers\`：法规官方身份标识

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| regulation_id | uuid FK | |
| jurisdiction_id | uuid FK | 标识所属辖区 |
| scheme | text | celex / eli / federal_register / docket / rin / unece_symbol / un_regulation / cn_standard / cn_law / kr_lawgo / jp_egov / other |
| identifier_value | text | 原始值 |
| normalized_value | text | 规范化值 |
| issuer | text | 标识发布机构 |
| is_primary | boolean | 是否主标识 |
| valid_from / valid_to | date | 标识有效期，可空 |
| evidence_asset_id | uuid FK | 标识来源证据，可空 |
| created_at | timestamptz | |

唯一性：\`(jurisdiction_id, scheme, normalized_value)\`。同一官方标识不能指向两项有效法规；历史误关联通过审核更正和审计处理，不允许静默覆盖。

### 4.3 \`regulation_documents\` 与 \`regulation_versions\`

\`regulation_documents\` 表示一份官方材料/文件，不等同于法规身份：

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| regulation_id | uuid FK | 所属法规 |
| evidence_asset_id | uuid FK evidence_assets | 原始证据 |
| document_type | text | proposal / consultation / adopted_text / consolidated_text / amendment / corrigendum / repeal / guidance / annex / other |
| official_number | text | 文档编号 |
| title | text | 文件原始标题 |
| language | text | 文件语言 |
| published_on | date | 官方发布日期 |
| document_date | date | 文件签署/形成日期 |
| consultation_deadline | date | 仅作冗余展示；规范日期仍写 date_facts |
| is_official | boolean | 是否官方来源 |
| verification_status | text | pending / verified / disputed |
| metadata | jsonb | 页码、附件关系等 |
| created_at | timestamptz | |

\`regulation_versions\` 表示法规的正式文本/合并文本版本：

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| regulation_id | uuid FK | |
| version_label | text | 官方版本标识；无官方编号可空 |
| version_kind | text | original / amendment / consolidated / corrected / transitional |
| valid_from | date | 该版本法律效力开始日，可空 |
| valid_to | date | 该版本效力终止日，可空 |
| published_on | date | 公布日，可空 |
| content_sha256 | char(64) | 版本文本哈希，可空 |
| diff_from_version_id | uuid FK regulation_versions | 差异比较基线，可空 |
| change_summary | text | 版本变化摘要 |
| verification_status | text | pending / verified / disputed |
| created_at | timestamptz | |

关联表 \`regulation_version_documents(version_id, document_id, role)\`：
- 一次修订可能有正式文件、附件、勘误等多个文档。
- 一份文档也可能涉及多项法规。
- \`role\` 如 primary_text / annex / corrigendum / explanatory_note。

版本差异可存储 diff artifact 到对象存储，并在版本表扩展 \`diff_storage_key\`；不要把大段原文和 diff 塞进 jsonb。

### 4.4 \`regulation_events\`：生命周期事件

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| regulation_id | uuid FK | |
| event_type | text | proposed / consultation_opened / consultation_closed / adopted / published / amended / corrected / entered_into_force / applicable / transition_started / transition_ended / postponed / repealed / withdrawn / suspended / other |
| event_status | text | candidate / pending_review / verified / rejected / superseded |
| title | text | 事件标题 |
| description | text | 事实描述 |
| legal_effect | text | 有法律效力的变化说明，可空 |
| occurred_on | date | 事件法律/业务日期，可空 |
| occurred_precision | text | day / month / year / unknown |
| observed_at | timestamptz | AIHOT 发现时间 |
| verified_at | timestamptz | 核验时间 |
| verified_by | text | 核验人 |
| source_document_id | uuid FK | 主要文件，可空 |
| supersedes_event_id | uuid FK regulation_events | 被纠正/替代的旧事件，可空 |
| idempotency_key | text | 来源事件去重键 |
| payload | jsonb | 结构化补充字段 |
| created_at | timestamptz | |

唯一键建议：\`(regulation_id, idempotency_key)\`，idempotency_key 非空时生效。AI 生成的事件先 candidate；只有证据审核通过后才成为已发布时间线事件和订阅触发源。

### 4.5 \`regulation_date_facts\`：所有关键日期事实

不要只在 regulations 放一个 effective_date。一个法规可以有多个适用日期、不同条款分阶段生效、不同车型过渡期、意见截止日和延期日。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| regulation_id | uuid FK | |
| regulation_event_id | uuid FK | 可空，日期归属事件 |
| date_type | text | adopted_on / published_on / entered_into_force_on / applies_from / transition_deadline / consultation_deadline / repeal_on / other |
| date_value | date | 日期值 |
| date_precision | text | day / month / year / range / unknown |
| date_end | date | 日期范围结束，可空 |
| scope_description | text | 适用条款/车型/主体范围 |
| source_document_id | uuid FK | 证据文档 |
| verification_status | text | candidate / verified / disputed / superseded |
| verified_at / verified_by | timestamptz | |
| supersedes_date_fact_id | uuid FK regulation_date_facts | 更正旧日期 |
| created_at | timestamptz | |

更正日期必须新增一行并引用 supersedes_date_fact_id；不 UPDATE 覆盖旧日期。查询“当前有效日期”时按 verified、未被替代、适用范围和法律时间筛选。

### 4.6 \`regulation_relations\`：法规之间的法律关系

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| from_regulation_id | uuid FK | |
| to_regulation_id | uuid FK | |
| relation_type | text | amends / corrects / supplements / repeals / implements / transposes / consolidates / references / derogates / replaces |
| valid_from / valid_to | date | 关系有效时间 |
| verification_status | text | candidate / verified / disputed |
| source_document_id | uuid FK | 关系依据 |
| created_at | timestamptz | |

唯一键：\`(from_regulation_id, to_regulation_id, relation_type)\`。禁止自关联。方向语义固定：from 是发起变化/引用的一方，to 是被修改/引用的一方；文档中必须统一，不能按页面临时解释。

### 4.7 法规证据关联

使用 \`regulation_event_evidence(event_id, evidence_asset_id, capture_id, evidence_role, quote_locator, verification_status, verified_by, verified_at)\`。

- evidence_role：primary / supporting / contrary / context。
- quote_locator：页码、段落、HTML anchor、表格坐标等。
- \`capture_id\` 指向具体快照，避免同一个 URL 后来被替换后证据指向不明。
- 版本、日期事实、法规关系也分别建立对应 evidence join 表，或在其源文档 FK 上附带一个明确的 source_document 关联；关键法律事实建议保留可定位的 evidence link。

---

## 5. 汽车评价核心表结构

### 5.1 车辆身份层级

#### \`vehicle_brands\`

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 稳定品牌 ID |
| canonical_name | text | 规范品牌名 |
| parent_brand_id | uuid FK vehicle_brands | 集团/子品牌关系，可空 |
| status | text | active / inactive / merged |
| merged_into_id | uuid FK vehicle_brands | 错误重复品牌归并 |
| created_at / updated_at | timestamptz | |

#### \`vehicle_models\`

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| brand_id | uuid FK vehicle_brands | 主品牌 |
| canonical_name | text | 车系/车型系列 |
| model_code | text | 厂商内部车型代码，可空 |
| vehicle_class | text | passenger_car / suv / pickup / van / other |
| status | text | active / discontinued / merged |
| metadata | jsonb | |

同一品牌在不同市场的车型命名可能不同，不把 name 做全局唯一。

#### \`vehicle_generations\`

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | 代际 ID |
| model_id | uuid FK vehicle_models | |
| generation_code | text | 代号，如厂商/市场代号 |
| generation_name | text | |
| platform_code | text | 平台代号，可空 |
| launched_on / discontinued_on | date | |
| generation_note | text | |
| metadata | jsonb | |

#### \`vehicle_variants\`

一个 Variant 是评价适用性尽可能精确的车辆配置单元，不等于每一个销售 SKU 都必须建档。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| generation_id | uuid FK vehicle_generations | |
| market_id | uuid FK jurisdictions | 销售/评价市场 |
| model_year | smallint | 年款，可空但需明确 unknown 状态 |
| variant_code | text | 厂商/市场配置代码 |
| trim_name | text | 配置名称 |
| body_style | text | |
| powertrain | text | ICE / HEV / PHEV / BEV / FCEV / other |
| drivetrain | text | FWD / RWD / AWD / other |
| production_from / production_to | date | |
| safety_equipment | jsonb | 安全配置结构化快照 |
| specification | jsonb | 扩展参数 |
| identity_status | text | candidate / verified / disputed |
| created_at / updated_at | timestamptz | |

\`model_year\` 与生产日期不是同一概念，不能互相替代。配置差异会影响评级适用范围，必须尽可能结构化记录。

### 5.2 车辆名称和外部标识

使用 \`vehicle_aliases\`，避免把跨语言、跨市场别名写进单个 JSON：

- id uuid PK
- brand_id / model_id / generation_id / variant_id：四个可空 FK 中恰好一个非空
- market_id uuid FK jurisdictions，可空
- language text
- alias text
- normalized_alias text
- alias_type text：official / local_name / export_name / badge_engineered_name / former_name / code_name / other
- valid_from / valid_to date
- source_evidence_asset_id uuid FK，可空
- verification_status text

CHECK 约束确保四个目标 FK 恰好一个非空；唯一索引按目标、市场、语言和 normalized_alias 建立。别名可重复出现于不同市场，不能全球唯一。

### 5.3 评价机构与协议

#### \`assessment_organizations\`

- id uuid PK
- organization_id uuid FK organizations UNIQUE
- short_code text UNIQUE（如 euro_ncap、ancap、iihs、c_ncap、c_iasi、jncap、kncap）
- assessment_scope text
- official_url text
- status text
- metadata jsonb

#### \`assessment_protocols\`

- id uuid PK
- assessment_organization_id uuid FK
- protocol_code text
- protocol_name text
- protocol_family text
- description text
- UNIQUE(assessment_organization_id, protocol_code)

#### \`assessment_protocol_versions\`

- id uuid PK
- protocol_id uuid FK
- version_label text
- effective_from date
- effective_to date
- published_on date
- scoring_method text
- protocol_document_evidence_id uuid FK evidence_assets，可空
- protocol_rules jsonb
- verification_status text
- UNIQUE(protocol_id, version_label)

协议版本的适用时间是评价解释的重要维度。协议变化不代表所有旧车型自动重测。

#### \`assessment_metric_definitions\`

- id uuid PK
- protocol_version_id uuid FK
- metric_code text
- label text
- metric_group text
- unit text
- value_kind text：numeric / label / boolean / json
- display_order integer
- higher_is_better boolean，可空
- UNIQUE(protocol_version_id, metric_code)

用于描述某一协议版本的评分维度；不同机构的 metric_code 不强行统一成可比较分数。

### 5.4 \`assessments\`：一次具体评价记录

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| assessment_organization_id | uuid FK | 机构 |
| protocol_version_id | uuid FK | 实际使用协议版本 |
| tested_generation_id | uuid FK | 被测代际；与 tested_variant_id 至少一个存在 |
| tested_variant_id | uuid FK | 被测具体配置，可空 |
| assessment_reference | text | 机构评价编号/页面 ID |
| test_name | text | 机构公布的测试名称 |
| tested_on | date | 测试日期 |
| published_on | date | 评级发布日期 |
| status | text | draft / published / carried_forward / superseded / expired / withdrawn / disputed |
| overall_rating_label | text | 原始整体评级标签，如星级/奖项 |
| overall_rating_value | numeric | 仅当机构原始数值可量化时存 |
| rating_scale_label | text | 原始量表说明 |
| source_url | text | 官方结果页 |
| verification_status | text | candidate / needs_review / verified / disputed |
| verified_at / verified_by | timestamptz | |
| supersedes_assessment_id | uuid FK assessments | 后续评价取代关系 |
| raw_result | jsonb | 官方原始结构化结果备份 |
| created_at / updated_at | timestamptz | |

注意：
- \`overall_rating_label\` 是机构原始标签，不能转成一个 AIHOT 全球通用星级。
- 同一次评价可有多个结果维度，分项数据在 assessment_results。
- 若机构页面只公布年度 Award 而非碰撞测试星级，按其原始类型表达，不伪装成星级。

### 5.5 \`assessment_results\`

- id uuid PK
- assessment_id uuid FK
- metric_definition_id uuid FK assessment_metric_definitions，可空（当机构发布未建模指标）
- metric_code text
- value_numeric numeric，可空
- value_label text，可空
- value_boolean boolean，可空
- value_json jsonb，可空
- unit text，可空
- raw_value text
- display_order integer
- evidence_asset_id uuid FK evidence_assets，可空
- UNIQUE(assessment_id, metric_code)

结果必须保留原始值和单位。不能将百分比、分数、星级、奖项混在同一 numeric 字段比较。

### 5.6 \`assessment_applicabilities\`：评级适用范围

评级“测了哪辆车”和“评级适用于哪些销售车辆”不是一个概念，因此单独建表：

- id uuid PK
- assessment_id uuid FK
- vehicle_generation_id uuid FK，可空
- vehicle_variant_id uuid FK，可空
- market_id uuid FK jurisdictions
- model_year_from / model_year_to smallint
- production_from / production_to date
- equipment_conditions jsonb
- applicability_type text：tested_vehicle / extended_to / carried_forward_to / limited_scope
- verification_status text：candidate / verified / disputed / withdrawn
- source_evidence_asset_id uuid FK evidence_assets
- verified_at / verified_by
- created_at

CHECK：generation_id 或 variant_id 至少一个非空；若 variant_id 非空，服务层验证它属于 generation_id（如果两者都提供）。同一 Assessment 可以有多个适用范围。

### 5.7 \`assessment_events\`：评价生命周期

- id uuid PK
- assessment_id uuid FK
- event_type text：published / rating_extended / applicability_changed / retested / superseded / expired / withdrawn / corrected / protocol_transition / other
- event_status text：candidate / pending_review / verified / rejected / superseded
- occurred_on date
- observed_at timestamptz
- title / description text
- previous_assessment_id uuid FK，可空
- evidence_asset_id uuid FK，可空
- supersedes_event_id uuid FK，可空
- idempotency_key text
- payload jsonb
- verified_at / verified_by

这条时间线回答“评级是否延续、何时重新测试、何时失效”。不能仅用 assessments.status 覆盖历史。

### 5.8 评价证据与关系

- \`assessment_evidence(assessment_id, evidence_asset_id, capture_id, evidence_role, quote_locator, verification_status)\`
- \`assessment_event_evidence(event_id, evidence_asset_id, capture_id, evidence_role, quote_locator, verification_status)\`
- \`assessment_protocol_evidence(protocol_version_id, evidence_asset_id, capture_id, evidence_role, quote_locator, verification_status)\`

证据角色：official_result / protocol / press_release / test_report / correction / supporting / contrary。

法规与评价协议之间如需关联，建议建立 \`regulation_assessment_protocol_relations\`：
- id uuid PK
- regulation_id uuid FK regulations
- protocol_version_id uuid FK assessment_protocol_versions
- relation_type text：references / implements / informs / aligned_with / supersedes_requirement / other
- verification_status text
- evidence_asset_id uuid FK
- valid_from / valid_to date
- UNIQUE(regulation_id, protocol_version_id, relation_type)

只有官方文件或可信证据支持时才建立关系；不从“同属汽车安全”推断法律关联。

---

## 6. 统一订阅与投递表结构

### 6.1 订阅设计

一名用户可以有多条订阅；每条订阅有名称、目标集合、规则集合、渠道集合和投递日程。

#### \`subscription_definitions\`

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| user_id | bigint FK reader_users | 订阅拥有者 |
| name | text | 用户自定义名称 |
| description | text | |
| status | text | active / paused / archived |
| timezone | text | IANA 时区，如 Asia/Seoul；用户级默认值不能代替每条订阅设置 |
| quiet_hours | jsonb | 可空；静默时段，需校验跨午夜 |
| created_at / updated_at | timestamptz | |
| paused_at | timestamptz | |

#### \`subscription_targets\`：强类型关注目标

字段：
- id uuid PK
- subscription_id uuid FK
- target_type text
- regulation_id uuid FK regulations，可空
- vehicle_brand_id uuid FK vehicle_brands，可空
- vehicle_model_id uuid FK vehicle_models，可空
- vehicle_generation_id uuid FK vehicle_generations，可空
- vehicle_variant_id uuid FK vehicle_variants，可空
- assessment_organization_id uuid FK assessment_organizations，可空
- protocol_version_id uuid FK assessment_protocol_versions，可空
- story_id bigint FK stories，可空
- created_at timestamptz

CHECK 约束要求：
- 恰好一个目标 FK 非空（PostgreSQL \`num_nonnulls(...)=1\`）。
- target_type 与对应非空 FK 必须严格一致。
- 一个订阅中同一目标只能出现一次（分别建立 partial unique indexes，或使用分类型唯一索引）。
- 外键默认 RESTRICT；对象被合并时先重定向订阅目标，不允许 CASCADE 丢失用户关注。

这种设计比无外键的 \`target_type + target_id\` 多态引用更安全，也让后台能查清楚一个目标引用了哪些订阅。新增目标类型时增加 FK 列、CHECK 和索引迁移。

#### \`subscription_rules\`

- id uuid PK
- subscription_id uuid FK
- rule_name text
- event_types text[]：允许事件类型集合
- domains text[]：regulation / assessment / industry_story
- filters jsonb：辖区、机构、严重程度、车型市场、协议版本等扩展过滤
- rule_version integer
- enabled boolean
- created_at / updated_at

规则 JSON 必须由版本化 Zod schema 验证；数据库只保证 JSON 类型，不把未经校验的任意 JSON 当成安全规则。

#### \`subscription_schedules\`

- id uuid PK
- subscription_id uuid FK
- schedule_type text：immediate / daily / weekly / monthly
- local_time time，可空
- weekday smallint，可空
- monthday smallint，可空
- timezone text
- enabled boolean
- next_run_at timestamptz，可空（调度投影）
- created_at / updated_at

CHECK：
- immediate 不要求 local_time。
- daily 要求 local_time。
- weekly 要求 weekday + local_time。
- monthly 要求 monthday + local_time。
- weekday 采用 ISO 1-7；monthday 1-28/31 的策略要在代码中定义，推荐支持“当月最后一天”语义。
- next_run_at 是调度缓存，可重算，不是用户设置事实。

#### \`subscription_channels\`

- id uuid PK
- subscription_id uuid FK
- channel_type text：feishu / email / webhook（按实际开放顺序）
- destination_ref text，可空（引用用户已验证的目的地）
- status text：active / paused / invalid
- config jsonb：非敏感的展示/格式配置
- secret_ref text，可空：密钥管理系统引用，不存明文 access token / webhook secret
- verified_at timestamptz
- created_at / updated_at
- UNIQUE(subscription_id, channel_type, destination_ref)

同一订阅可以配置多个渠道。飞书目的地优先引用 reader_users 中已验证的 open_id/union_id，不复制用户敏感身份字段。邮件地址需要单独验证和退订能力。

### 6.2 领域事件与 Outbox

#### \`domain_events\`

领域事件是统一订阅的输入，不是新闻表。由法规、评价和 Story 领域服务在业务事务中写入 Outbox。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | uuid PK | |
| domain | text | regulation / assessment / industry_story |
| aggregate_type | text | regulation / regulation_event / assessment / vehicle / story |
| aggregate_id | text | 聚合根 ID 字符串；保留现有 Story bigint 兼容 |
| aggregate_version | integer | 聚合版本 |
| event_type | text | 明确事件名 |
| occurred_at | timestamptz | 领域事件发生时间 |
| observed_at | timestamptz | AIHOT 观察时间 |
| visibility | text | public / private / internal |
| payload | jsonb | 事件快照，不放敏感凭据 |
| published_at | timestamptz | Outbox 被 dispatcher 领取/发布时间 |
| created_at | timestamptz | |

唯一键：\`(domain, aggregate_type, aggregate_id, aggregate_version, event_type)\`。消费者使用事件 ID 幂等。payload schema 版本需单独字段 \`schema_version\`。

不要在抓取事务里直接调用飞书；事务只写业务事实和 domain_events，后台 dispatcher 负责匹配与队列化。

### 6.3 匹配、批次和投递

#### \`subscription_matches\`

- id uuid PK
- subscription_id uuid FK
- target_id uuid FK subscription_targets
- domain_event_id uuid FK domain_events
- match_reason jsonb
- matched_at timestamptz
- state text：matched / suppressed / queued / delivered / expired
- UNIQUE(subscription_id, target_id, domain_event_id)

保存“为什么命中”，便于 /admin 解释误报/漏报。匹配结果不等于已经投递。

#### \`delivery_batches\`

- id uuid PK
- subscription_channel_id uuid FK
- schedule_type text
- window_start / window_end timestamptz
- status text：pending / queued / sending / sent / partial / failed / unknown
- idempotency_key text UNIQUE
- payload_snapshot jsonb
- created_at / updated_at / sent_at

一次即时通知可以一个 batch 一个 item；日报/周报可把多条 matches 合并为一个 batch。

#### \`delivery_items\`

- id uuid PK
- delivery_batch_id uuid FK
- subscription_match_id uuid FK，可空（系统报告/旧报告兼容）
- report_id bigint FK reports，可空
- legacy_kind text，可空
- legacy_report_key text，可空
- payload_snapshot jsonb
- created_at timestamptz
- UNIQUE(delivery_batch_id, subscription_match_id)（对非空匹配项）

投递时固化标题、摘要、链接、事件版本、证据链接等快照；不能在历史投递页动态重算为当前事件内容。

#### \`channel_delivery_attempts\`

- id uuid PK
- delivery_item_id uuid FK
- attempt_no integer
- status text：pending / sending / sent / failed / skipped / unknown
- external_message_id text
- error_code text
- error_summary text
- started_at / finished_at timestamptz
- provider_response jsonb（严格过滤敏感字段）
- UNIQUE(delivery_item_id, attempt_no)

保留 unknown 状态语义：发送超时结果不确定时，不自动重复发送；先通过渠道查询/人工处理或安全重放策略解决。

### 6.4 Agent 私有授权表（按需启用）

公共 Agent/MCP 当前匿名只读，不需要凭据表。若要允许 Agent 代表用户创建/管理订阅，再增加：

- \`agent_clients(id, client_key, name, status, created_at, expires_at)\`
- \`agent_credentials(id, client_id, secret_hash, scopes text[], expires_at, revoked_at, last_used_at)\`：只存 hash，不存原始 API key。
- \`agent_user_grants(id, client_id, reader_user_id, scopes text[], granted_at, revoked_at)\`：用户授权某 Agent 代表自己。
- \`agent_access_logs(id, client_id, reader_user_id, action, scope, request_id, outcome, created_at)\`：不记录 token、完整隐私数据或不必要的 prompt。

第一期 Agent 仅开放已发布法规/评价的查询工具；订阅写操作放在认证和授权模型完成之后。Agent 不直接写业务表，只调用领域服务。

---

## 7. 主键、时间、状态和数据质量统一规范

### 7.1 主键规范

| 领域 | 主键策略 | 原因 |
|---|---|---|
| 新法规/车辆/评价/订阅/领域事件 | UUID | 稳定、可跨服务/导入、避免暴露顺序 ID |
| 现有 Story | bigint | 保持现有外键兼容 |
| 现有 Article | text | 保持现有 identity_key 与 URL 体系 |
| 现有 Reader/Admin | bigint | 不迁移登录身份 |

对外 API 可以使用 UUID，但仍需经过权限和公开范围判断；不能把“难猜 ID”当作授权。

### 7.2 时间字段规范

至少区分：

- \`source_published_at\`：来源宣称的发布时间。
- \`legal_occurred_on\` / \`tested_on\`：法规事件或测试的业务日期。
- \`valid_from / valid_to\`：法律/评级适用区间。
- \`observed_at\`：AIHOT 发现时间。
- \`verified_at\`：人工或权威核验时间。
- \`created_at / updated_at\`：数据库记录时间。

日期只有年/月时必须记录 precision，不能补成 1 月 1 日伪装精确日。跨时区调度使用 IANA timezone；数据库存 timestamptz，用户本地时刻另存 time + timezone。

### 7.3 状态与审核规范

法规事件、日期事实、法规关系、车型实体、评价结果、适用范围都要区分：
- 候选/待审核
- 已核验/已发布
- 有争议/被拒绝
- 被更正/被替代/撤销

状态变更应新增事件或版本记录；审计日志保存管理员 before/after/reason。对“法律状态已确认”“评级适用到某年款”等重要事实，必须有可定位的证据 capture。

### 7.4 JSONB 使用边界

JSONB 适合：
- 来源原始元数据、未标准化字段。
- 机构各自独特的测试项目原始结果。
- 规则配置的可扩展过滤条件。
- 原始响应快照（需脱敏和大小限制）。

JSONB 不适合：
- 稳定身份编号。
- 需要外键的实体关系。
- 高频筛选的法规状态/辖区/生效日期。
- 评价机构、协议版本、车型代际。
- 投递状态、幂等键、审核状态。

---

## 8. 索引、约束和查询性能设计

先保证正确性，再按真实查询计划添加索引；避免为每个字段机械建索引。

### 法规

- \`regulations(jurisdiction_id, lifecycle_status, updated_at DESC)\`
- \`regulation_identifiers(jurisdiction_id, scheme, normalized_value) UNIQUE\`
- \`regulation_events(regulation_id, occurred_on DESC)\`
- \`regulation_events(event_status, observed_at DESC)\`，对待审核队列使用 partial index
- \`regulation_date_facts(date_type, date_value)\`，只索引 verified 且未 superseded 的记录
- \`regulation_relations(from_regulation_id, relation_type)\`、\`(to_regulation_id, relation_type)\`

### 车辆评价

- \`vehicle_models(brand_id, canonical_name)\`
- \`vehicle_generations(model_id, generation_code)\`
- \`vehicle_variants(generation_id, market_id, model_year)\`
- \`vehicle_aliases(normalized_alias, market_id, language)\`
- \`assessment_protocol_versions(protocol_id, effective_from, effective_to)\`
- \`assessments(tested_variant_id, published_on DESC)\`
- \`assessments(protocol_version_id, published_on DESC)\`
- \`assessment_applicabilities(market_id, model_year_from, model_year_to)\`
- \`assessment_events(assessment_id, occurred_on DESC)\`

### 订阅与投递

- \`subscription_definitions(user_id, status, updated_at DESC)\`
- \`subscription_targets(subscription_id, target_type)\`
- 每个 typed target FK 建 partial index；每个 subscription + target 建 partial unique index
- \`domain_events(published_at, created_at)\` 的未发布 partial index
- \`subscription_matches(subscription_id, matched_at DESC)\`
- \`subscription_matches(domain_event_id)\`
- \`delivery_batches(status, created_at)\` 的待处理 partial index
- \`channel_delivery_attempts(delivery_item_id, attempt_no)\` UNIQUE

大表索引必须使用单独的 \`CREATE INDEX CONCURRENTLY IF NOT EXISTS\` 迁移。查询法规“未来生效日期”时，不应扫描所有事件再在应用层过滤。

---

## 9. 迁移总策略：Expand → Backfill → Verify → Switch → Contract

绝不采用“建新表、删除旧表、一次性导数据”的方式。每个领域分阶段上线，允许旧代码与新代码短期并存。

### Phase A：共享基础设施（先行）

目标：辖区、组织、证据原件和快照基础。

建议迁移文件规划（文件名仅为建议，执行前再次检查全仓唯一性）：

| 建议文件名 | 归属目录 | 单条 SQL 操作 |
|---|---|---|
| 0200_jurisdictions.sql | database/migrations | CREATE TABLE jurisdictions |
| 0201_organizations.sql | database/migrations | CREATE TABLE organizations |
| 0202_organization_names.sql | database/migrations | CREATE TABLE organization_names |
| 0203_evidence_assets.sql | database/migrations | CREATE TABLE evidence_assets |
| 0204_evidence_captures.sql | database/migrations | CREATE TABLE evidence_captures |
| 0205_evidence_indexes.sql | database/migrations | CREATE INDEX CONCURRENTLY（每个索引单独文件） |

如后续需为现有 sources/organizations 加 FK，先添加 NOT VALID，再单独 VALIDATE；不要为了“统一实体”一次性改写现有 source owner_entity_id。

### Phase B：法规领域

| 建议文件名 | 归属目录 | 内容 |
|---|---|---|
| 0210_regulations.sql | modules/regulation/migrations | regulations |
| 0211_regulation_identifiers.sql | 同上 | regulation_identifiers |
| 0212_regulation_documents.sql | 同上 | regulation_documents |
| 0213_regulation_versions.sql | 同上 | regulation_versions |
| 0214_regulation_events.sql | 同上 | regulation_events |
| 0215_regulation_date_facts.sql | 同上 | regulation_date_facts |
| 0216_regulation_relations.sql | 同上 | regulation_relations |
| 0217_regulation_event_evidence.sql | 同上 | event/evidence 关联 |
| 0218_regulation_version_current_fk.sql | 同上 | 添加 current_version_id FK（NOT VALID） |
| 0219_regulation_constraints_validate.sql | 同上 | 验证前序约束；实际每个约束单独文件 |
| 0220_regulation_indexes_*.sql | 同上 | 并发索引，每个索引独立文件 |

这里的文件是迁移规划清单，不是现在就创建空壳迁移。每个迁移必须有对应表结构、测试和部署说明。

### Phase C：汽车评价领域

新增模块目录建议：\`modules/vehicle-assessment-intelligence/\`，沿用模块边界（module/server/web/migrations/tests），按 site/modules 清单注册。

| 建议文件名 | 归属目录 | 内容 |
|---|---|---|
| 0230_vehicle_brands.sql | 新模块 migrations | vehicle_brands |
| 0231_vehicle_models.sql | 同上 | vehicle_models |
| 0232_vehicle_generations.sql | 同上 | vehicle_generations |
| 0233_vehicle_variants.sql | 同上 | vehicle_variants |
| 0234_vehicle_aliases.sql | 同上 | vehicle_aliases |
| 0235_assessment_organizations.sql | 同上 | assessment_organizations |
| 0236_assessment_protocols.sql | 同上 | assessment_protocols |
| 0237_assessment_protocol_versions.sql | 同上 | protocol_versions |
| 0238_assessment_metric_definitions.sql | 同上 | metric_definitions |
| 0239_assessments.sql | 同上 | assessments |
| 0240_assessment_results.sql | 同上 | assessment_results |
| 0241_assessment_applicabilities.sql | 同上 | assessment_applicabilities |
| 0242_assessment_events.sql | 同上 | assessment_events |
| 0243_assessment_evidence.sql | 同上 | 评价证据关联 |
| 0244_regulation_protocol_relations.sql | 同上 | 法规—协议关系 |

如果实际表关系需要增加 FK，先确认双方表已存在；不能在早期迁移里引用尚未创建的对象。编号和文件依赖应在实施 PR 中再次排序核验。

### Phase D：订阅与 Outbox

| 建议文件名 | 归属目录 | 内容 |
|---|---|---|
| 0250_domain_events.sql | database/migrations | domain_events/outbox |
| 0251_subscription_definitions.sql | modules/subscriptions/migrations | subscription_definitions |
| 0252_subscription_targets.sql | 同上 | 强类型 targets |
| 0253_subscription_rules.sql | 同上 | rules |
| 0254_subscription_schedules.sql | 同上 | schedules |
| 0255_subscription_channels.sql | 同上 | channels |
| 0256_subscription_matches.sql | 同上 | matches |
| 0257_delivery_batches.sql | 同上 | batches |
| 0258_delivery_items.sql | 同上 | items |
| 0259_channel_delivery_attempts.sql | 同上 | attempts |
| 0260_subscription_indexes_*.sql | 同上 | 并发索引，每个索引独立文件 |

注意：上述编号是依赖顺序草案；若 Outbox 事件表属于后台通用基础设施，应放核心迁移；若只服务业务模块，可放 subscriptions 模块，但写入端必须通过稳定接口发布，不能让领域模块依赖订阅模块内部实现。推荐由 backend 提供通用 Outbox 接口，domain_events 表放核心数据库迁移。

### Phase E：Agent 私有授权（后置）

仅在 Agent 需要代用户读写订阅时增加 agent_clients、agent_credentials、agent_user_grants、agent_access_logs。匿名只读 MCP 不需要为了“看起来完整”先建 API key 表。

### 迁移编号注意

当前全仓库迁移由文件名全局排序。未来不同模块不能各自从 0200 重复编号；应由架构基线维护唯一编号段或统一迁移编号登记表。新迁移执行前 CI 应检查所有目录的重复文件名、排序、单语句、索引类型与约束验证规范。

---

## 10. 旧数据迁移与双读切换

### 10.1 \`regulation_schedule\` 迁移

现有数据不能直接插入 verified regulations。建议：

1. 新法规表上线后，创建 \`regulation_import_candidates\`（可作为法规模块辅助表）：
   - id uuid PK
   - import_source text（固定 regulation_schedule）
   - legacy_key text
   - raw_payload jsonb
   - candidate_regulation_id uuid FK，可空
   - review_status text：pending / matched / rejected / imported
   - reviewed_by / reviewed_at
   - UNIQUE(import_source, legacy_key)
2. 用独立脚本分批导入旧表每一行，保留 code、title、effective_on、comment_deadline、source_url 原值。
3. 自动匹配只产生候选；没有官方辖区、编号、原文证据时不自动确认为正式 Regulation。
4. 管理员在 /admin/regulations/imports 审核，补充辖区、官方身份、官方证据后再创建 Regulation、DateFacts。
5. 对比导入数量、日期值、source_url 和人工记录；允许重复运行，不产生重复候选。
6. 新旧日期查询双读比对一段时间；新页面确认完整后切换到 verified date facts。
7. 旧表只读保留至少一个发布周期和备份周期，确认没有代码引用后再单独退役。

如果旧记录确实是人工确认的日期，也仍需将“人工录入”作为来源和验证证据类型保存；不能把旧表的 source_url 默认为权威法律原文。

### 10.2 \`reader_subscriptions\` 迁移

迁移映射：

- 每个 reader_subscriptions 行 → 一条名为“原有报告订阅”的 subscription_definition。
- enabled → definition.status active/paused。
- scope/categories/topics → 一条 versioned subscription_rule，保留原数组值。
- daily/weekly/monthly 为 true 的每项 → 对应一条 subscription_schedule。
- timezone 初始迁移使用旧系统实际固定时区 Asia/Shanghai；之后用户可以在订阅级调整。不得悄悄将旧订阅默认改为浏览器本地时区。
- Feishu channel 从 reader_users 已有 Feishu identity 建立；不复制 token 或 app secret。

步骤：
1. 新表建好，不改旧表。
2. 脚本以 user_id 为幂等键生成 subscription_definition；建立映射表 \`legacy_subscription_mappings(legacy_user_id UNIQUE, subscription_id UNIQUE, migrated_at)\`。
3. 将 category/topic 数组原样存档；由服务层映射新规则 schema，无法识别的 key 进入 migration warnings，不能静默丢弃。
4. 双写阶段先由旧逻辑继续发送，新匹配器仅 dry-run 记录命中；比较目标用户、频率和过滤结果。
5. 选定少量内部账号 shadow test；通过后按用户分批切换。
6. 每个用户只允许一个活跃的 legacy report subscription migration mapping，避免重复订阅导致双发。
7. 新旧发送逻辑必须有明确 feature flag 和唯一投递 owner，不能两个 sweep 同时正式投递。

### 10.3 \`reader_deliveries\` 迁移

旧投递台账是审计事实，不删除、不重建。

- 为每条旧 reader_deliveries 创建历史 delivery_batch。
- 建立一个 delivery_item，保留 kind、report_key、status、attempts、error、feishu_message_id、created_at、updated_at、sent_at。
- \`reports(kind,key)\` 可关联 report_id；若报告不存在，仍保留 legacy_kind/key 文本，不丢失历史。
- 原有 status 映射原样保留；unknown 仍然 unknown，不能重试成 pending。
- 迁移脚本以 legacy_delivery_id 唯一约束保证可重跑。
- 历史记录只读；新投递只写新台账。对账完成后旧表转为归档读取，不再由 sweep 写入。

### 10.4 Article 与证据迁移

不批量把所有 articles 复制为 evidence_assets。只对法规和评价领域真正引用的文章/官方材料按需创建 evidence_asset，并保留 article_id、source_id、URL、语言、时间和内容 hash。官方 PDF/HTML 原件需要单独保存 capture 和对象存储 key；Article 正文不一定等于官方文件原件。

---

## 11. 一致性、事务边界和业务写入流程

### 11.1 法规事件事务

一次法规事件审核通过时，在同一个 PostgreSQL 事务内：
1. 更新法规档案当前投影字段（如 lifecycle_status、current_version_id、verified_at）。
2. 将 RegulationEvent 从 pending_review 更新为 verified（事件记录不删除）。
3. 写入/确认 RegulationDateFacts、RegulationRelations 与证据关联。
4. 写入 audit_log before/after/reason。
5. 插入 domain_events Outbox 记录。

任何一步失败则整体回滚。Outbox dispatcher 只消费已提交事件。

### 11.2 评价记录事务

一次评价发布时：
1. 校验车型代际/版本身份和市场。
2. 校验 AssessmentProtocolVersion 对应机构和有效区间。
3. 写入 Assessment、Results、Applicabilities、Evidence。
4. 写入 AssessmentEvent published。
5. 写审计日志和 domain_events。
6. 事务提交后由订阅系统处理。

“延续评级”必须新增 AssessmentEvent 和适用范围记录，不能把原始测试日期/协议版本覆盖为新日期/新协议。

### 11.3 订阅投递事务

1. 领域服务提交 domain_events。
2. dispatcher 读取未发布事件并按批领取。
3. 匹配 subscription_targets + rules，写 subscription_matches（唯一键幂等）。
4. 按即时/定时计划建立 delivery_batches/items。
5. 写 channel_delivery_attempts 并提交队列任务。
6. worker 发送渠道消息，更新 attempt 和 batch 状态。

数据库 Outbox 与 pg-boss enqueue 若无法同事务，应采用可重试的 dispatcher 状态机：先持久化 delivery item，再 enqueue；worker/扫描器能找回未入队项目。不能只依赖进程内内存。

### 11.4 实体合并和删除

法规、品牌、车型、代际、配置均不做物理级联删除：
- 通过 merged_into_id 或 alias/redirect 记录保留旧身份。
- 订阅目标、Assessment Applicability 和历史事件不应被级联删除。
- 合并前校验两个对象的辖区/市场/外部标识、关联历史和证据。
- 合并后保留原始 ID 的查询重定向和审计轨迹。
- 删除操作默认软删除/停用；只有无引用、无历史且经过管理员确认才考虑物理删除。

---

## 12. /admin 数据库支持与权限设计

后台不需要为每个页面重复造一套业务表，但必须能支撑以下管理操作：

| 管理页面 | 主要读写表 | 高风险动作 |
|---|---|---|
| /admin/regulations | regulations、identifiers、documents、versions、events、date_facts、relations | 法规合并、法律状态确认、日期纠错、关系更正 |
| /admin/regulations/events | regulation_events、evidence joins、audit_log | 发布/拒绝/替代生命周期事件 |
| /admin/vehicles | brands、models、generations、variants、aliases | 车型/代际/配置合并 |
| /admin/assessments | assessments、results、applicabilities、events、evidence | 评级发布、适用范围扩展/撤销 |
| /admin/assessment-protocols | organizations、protocols、versions、metric_definitions | 协议版本生效期和评分维度修改 |
| /admin/subscriptions | definitions、targets、rules、schedules、channels | 代用户暂停、批量修改、重放投递 |
| /admin/deliveries | matches、batches、items、attempts | unknown 处理、重试/人工重放 |
| /admin/agents | agent_clients、credentials、grants、access_logs（后置） | 授权、撤销、scope 变更 |

现有 admin_users.role 目前只支持 admin。建议先保持现有管理员登录/allowlist 不动，增加应用层权限表：
- admin_roles
- admin_permissions
- admin_user_roles
- admin_role_permissions

初始角色：viewer、editor、reviewer、admin。把现有 admin 用户映射为 admin。权限检查在 API/service 层统一执行；数据库 audit_log 记录每次人工写入。不要把权限逻辑只放在前端隐藏按钮。

所有领域人工写入应通过事务 helper，将业务变更和 audit_log 放在同一事务中。建议 subject 命名：
- regulation:<uuid>
- regulation_event:<uuid>
- vehicle_variant:<uuid>
- assessment:<uuid>
- subscription:<uuid>
- delivery:<uuid>
- agent_client:<uuid>

---

## 13. 关键查询如何由结构支撑

### 法规问题

| 业务查询 | 数据路径 |
|---|---|
| 某国家/机构目前有哪些法规？ | jurisdictions → regulations → organizations |
| 某法规从草案到正式实施经历了什么？ | regulations → documents/versions/events/date_facts |
| 这次修订修改了哪项法规？ | regulation_relations + identifiers + evidence |
| 当前生效日期是什么，是否有勘误？ | verified regulation_date_facts + supersedes 链 |
| 这条法律状态依据什么？ | regulation_event_evidence → evidence_assets → evidence_captures |

### 汽车评价问题

| 业务查询 | 数据路径 |
|---|---|
| 某品牌有哪些车型？ | brands → models → generations → variants |
| 某车型在 Euro NCAP 历年结果？ | variants/generations → assessments → protocol_versions/results |
| 这个评级适用于哪些年款和配置？ | assessment_applicabilities |
| 改款后是否沿用旧评级？ | assessment_events + applicability + official evidence |
| 不同机构结果如何比较？ | 以机构原始 metric/label 并列，不做未经授权的统一换算 |

### 订阅问题

| 业务查询 | 数据路径 |
|---|---|
| 用户关注哪些法规？ | reader_users → definitions → typed targets → regulations |
| 哪个法规事件触发了通知？ | domain_events → matches → delivery_items |
| 为什么没有通知？ | subscription status/rules/channel + match/suppression + attempt 状态 |
| 某次飞书发送是否成功？ | delivery_batches → items → channel_delivery_attempts |
| Agent 代表用户创建了什么？ | agent grants/logs + subscription + audit_log |

---

## 14. 测试与上线验收

### 14.1 数据库约束测试

- regulation identifier 在辖区 + scheme + normalized_value 下唯一。
- 一个 regulation event 必须归属一个 regulation。
- 日期精度为 year/month 时不允许伪装精确日期；date_end 不早于 date_value。
- regulation relation 不允许自引用。
- 一个 vehicle_alias 只能绑定品牌、车型、代际、配置中的一个。
- variant 必须归属 generation；generation 必须归属 model。
- assessment 的 protocol_version 必须属于同一 assessment organization。
- assessment applicability 至少绑定 generation 或 variant；market 必须明确或标记待核验。
- 一个 subscription_target 恰好绑定一个真实目标 FK，target_type 与 FK 一致。
- 相同 subscription + target + domain_event 只能有一条 match。
- 同一个 delivery_item 的 attempt_no 唯一。
- domain_event 唯一键阻止同一聚合版本重复发事件。

### 14.2 迁移测试

- 空库从头执行全部迁移成功。
- 已有 dev schema 执行新迁移成功，不修改旧迁移文件。
- 所有迁移文件名全局唯一，按完整文件名排序。
- 单文件单 SQL 语句检查通过。
- 并发索引迁移可在模拟长查询/备份锁场景下安全失败并重试。
- 每个数据回填脚本可重复执行且结果不重复。
- 回填前后行数、状态分布、日期、投递历史可对账。
- 迁移中断后能从已记录的 migration 和幂等 backfill checkpoint 恢复。

### 14.3 业务验收

1. 同一法规的草案、正式文本、修订、勘误归属同一稳定 Regulation，文件和版本均可独立追溯。
2. 一项法规可有多项生效/适用日期；某条款的日期被勘误后旧日期仍可审计。
3. 多年无更新后出现新修订，仍可按官方标识关联。
4. 车型某次评级绑定机构、协议版本、测试日期、结果和适用范围。
5. 车型改款没有官方依据时不继承旧评级。
6. 协议更新不会自动生成车型新评级。
7. 一个用户可同时关注多个法规、车型、品牌或评价协议。
8. 用户暂停某条订阅后，该订阅不再产生新投递，其他订阅不受影响。
9. 同一事件重放不会重复匹配和重复发送。
10. unknown 发送状态不会被迁移或重试逻辑重置为 pending。
11. Agent 匿名只能查询公开已发布记录，不能修改数据。
12. 管理员更改法规状态、车型身份和评级适用范围时，before/after/reason/evidence 均可审计。

---

## 15. 实施顺序与交付边界

建议顺序：

**DB-0：冻结本设计**
- 评审 ERD、唯一约束、领域边界、迁移依赖。
- 再审查一次 dev 最新 migrations 和实际数据库 schema。
- 产出 SQL migration checklist 和 backfill dry-run 计划。

**DB-1：共享基础 + 法规核心**
- jurisdictions、organizations、evidence_assets/captures。
- regulations、identifiers、documents、versions、events、date_facts、relations。
- 完成法规候选导入和人工审核流程。

**DB-2：订阅底座**
- domain_events、subscription definitions/targets/rules/schedules/channels。
- matches、batches、items、attempts。
- 先 dry-run，再分批迁移 reader_subscriptions 和 reader_deliveries。

**DB-3：汽车评价**
- 车型层级、别名、机构、协议版本、评价、分项结果、适用范围、事件、证据。
- 先 Euro NCAP 数据闭环，再增加其他机构。

**DB-4：Agent 私有授权与 RBAC**
- 只读查询先复用现有 AgentAbility。
- 需要代表用户操作时才增加 agent credentials/grants。
- /admin 权限逐步从单一 admin 扩展到 viewer/editor/reviewer/admin。

### 本阶段明确不做

- 不修改或删除任何已发布 migration。
- 不直接对 dev 或生产数据库执行 DDL。
- 不把 regulation_schedule 全量自动确认为法规档案。
- 不删除 reader_subscriptions / reader_deliveries。
- 不在没有来源证据的情况下自动合并法规、车型或评级适用范围。
- 不把所有 Article 复制进 evidence_assets。
- 不提前开放 Agent 写权限。

**最终结论：** 这套数据库不是“法规表 + 车型表 + 订阅表”的简单叠加，而是以稳定领域身份、不可变证据快照、可审计生命周期事件、强类型订阅目标和可靠 Outbox 投递为核心。这样才能支持跨多年法规追踪、跨机构车型评价比较、/admin 人工治理，以及未来 Agent 安全接入，同时保留 AIHOT 当前的采集、热点、报告、飞书和用户体系。
