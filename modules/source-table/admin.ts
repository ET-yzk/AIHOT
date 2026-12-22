// 法规信源后台管理台的数据查询与命令（/api/admin/source-table* 经 serverModules 的 sourceTableAdmin 插槽调用）。
import { audit } from "@aihot/backend/audit";
import { sql } from "@aihot/backend/db";
import type { SourceTableAdmin } from "@aihot/backend/modules";
import type {
  AdminSourceTableConfig,
  AdminSourceTableDoc,
  AdminSourceTableQuery,
  AdminSourceTableRefreshInput,
  AdminSourceTableRefreshResult,
  AdminSourceTableResponse,
  AdminSourceTableRow,
  AdminSourceTableSchedule,
  AdminSourceTableScheduleInput,
  BeforeJson,
} from "@aihot/contracts/admin";
import { SOURCE_TABLE_NAME, maskToken, syncConfig } from "./config.ts";
import { conflict } from "./errors.ts";
import { requestManualRefresh, toAdminRun, type RunRow } from "./refresh.ts";
import {
  effectiveSchedule,
  nextRunsFor,
  readScheduleSetting,
  validateScheduleInput,
  writeScheduleSetting,
  type EffectiveSourceTableSchedule,
} from "./schedule.ts";
import { syncState } from "./sync.ts";

const ROWS_PAGE_SIZE = 25;
const RUNS_PAGE_SIZE = 20;
const DOCS_LIMIT = 500;

type Fragment = ReturnType<typeof sql>;

interface RowDb {
  record_id: string;
  slug: string;
  code: string | null;
  title: string;
  region: string | null;
  lifecycle: string | null;
  publish_org: string | null;
  vehicle_class: string | null;
  regulation_interpretation_state: string | null;
  business_interpretation_state: string | null;
  regulation_interpretation_url: string | null;
  business_interpretation_url: string | null;
  published_on: string | null;
  effective_on: string | null;
  checked_on: string | null;
  updated_on: string | null;
  created_on: string | null;
}

interface DocDb {
  url: string;
  title: string | null;
  revision_id: string | null;
  has_body: boolean;
  ready: boolean;
  synced_at: Date | string | null;
  attempted_at: Date | string | null;
  error: string | null;
  comment_count: number;
}

function clampPage(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.min(Math.max(1, Math.floor(value)), 10_000);
}

function likePattern(q: string): string {
  return `%${q.replace(/[%_\\]/g, (char) => "\\" + char)}%`;
}

function scheduleView(effective: EffectiveSourceTableSchedule): BeforeJson<AdminSourceTableSchedule> {
  return {
    enabled: effective.enabled,
    cron: effective.cron,
    effective_cron: effective.effectiveCron,
    source: effective.source,
    deploy_enabled: effective.deployEnabled,
    updated_at: effective.updatedAt,
    updated_by: effective.updatedBy,
    next_runs: nextRunsFor(effective.effectiveCron, 3),
  };
}

function configView(cfg: ReturnType<typeof syncConfig>): AdminSourceTableConfig {
  return {
    table_name: SOURCE_TABLE_NAME,
    app_token_masked: maskToken(cfg.appToken),
    table_id: cfg.tableId,
    web_url: cfg.webUrl,
    deploy_enabled: cfg.enabled,
    default_cron: cfg.cron,
  };
}

