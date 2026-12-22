// 法规信源刷新引擎：统一的运行生命周期（claimRun → 队列/直接执行 → executeRun → 收尾裁剪），
// 支持整表（定时/手动）、所选行（batch_get + subset diff）、所选定文档（force 可选）。
import { audit } from "@aihot/backend/audit";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { sql, type Db } from "@aihot/backend/db";
import { enqueueOn } from "@aihot/backend/jobs/queue";
import { defineQueue } from "@aihot/backend/modules";
import type {
  AdminSourceTableRefreshResult,
  AdminSourceTableRun,
  AdminSourceTableRunScope,
  AdminSourceTableRunStatus,
  AdminSourceTableRunSummary,
  AdminSourceTableRunTrigger,
  BeforeJson,
} from "@aihot/contracts/admin";
import { syncConfig } from "./config.ts";
import { badRequest, conflict } from "./errors.ts";
import { tenantToken } from "./feishu.ts";
import { collectDocUrls, syncInterpretationDocs } from "./interpretations.ts";
import {
  fetchRecords,
  fetchRecordsByIds,
  mapRecords,
  markTableSyncFailure,
  markTableSyncSuccess,
  writeRows,
} from "./sync.ts";

export const STALE_RUN_MS = 30 * 60_000;
export const MAX_REFRESH_TARGETS = 50;
export const MAX_RUNS_KEPT = 200;
const ERROR_MAX = 500;

export interface RefreshTargets {
  record_ids?: string[];
  urls?: string[];
  force?: boolean;
}

export interface NormalizedRefreshInput {
  scope: AdminSourceTableRunScope;
  record_ids?: string[];
  urls?: string[];
  force?: boolean;
}

export interface RunRow {
  id: number;
  trigger_kind: AdminSourceTableRunTrigger;
  scope: AdminSourceTableRunScope;
  status: AdminSourceTableRunStatus;
  actor: string;
  targets: unknown;
  summary: AdminSourceTableRunSummary | null;
  error: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
}

function targetsOf(value: unknown): RefreshTargets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  return {
    ...(Array.isArray(raw.record_ids) ? { record_ids: raw.record_ids.filter((item): item is string => typeof item === "string") } : {}),
    ...(Array.isArray(raw.urls) ? { urls: raw.urls.filter((item): item is string => typeof item === "string") } : {}),
    ...(typeof raw.force === "boolean" ? { force: raw.force } : {}),
  };
}

export function toAdminRun(row: RunRow): BeforeJson<AdminSourceTableRun> {
  const targets = targetsOf(row.targets);
  const target_count =
    row.scope === "rows" ? (targets.record_ids?.length ?? 0) : row.scope === "docs" ? (targets.urls?.length ?? 0) : 0;
  return {
    id: row.id,
    trigger_kind: row.trigger_kind,
    scope: row.scope,
    status: row.status,
    actor: row.actor,
    target_count,
    summary: row.summary ?? null,
    error: row.error ?? null,
    created_at: row.created_at,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
  };
}

function scopeNoun(scope: AdminSourceTableRunScope, targetCount: number): string {
  if (scope === "table") return "刷新整表";
  if (scope === "rows") return `刷新 ${targetCount} 行`;
  return `刷新 ${targetCount} 篇文档`;
}

/** 把「已有活跃任务」格式化为 409 的 detail 文案。 */
export function activeRunMessage(row: RunRow): string {
  const run = toAdminRun(row);
  const started = row.started_at ?? row.created_at;
  return `已有刷新任务进行中：${scopeNoun(run.scope, run.target_count)}（开始于 ${beijingDate(started)} ${beijingTime(started)}）`;
}