export async function overview(query: AdminSourceTableQuery): Promise<BeforeJson<AdminSourceTableResponse>> {
  const cfg = syncConfig();
  const requestedPage = clampPage(query.page);
  const requestedRunPage = clampPage(query.runPage);
  const q = (query.q ?? "").trim().slice(0, 120);
  const like = q === "" ? null : likePattern(q);
  const region = (query.region ?? "").trim().slice(0, 120) || null;
  const interpretation =
    query.interpretation === "all" || query.interpretation === "none" || query.interpretation === "regulation" || query.interpretation === "business"
      ? query.interpretation
      : undefined;

  const parts: Fragment[] = [];
  if (like) parts.push(sql`(code ILIKE ${like} OR title ILIKE ${like} OR record_id ILIKE ${like})`);
  if (region) parts.push(sql`region = ${region}`);
  if (interpretation === "regulation") {
    parts.push(sql`((regulation_interpretation_state IS NOT NULL AND regulation_interpretation_state NOT IN ('', '未解读')) OR regulation_interpretation_url IS NOT NULL)`);
  }
  if (interpretation === "business") {
    parts.push(sql`((business_interpretation_state IS NOT NULL AND business_interpretation_state NOT IN ('', '未解读')) OR business_interpretation_url IS NOT NULL)`);
  }
  if (interpretation === "none") {
    parts.push(sql`(regulation_interpretation_state IS NULL OR regulation_interpretation_state IN ('', '未解读')) AND regulation_interpretation_url IS NULL AND (business_interpretation_state IS NULL OR business_interpretation_state IN ('', '未解读')) AND business_interpretation_url IS NULL`);
  }
  const where: Fragment = parts.length === 0 ? sql`` : sql`WHERE ${parts.reduce((a, c) => sql`${a} AND ${c}`)}`;

  const [
    rowCount,
    filteredCount,
    regions,
    docCounts,
    commentCount,
    docRows,
    docRefs,
    runsTotal,
    activeRows,
    state,
    effective,
  ] = await Promise.all([
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_rows`,
    sql<{ total: number }[]>`SELECT count(*)::int AS total FROM source_table_rows ${where}`,
    sql<{ region: string }[]>`
      SELECT region FROM source_table_rows
      WHERE region IS NOT NULL AND region <> ''
      GROUP BY region ORDER BY count(*) DESC, region ASC`,
    sql<{ docs: number; ready: number; failed: number }[]>`
      SELECT count(*)::int AS docs,
        count(*) FILTER (WHERE content_html IS NOT NULL AND error IS NULL)::int AS ready,
        count(*) FILTER (WHERE error IS NOT NULL)::int AS failed
      FROM source_table_docs`,
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_doc_comments`,
    sql<DocDb[]>`
      SELECT d.url, d.title, d.revision_id,
        (d.content_html IS NOT NULL) AS has_body,
        (d.content_html IS NOT NULL AND d.error IS NULL) AS ready,
        d.synced_at, d.attempted_at, d.error,
        COALESCE(c.n, 0)::int AS comment_count
      FROM source_table_docs d
      LEFT JOIN (
        SELECT url, count(*)::int AS n FROM source_table_doc_comments GROUP BY url
      ) c ON c.url = d.url
      ORDER BY d.url ASC
      LIMIT ${DOCS_LIMIT}`,
    sql<{ url: string | null; record_id: string; code: string | null }[]>`
      SELECT DISTINCT url, record_id, code FROM (
        SELECT regulation_interpretation_url AS url, record_id, code FROM source_table_rows WHERE regulation_interpretation_url IS NOT NULL
        UNION ALL
        SELECT business_interpretation_url AS url, record_id, code FROM source_table_rows WHERE business_interpretation_url IS NOT NULL
      ) refs`,
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_refresh_runs`,
    sql<RunRow[]>`
      SELECT id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at FROM source_table_refresh_runs
      WHERE status IN ('queued', 'running')
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    syncState(),
    effectiveSchedule(),
  ]);

  const rowTotal = rowCount[0]?.n ?? 0;
  const rowTotalMatched = filteredCount[0]?.total ?? 0;
  const rowPageCount = Math.max(1, Math.ceil(rowTotalMatched / ROWS_PAGE_SIZE));
  const rowPage = Math.min(requestedPage, rowPageCount);
  const runsCount = runsTotal[0]?.n ?? 0;
  const runPageCount = Math.max(1, Math.ceil(runsCount / RUNS_PAGE_SIZE));
  const runPage = Math.min(requestedRunPage, runPageCount);

  const [rows, runRows] = await Promise.all([
    sql<RowDb[]>`
      SELECT record_id, slug, code, title, region, lifecycle, publish_org, vehicle_class,
        regulation_interpretation_state, business_interpretation_state,
        regulation_interpretation_url, business_interpretation_url,
        published_on::text AS published_on, effective_on::text AS effective_on,
        checked_on::text AS checked_on, updated_on::text AS updated_on, created_on::text AS created_on
      FROM source_table_rows ${where}
      ORDER BY updated_on DESC NULLS LAST, record_id ASC
      LIMIT ${ROWS_PAGE_SIZE} OFFSET ${(rowPage - 1) * ROWS_PAGE_SIZE}`,
    sql<RunRow[]>`
      SELECT id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at FROM source_table_refresh_runs
      ORDER BY created_at DESC, id DESC
      LIMIT ${RUNS_PAGE_SIZE} OFFSET ${(runPage - 1) * RUNS_PAGE_SIZE}`,
  ]);

  const refsByUrl = new Map<string, Map<string, string>>();
  for (const ref of docRefs) {
    if (!ref.url) continue;
    let map = refsByUrl.get(ref.url);
    if (!map) {
      map = new Map();
      refsByUrl.set(ref.url, map);
    }
    map.set(ref.record_id, ref.code ?? ref.record_id);
  }
  const docs: BeforeJson<AdminSourceTableDoc>[] = docRows.map((doc) => {
    const refs = refsByUrl.get(doc.url);
    return {
      url: doc.url,
      title: doc.title,
      revision_id: doc.revision_id,
      ready: Boolean(doc.ready),
      has_body: Boolean(doc.has_body),
      synced_at: doc.synced_at,
      attempted_at: doc.attempted_at,
      error: doc.error,
      comment_count: doc.comment_count,
      linked_rows: refs?.size ?? 0,
      linked_codes: refs ? [...refs.values()].sort((a, b) => a.localeCompare(b)) : [],
    };
  });

  const items: AdminSourceTableRow[] = rows.map((row) => ({
    record_id: row.record_id,
    slug: row.slug,
    code: row.code,
    title: row.title,
    region: row.region,
    lifecycle: row.lifecycle,
    publish_org: row.publish_org,
    vehicle_class: row.vehicle_class,
    regulation_interpretation_state: row.regulation_interpretation_state,
    business_interpretation_state: row.business_interpretation_state,
    regulation_interpretation_url: row.regulation_interpretation_url,
    business_interpretation_url: row.business_interpretation_url,
    published_on: row.published_on,
    effective_on: row.effective_on,
    checked_on: row.checked_on,
    updated_on: row.updated_on,
    created_on: row.created_on,
  }));

  return {
    configured: cfg.configured,
    deploy_enabled: cfg.enabled,
    feishu_web_url: cfg.webUrl,
    missing_env: cfg.missingEnv,
    config: configView(cfg),
    overview: {
      rows: rowTotal,
      docs: docCounts[0]?.docs ?? 0,
      docs_ready: docCounts[0]?.ready ?? 0,
      docs_failed: docCounts[0]?.failed ?? 0,
      comments: commentCount[0]?.n ?? 0,
      last_sync: {
        status: state.status,
        at: state.at,
        last_ok_at: state.lastOkAt,
        rows: state.rows,
        created: state.created,
        updated: state.updated,
        removed: state.removed,
        error: state.error,
        every: state.every,
      },
    },
    schedule: scheduleView(effective),
    active_run: activeRows[0] ? toAdminRun(activeRows[0]) : null,
    rows: {
      items,
      page: rowPage,
      page_size: ROWS_PAGE_SIZE,
      total: rowTotalMatched,
      has_more: rowPage * ROWS_PAGE_SIZE < rowTotalMatched,
      regions: regions.map((row) => row.region),
    },
    docs,
    runs: {
      items: runRows.map(toAdminRun),
      page: runPage,
      page_size: RUNS_PAGE_SIZE,
      total: runsCount,
      has_more: runPage * RUNS_PAGE_SIZE < runsCount,
    },
  };
}

export async function saveSchedule(input: AdminSourceTableScheduleInput, actor: string): Promise<BeforeJson<AdminSourceTableSchedule>> {
  const validated = validateScheduleInput(input);
  const cfg = syncConfig();
  if (!cfg.enabled) throw conflict("部署级开关已关闭，后台无法启用自动同步");
  const nowIso = new Date().toISOString();
  await sql.begin(async (tx) => {
    const previous = await readScheduleSetting(tx);
    const before = {
      enabled: previous?.enabled ?? true,
      cron: previous?.cron ?? cfg.cron,
      source: previous ? "settings" : "env",
      updatedAt: previous?.updatedAt ?? null,
      updatedBy: previous?.updatedBy ?? null,
    };
    const after = {
      enabled: validated.enabled,
      cron: validated.cron,
      source: "settings",
      updatedAt: nowIso,
      updatedBy: actor,
    };
    await writeScheduleSetting({ cron: validated.cron, enabled: validated.enabled, updatedAt: nowIso, updatedBy: actor }, actor, tx);
    await audit(actor, "source-table.schedule", "source-table", validated.reason, before, after, { db: tx });
  });
  return scheduleView(await effectiveSchedule());
}

export async function requestRefresh(
  input: AdminSourceTableRefreshInput,
  actor: string,
): Promise<BeforeJson<AdminSourceTableRefreshResult>> {
  return requestManualRefresh(input, actor);
}

export const sourceTableAdmin: SourceTableAdmin = {
  overview,
  saveSchedule,
  requestRefresh,
};