/** 校验并规范化手动刷新输入；docs 的链接必须存在于本地文档表或信源行引用中。 */
export async function normalizeRefreshInput(input: unknown): Promise<NormalizedRefreshInput> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("请求体必须是 JSON 对象");
  const raw = input as Record<string, unknown>;
  const scope = raw.scope;
  if (scope !== "table" && scope !== "rows" && scope !== "docs") throw badRequest("scope 必须是 table / rows / docs");
  if (raw.force !== undefined && typeof raw.force !== "boolean") throw badRequest("force 必须是布尔值");
  const force = raw.force === true;
  const hasRecordIds = raw.record_ids !== undefined;
  const hasUrls = raw.urls !== undefined;
  if (scope === "table") {
    if (hasRecordIds || hasUrls || force) throw badRequest("整表刷新不接受 record_ids / urls / force 参数");
    return { scope: "table" };
  }
  if (scope === "rows") {
    if (hasUrls) throw badRequest("刷新所选行不接受 urls 参数");
    if (force) throw badRequest("刷新所选行不支持强制重抓正文");
    if (!Array.isArray(raw.record_ids)) throw badRequest("record_ids 必须是字符串数组");
    if (raw.record_ids.length === 0) throw badRequest("至少选择一个信源行");
    const ids: string[] = [];
    for (const item of raw.record_ids) {
      if (typeof item !== "string" || item.trim() === "") throw badRequest("record_ids 只能包含非空字符串");
      const id = item.trim();
      if (id.length > 200) throw badRequest("record_ids 中存在过长的记录 ID");
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length > MAX_REFRESH_TARGETS) throw badRequest(`一次最多刷新 ${MAX_REFRESH_TARGETS} 行`);
    return { scope: "rows", record_ids: ids };
  }
  if (hasRecordIds) throw badRequest("刷新所选文档不接受 record_ids 参数");
  if (!Array.isArray(raw.urls)) throw badRequest("urls 必须是字符串数组");
  if (raw.urls.length === 0) throw badRequest("至少选择一篇解读文档");
  const urls: string[] = [];
  for (const item of raw.urls) {
    if (typeof item !== "string" || item.trim() === "") throw badRequest("urls 只能包含非空字符串");
    const url = item.trim();
    if (url.length > 2000) throw badRequest("urls 中存在过长的链接");
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw badRequest("urls 中包含非法链接");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw badRequest("urls 只支持 http/https 链接");
    if (!urls.includes(url)) urls.push(url);
  }
  if (urls.length > MAX_REFRESH_TARGETS) throw badRequest(`一次最多刷新 ${MAX_REFRESH_TARGETS} 篇文档`);
  const [docs, rows] = await Promise.all([
    sql<{ url: string }[]>`SELECT url FROM source_table_docs WHERE url = ANY(${urls}::text[])`,
    sql<{ url: string | null }[]>`
      SELECT DISTINCT url FROM (
        SELECT regulation_interpretation_url AS url FROM source_table_rows WHERE regulation_interpretation_url = ANY(${urls}::text[])
        UNION ALL
        SELECT business_interpretation_url AS url FROM source_table_rows WHERE business_interpretation_url = ANY(${urls}::text[])
      ) refs`,
  ]);
  const known = new Set<string>([
    ...docs.map((row) => row.url),
    ...rows.map((row) => row.url).filter((url): url is string => Boolean(url)),
  ]);
  const unknown = urls.find((url) => !known.has(url));
  if (unknown) throw badRequest(`包含未知的解读文档链接：${unknown.slice(0, 120)}`);
  return { scope: "docs", urls, force };
}

interface ClaimInput {
  trigger_kind: AdminSourceTableRunTrigger;
  scope: AdminSourceTableRunScope;
  actor: string;
  targets: RefreshTargets;
}

/**
 * 单飞互斥：事务内 advisory lock，先把超过 30 分钟的活跃记录标记为 failed，再检查 queued/running；
 * 无冲突时插入一条 queued run；手动触发的 run 与 audit 在同一事务提交。
 */
export async function claimRun(input: ClaimInput): Promise<{ run: RunRow } | { conflict: RunRow }> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('source-table.refresh'))`;
    await tx`
      UPDATE source_table_refresh_runs
      SET status = 'failed', error = '超时：未在 30 分钟内完成', finished_at = now()
      WHERE status IN ('queued', 'running') AND created_at < now() - interval '30 minutes'`;
    const [active] = await tx<RunRow[]>`
      SELECT id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at FROM source_table_refresh_runs
      WHERE status IN ('queued', 'running')
      ORDER BY created_at DESC, id DESC LIMIT 1`;
    if (active) return { conflict: active };
    const [inserted] = await tx<RunRow[]>`
      INSERT INTO source_table_refresh_runs (trigger_kind, scope, status, actor, targets)
      VALUES (${input.trigger_kind}, ${input.scope}, 'queued', ${input.actor}, ${tx.json(input.targets as never)})
      RETURNING id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at`;
    if (input.trigger_kind === "manual") {
      const after: Record<string, unknown> = { runId: inserted!.id, scope: input.scope };
      if (input.scope === "rows") after.record_ids = input.targets.record_ids ?? [];
      if (input.scope === "docs") {
        after.urls = input.targets.urls ?? [];
        after.force = Boolean(input.targets.force);
      } else {
        after.force = false;
      }
      await audit(input.actor, "source-table.refresh", "source-table", null, null, after, { db: tx });
    }
    return { run: inserted! };
  });
}

async function pruneRuns(db: Db = sql): Promise<void> {
  await db`
    DELETE FROM source_table_refresh_runs
    WHERE id IN (
      SELECT id FROM source_table_refresh_runs ORDER BY created_at DESC, id DESC OFFSET ${MAX_RUNS_KEPT}
    )`;
}

async function finishRun(
  runId: number,
  status: AdminSourceTableRunStatus,
  summary: AdminSourceTableRunSummary | null,
  error: string | null,
): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`
      UPDATE source_table_refresh_runs
      SET status = ${status}, summary = ${summary ? tx.json(summary as never) : null},
          error = ${error ? error.slice(0, ERROR_MAX) : null}, finished_at = now()
      WHERE id = ${runId}`;
    await pruneRuns(tx);
  });
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, ERROR_MAX);
}

interface DocStageResult {
  total: number;
  processed: number;
  failed: number;
  firstError?: string;
}

async function syncDocsStage(
  urls: string[],
  force: boolean,
  progress: (summary: AdminSourceTableRunSummary) => Promise<void>,
): Promise<DocStageResult> {
  const unique = [...new Set(urls.map((url) => url.trim()).filter((url) => url !== ""))];
  if (unique.length === 0) return { total: 0, processed: 0, failed: 0 };
  await progress({ phase: "sync-docs", processed: 0, total: unique.length });
  try {
    const result = await syncInterpretationDocs(unique, {
      force,
      onProgress: async (done, total) => {
        await progress({ phase: "sync-docs", processed: done, total });
      },
    });
    const firstError = result.results.find((item) => !item.ok)?.error;
    return { total: unique.length, processed: result.processed, failed: result.failed, ...(firstError ? { firstError } : {}) };
  } catch (error) {
    return { total: unique.length, processed: 0, failed: unique.length, firstError: errorMessage(error) };
  }
}

/** 执行一条已 claim 的 run；重复投递且已是终态时 no-op。不向队列抛错，失败写进 run 与必要的水位。 */
export async function executeRun(runId: number): Promise<void> {
  // 只领取 queued 的任务，或回收超过 30 分钟仍标记 running 的孤儿（崩溃后队列重投）；
  // 仍在运行中的任务重复投递时直接 no-op，避免两个 worker 同时执行。
  const [run] = await sql<RunRow[]>`
    UPDATE source_table_refresh_runs SET status = 'running', started_at = now()
    WHERE id = ${runId}
      AND (status = 'queued' OR (status = 'running' AND started_at < now() - interval '30 minutes'))
    RETURNING id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at`;
  if (!run) return;
  const cfg = syncConfig();
  const targets = targetsOf(run.targets);
  let finalStatus: AdminSourceTableRunStatus = "failed";
  let summary: AdminSourceTableRunSummary | null = null;
  let error: string | null = null;
  const progress = async (next: AdminSourceTableRunSummary) => {
    summary = next;
    await sql`UPDATE source_table_refresh_runs SET summary = ${sql.json(next as never)} WHERE id = ${runId}`.catch(() => {});
  };

  try {
    if (run.scope === "docs") {
      const docs = await syncDocsStage(targets.urls ?? [], targets.force === true, progress);
      summary = { docs: { total: docs.total, processed: docs.processed, failed: docs.failed } };
      if (docs.failed === 0) {
        finalStatus = "ok";
        error = null;
      } else if (docs.processed === 0) {
        finalStatus = "failed";
        error = (docs.firstError ?? "全部文档刷新失败").slice(0, ERROR_MAX);
      } else {
        finalStatus = "partial";
        error = null;
      }
    } else if (!cfg.configured) {
      throw new Error("FEISHU_SOURCE_TABLE_APP_TOKEN / FEISHU_SOURCE_TABLE_TABLE_ID 未配置");
    } else if (run.scope === "rows") {
      const ids = targets.record_ids ?? [];
      await progress({ phase: "fetch-rows", processed: 0, total: 1 });
      const token = await tenantToken();
      const { records } = await fetchRecordsByIds(token, cfg.appToken!, cfg.tableId!, ids);
      const others = await sql<{ slug: string }[]>`SELECT slug FROM source_table_rows WHERE NOT (record_id = ANY(${ids}::text[]))`;
      const taken = new Set(others.map((row) => row.slug));
      const rows = mapRecords(records, taken);
      await progress({ phase: "write-rows", processed: 0, total: 1 });
      const diff = await writeRows(rows, { mode: "subset", requestedIds: ids });
      const docs = await syncDocsStage(collectDocUrls(rows), false, progress);
      finalStatus = docs.failed === 0 ? "ok" : "partial";
      summary = { rows: diff, docs: { total: docs.total, processed: docs.processed, failed: docs.failed } };
      error = null;
    } else {
      await progress({ phase: "fetch-rows", processed: 0, total: 1 });
      const token = await tenantToken();
      const records = await fetchRecords(token, cfg.appToken!, cfg.tableId!);
      if (records.length === 0) throw new Error("飞书返回 0 条记录，已放弃写入（避免清空本地镜像）");
      const rows = mapRecords(records);
      await progress({ phase: "write-rows", processed: 0, total: 1 });
      const at = new Date().toISOString();
      const diff = await writeRows(rows, { mode: "snapshot" });
      await markTableSyncSuccess(at, rows.length, diff);
      const docs = await syncDocsStage(collectDocUrls(rows), false, progress);
      finalStatus = docs.failed === 0 ? "ok" : "partial";
      summary = { rows: diff, docs: { total: docs.total, processed: docs.processed, failed: docs.failed } };
      error = null;
    }
  } catch (caught) {
    const message = errorMessage(caught);
    finalStatus = "failed";
    error = message;
    if (run.scope === "table") await markTableSyncFailure(message).catch(() => {});
  }
  await finishRun(runId, finalStatus, summary, error);
}

/** 定时整表入口：已有活跃任务时记录一条 skipped run（不改水位），否则直接执行。 */
export async function runScheduledTableSync(): Promise<void> {
  const claimed = await claimRun({ trigger_kind: "schedule", scope: "table", actor: "worker", targets: {} });
  if ("conflict" in claimed) {
    await sql`
      INSERT INTO source_table_refresh_runs (trigger_kind, scope, status, actor, targets, summary, created_at, finished_at)
      VALUES ('schedule', 'table', 'skipped', 'worker', ${sql.json({} as never)},
              ${sql.json({ reason: "已有刷新任务进行中" } as never)}, now(), now())`;
    await pruneRuns().catch(() => {});
    return;
  }
  await executeRun(claimed.run.id);
}

/** 手动刷新：校验 → 部署级开关/配置检查 → claim（冲突 409）→ 入队；入队失败把 run 标 failed 并抛 500。 */
export async function requestManualRefresh(input: unknown, actor: string): Promise<BeforeJson<AdminSourceTableRefreshResult>> {
  const normalized = await normalizeRefreshInput(input);
  const cfg = syncConfig();
  if (!cfg.enabled) throw conflict("部署级开关已关闭，无法刷新");
  if (!cfg.configured) throw conflict("未配置飞书，无法刷新");
  const targets: RefreshTargets =
    normalized.scope === "rows"
      ? { record_ids: normalized.record_ids ?? [] }
      : normalized.scope === "docs"
        ? { urls: normalized.urls ?? [], force: normalized.force === true }
        : {};
  const claimed = await claimRun({ trigger_kind: "manual", scope: normalized.scope, actor, targets });
  if ("conflict" in claimed) throw conflict(activeRunMessage(claimed.conflict));
  const run = claimed.run;
  try {
    await enqueueOn(REFRESH_QUEUE, { runId: run.id });
  } catch (caught) {
    const message = `入队失败：${caught instanceof Error ? caught.message : String(caught)}`.slice(0, ERROR_MAX);
    await sql`
      UPDATE source_table_refresh_runs
      SET status = 'failed', error = ${message}, finished_at = now()
      WHERE id = ${run.id} AND status = 'queued'`.catch(() => {});
    throw new Error(message);
  }
  const [fresh] = await sql<RunRow[]>`SELECT id, trigger_kind, scope, status, actor, targets, summary, error, created_at, started_at, finished_at FROM source_table_refresh_runs WHERE id = ${run.id}`;
  return { run: toAdminRun(fresh ?? run) };
}

export const REFRESH_QUEUE = defineQueue<{ runId: number }>({
  name: "source-table.refresh",
  options: { policy: "short", retryLimit: 1, retryDelay: 30, expireInSeconds: 1800 },
  worker: { batchSize: 1, pollingIntervalSeconds: 2 },
  run: async (jobs) => {
    for (const job of jobs) await executeRun(job.runId);
    return { done: jobs.length };
  },
});
