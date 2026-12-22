// Feishu 多维表格「信源表_v2.0」→ Postgres 的入站镜像 (docs/implement/source-table/03-实现方案.md §3).
// 页面和 /api/site/source-table 只读数据库，不请求飞书；只有本文件（表同步）和 interpretations.ts
// （解读文档快照）会发出外部请求。A table run either replaces every row or changes nothing.
import { isDeepStrictEqual } from "node:util";
import { beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { everyLabel, syncConfig } from "./config.ts";
import { FEISHU_API } from "./feishu.ts";
import { effectiveSchedule } from "./schedule.ts";

export { everyLabel, syncConfig } from "./config.ts";
export type { SourceTableConfig } from "./config.ts";

const PAGE_SIZE = 500;
/** A full table is 104 rows; anything past this means the id points at something else. */
const MAX_ROWS = 5000;
const WATERMARK_KEY = "source_table.sync";
const LOCK_KEY = "source-table.sync";
const RUNS_KEPT = 5;

export type SourceTableSyncStatus = "ok" | "failed" | "never" | "disabled" | "unconfigured";

export interface SourceTableRun {
  at: string;
  ok: boolean;
  rows: number;
  error?: string;
}

export interface SourceTableWatermark {
  status: SourceTableSyncStatus;
  /** When the last run finished, successful or not. */
  at: string | null;
  /** When the last run that wrote rows finished; the page's 「信源同步于」. */
  lastOkAt: string | null;
  rows: number;
  created: number;
  updated: number;
  removed: number;
  error: string | null;
  /** Newest first, at most RUNS_KEPT. */
  runs: SourceTableRun[];
}

export interface SourceTableRow {
  recordId: string;
  slug: string;
  code: string | null;
  title: string;
  region: string | null;
  lifecycle: string | null;
  businessCategories: string[];
  productFunctions: string[];
  certType: string | null;
  publishOrg: string | null;
  applyCountries: string[];
  vehicleTypes: string | null;
  vehicleClass: string | null;
  publishedOn: string | null;
  revisedOn: string | null;
  effectiveOn: string | null;
  commentDeadline: string | null;
  reportDeadline: string | null;
  originUrl: string | null;
  archivedState: string | null;
  originMode: string | null;
  corroboration: string | null;
  corroborationPolicy: string | null;
  subscriptionState: string | null;
  regulationInterpretationState: string | null;
  businessInterpretationState: string | null;
  owners: string[];
  regulationInterpretationUrl: string | null;
  businessInterpretationUrl: string | null;
  summary: string | null;
  impact: string | null;
  sourceT1: string | null;
  sourceT2: string | null;
  sourceT3: string | null;
  checkedOn: string | null;
  createdOn: string | null;
  updatedOn: string | null;
  raw: Record<string, unknown>;
}

// --- Feishu -----------------------------------------------------------------------------------------

interface FeishuRecord {
  record_id: string;
  fields: Record<string, unknown>;
}

interface FeishuListResponse {
  code: number;
  msg?: string;
  data?: { items?: FeishuRecord[]; has_more?: boolean; page_token?: string };
}

export async function fetchRecords(token: string, appToken: string, tableId: string): Promise<FeishuRecord[]> {
  const out: FeishuRecord[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
    if (pageToken) query.set("page_token", pageToken);
    const res = await fetch(`${FEISHU_API}/bitable/v1/apps/${appToken}/tables/${tableId}/records/search?${query}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    const json = (await res.json()) as FeishuListResponse;
    if (json.code !== 0) throw new Error(`读多维表格失败：${json.msg ?? json.code}`);
    out.push(...(json.data?.items ?? []));
    if (!json.data?.has_more || !json.data.page_token) break;
    pageToken = json.data.page_token;
    if (out.length > MAX_ROWS) throw new Error(`记录数超过 ${MAX_ROWS}，表的 id 可能指错了`);
  }
  return out;
}

/** 按记录 ID 取数（batch_get，每批 100 条）：返回存在的记录与缺失的 ID（缺失视为飞书已删除）。 */
export async function fetchRecordsByIds(
  token: string,
  appToken: string,
  tableId: string,
  recordIds: string[],
): Promise<{ records: FeishuRecord[]; missingIds: string[] }> {
  const requested = [...new Set(recordIds)];
  const records: FeishuRecord[] = [];
  for (let offset = 0; offset < requested.length; offset += 100) {
    const chunk = requested.slice(offset, offset + 100);
    const res = await fetch(`${FEISHU_API}/bitable/v1/apps/${appToken}/tables/${tableId}/records/batch_get`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ record_ids: chunk }),
    });
    const json = (await res.json()) as {
      code: number;
      msg?: string;
      data?: { records?: FeishuRecord[]; items?: FeishuRecord[] };
    };
    if (json.code !== 0) throw new Error(`读多维表格失败：${json.msg ?? json.code}`);
    records.push(...(json.data?.records ?? json.data?.items ?? []));
  }
  const returned = new Set(records.map((record) => record.record_id));
  return { records, missingIds: requested.filter((id) => !returned.has(id)) };
}

// --- Mapping ----------------------------------------------------------------------------------------

/** 富文本字段回来是 [{ text }]；偶尔是裸字符串（导出文件）。 */
function textOf(value: unknown): string | null {
  if (typeof value === "string") return blank(value);
  if (Array.isArray(value)) {
    const joined = value.map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text ?? "") : "")).join("").trim();
    return blank(joined);
  }
  return null;
}

function selectOf(value: unknown): string | null {
  if (typeof value === "string") return blank(value);
  if (Array.isArray(value)) return textOf(value);
  if (value && typeof value === "object" && "text" in value) return blank(String((value as { text: unknown }).text ?? ""));
  return null;
}

function listOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => (typeof item === "string" ? item : item && typeof item === "object" && "text" in item ? String((item as { text: unknown }).text ?? "") : ""))
      .map((s) => s.trim())
      .filter(Boolean);
    return [...new Set(parts)];
  }
  const single = selectOf(value);
  return single ? [single] : [];
}

/**
 * 飞书「解读状态」2026-12-21 起是多选，选项形如「AI解读-法规」「人工审核-业务」：
 * 按「-法规 / -业务」后缀拆成两侧状态；「未解读」及无后缀的未知值不猜测归属，原值保留在 raw。
 */
export function interpretationStatesOf(value: unknown): { regulation: string | null; business: string | null } {
  const states: { regulation: string | null; business: string | null } = { regulation: null, business: null };
  for (const item of listOf(value)) {
    const match = /^(.+?)-(法规|业务)$/.exec(item);
    if (!match) continue;
    const status = blank(match[1]!);
    if (!status) continue;
    if (match[2] === "法规") states.regulation ??= status;
    else states.business ??= status;
  }
  return states;
}

function dayOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return beijingDate(new Date(value));
  if (typeof value === "string" && value.trim() !== "") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return beijingDate(new Date(parsed));
  }
  return null;
}

/** 只接受去空白后的 http/https 地址；其他 scheme、空值都按没有链接处理。 */
function httpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function urlFromText(text: string): string | null {
  const markdown = /\[([^\]]*)\]\(([^)\s]+)\)/.exec(text);
  if (markdown) return httpUrl(markdown[2]!.replace(/[.,;:!?。，；：！？]+$/, ""));
  const bare = /https?:\/\/[^\s<>"']+/i.exec(text);
  return bare ? httpUrl(bare[0].replace(/[.,;:!?。，；：！？]+$/, "")) : null;
}

/**
 * 飞书的链接列可能在导出/手填后长成多种形状：链接对象 { link }、链接对象数组、富文本数组、
 * Markdown 或裸 URL。统一取出第一个合法的 http/https 地址；形态不合法按空处理，不让整行丢失。
 */
function linkUrl(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return /^https?:\/\//i.test(trimmed) ? httpUrl(trimmed) : urlFromText(trimmed);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") {
        const found = linkUrl(item);
        if (found) return found;
        continue;
      }
      if (!item || typeof item !== "object") continue;
      const record = item as { link?: unknown; text?: unknown; url?: unknown };
      if (typeof record.link === "string") {
        const found = httpUrl(record.link);
        if (found) return found;
      }
      if (typeof record.url === "string") {
        const found = httpUrl(record.url);
        if (found) return found;
      }
      if (typeof record.text === "string") {
        const found = urlFromText(record.text);
        if (found) return found;
      }
    }
    return null;
  }
  if (value && typeof value === "object") {
    const record = value as { link?: unknown; text?: unknown; url?: unknown };
    if (typeof record.link === "string") return httpUrl(record.link);
    if (typeof record.url === "string") return httpUrl(record.url);
    if (typeof record.text === "string") return linkUrl(record.text);
  }
  return null;
}

function personNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names = value
    .map((person) => {
      if (typeof person === "string") return person;
      if (!person || typeof person !== "object") return "";
      const record = person as { name?: unknown; en_name?: unknown };
      return String(record.name ?? record.en_name ?? "");
    })
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(names)];
}

function blank(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** GB/T 41797-2022 → gb-t-41797-2022; 编号为空时用记录 id (03 §3.3). */
export function slugFor(recordId: string, code: string | null, taken: Set<string> = new Set()): string {
  const base = (code ?? `reg-${recordId}`)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || `reg-${recordId}`;
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `reg-${recordId}`;
}

export function mapRecord(record: FeishuRecord, taken = new Set<string>()): SourceTableRow {
  const f = record.fields ?? {};
  const code = textOf(f["法规编号"]);
  const slug = slugFor(record.record_id, code, taken);
  const interpretationStates = interpretationStatesOf(f["解读状态"]);
  taken.add(slug);
  return {
    recordId: record.record_id,
    slug,
    code,
    title: textOf(f["法规全称"]) ?? code ?? record.record_id,
    region: selectOf(f["地区"]),
    lifecycle: selectOf(f["生命周期阶段"]),
    businessCategories: listOf(f["业务分类"]),
    productFunctions: listOf(f["产品功能"]),
    certType: selectOf(f["法规认证类型"]),
    publishOrg: textOf(f["发布机构"]),
    applyCountries: listOf(f["适用国家"]),
    vehicleTypes: textOf(f["适用车型"]),
    vehicleClass: selectOf(f["车型分类"]),
    publishedOn: dayOf(f["发布日期"]),
    revisedOn: dayOf(f["修订日期"]),
    effectiveOn: dayOf(f["实施日期"]),
    commentDeadline: dayOf(f["征求意见截止日期"]),
    reportDeadline: dayOf(f["报批稿截止日期"]),
    originUrl: linkUrl(f["原文链接"]),
    archivedState: selectOf(f["原文入库"]),
    originMode: selectOf(f["原文获取方式"]),
    corroboration: selectOf(f["印证状态"]),
    corroborationPolicy: textOf(f["印证策略"]),
    subscriptionState: selectOf(f["订阅状态"]),
    regulationInterpretationState: interpretationStates.regulation,
    businessInterpretationState: interpretationStates.business,
    owners: personNames(f["负责人"]),
    regulationInterpretationUrl: linkUrl(f["法规解读链接"]),
    businessInterpretationUrl: linkUrl(f["业务解读链接"]),
    summary: textOf(f["核心摘要"]),
    impact: textOf(f["影响评估"]),
    sourceT1: textOf(f["信源T1-官方"]),
    sourceT2: textOf(f["信源T2-行业"]),
    sourceT3: textOf(f["信源T3-资讯"]),
    checkedOn: dayOf(f["上次检查日期"]),
    createdOn: dayOf(f["创建时间"]),
    updatedOn: dayOf(f["更新时间"]),
    raw: f,
  };
}

export function mapRecords(records: FeishuRecord[], taken: Set<string> = new Set()): SourceTableRow[] {
  return records.map((record) => mapRecord(record, taken));
}

// --- Writing ----------------------------------------------------------------------------------------

export interface RowDiff {
  created: number;
  updated: number;
  removed: number;
}

const COLUMNS = [
  "record_id", "slug", "code", "title", "region", "lifecycle", "business_categories", "product_functions",
  "cert_type", "publish_org", "apply_countries", "vehicle_types", "vehicle_class", "published_on", "revised_on", "effective_on",
  "comment_deadline", "report_deadline", "origin_url", "archived_state", "origin_mode", "corroboration",
  "corroboration_policy", "subscription_state", "regulation_interpretation_state", "business_interpretation_state", "owners",
  "regulation_interpretation_url", "business_interpretation_url", "summary", "impact",
  "source_t1", "source_t2", "source_t3", "checked_on", "created_on", "updated_on", "raw",
] as const;

/** Incoming row as the DB columns hold it (dates are YYYY-MM-DD text, raw is the jsonb object). */
function rowValues(row: SourceTableRow): Record<string, unknown> {
  return {
    record_id: row.recordId,
    slug: row.slug,
    code: row.code,
    title: row.title,
    region: row.region,
    lifecycle: row.lifecycle,
    business_categories: row.businessCategories,
    product_functions: row.productFunctions,
    cert_type: row.certType,
    publish_org: row.publishOrg,
    apply_countries: row.applyCountries,
    vehicle_types: row.vehicleTypes,
    vehicle_class: row.vehicleClass,
    published_on: row.publishedOn,
    revised_on: row.revisedOn,
    effective_on: row.effectiveOn,
    comment_deadline: row.commentDeadline,
    report_deadline: row.reportDeadline,
    origin_url: row.originUrl,
    archived_state: row.archivedState,
    origin_mode: row.originMode,
    corroboration: row.corroboration,
    corroboration_policy: row.corroborationPolicy,
    subscription_state: row.subscriptionState,
    regulation_interpretation_state: row.regulationInterpretationState,
    business_interpretation_state: row.businessInterpretationState,
    owners: row.owners,
    regulation_interpretation_url: row.regulationInterpretationUrl,
    business_interpretation_url: row.businessInterpretationUrl,
    summary: row.summary,
    impact: row.impact,
    source_t1: row.sourceT1,
    source_t2: row.sourceT2,
    source_t3: row.sourceT3,
    checked_on: row.checkedOn,
    created_on: row.createdOn,
    updated_on: row.updatedOn,
    raw: row.raw,
  };
}

/**
 * Applies rows inside one transaction under the sync advisory lock.
 * - snapshot: insert new records, update only truly changed records (synced_at moves only for inserted/changed), delete missing records.
 * - subset: only rows in requestedIds are candidates for deletion when absent from rows; other local rows stay untouched.
 * Unchanged rows are not written, so their synced_at is preserved.
 */
export async function writeRows(
  rows: SourceTableRow[],
  options: { mode?: "snapshot" | "subset"; requestedIds?: string[] } = {},
): Promise<RowDiff> {
  const mode = options.mode ?? "snapshot";
  const requestedIds = mode === "subset" ? [...new Set(options.requestedIds ?? [])] : [];
  const incomingIds = new Set(rows.map((row) => row.recordId));
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`;
    const before = await tx<Record<string, unknown>[]>`
      SELECT record_id, slug, code, title, region, lifecycle, business_categories, product_functions,
        cert_type, publish_org, apply_countries, vehicle_types, vehicle_class,
        published_on::text AS published_on, revised_on::text AS revised_on, effective_on::text AS effective_on,
        comment_deadline::text AS comment_deadline, report_deadline::text AS report_deadline,
        origin_url, archived_state, origin_mode, corroboration, corroboration_policy, subscription_state,
        regulation_interpretation_state, business_interpretation_state, owners,
        regulation_interpretation_url, business_interpretation_url, summary, impact,
        source_t1, source_t2, source_t3,
        checked_on::text AS checked_on, created_on::text AS created_on, updated_on::text AS updated_on, raw
      FROM source_table_rows`;
    const existing = new Map(before.map((row) => [String(row.record_id), row]));
    const existingIds = [...existing.keys()];
    const deleteIds =
      mode === "subset"
        ? requestedIds.filter((id) => existing.has(id) && !incomingIds.has(id))
        : existingIds.filter((id) => !incomingIds.has(id));
    for (const id of deleteIds) {
      await tx`DELETE FROM source_table_rows WHERE record_id = ${id}`;
    }
    const inserts: SourceTableRow[] = [];
    const updates: SourceTableRow[] = [];
    for (const row of rows) {
      const old = existing.get(row.recordId);
      if (!old) {
        inserts.push(row);
        continue;
      }
      const next = rowValues(row);
      let changed = false;
      for (const column of COLUMNS) {
        if (!isDeepStrictEqual(old[column], next[column])) {
          changed = true;
          break;
        }
      }
      if (changed) updates.push(row);
    }
    // 同一条记录 slug 变了：旧地址留作别名，与写入同一事务。
    const slugChanged: SourceTableRow[] = [];
    for (const row of updates) {
      const oldSlug = String(existing.get(row.recordId)!.slug);
      if (oldSlug !== row.slug) {
        slugChanged.push(row);
        await tx`
          INSERT INTO source_table_slug_aliases (slug, record_id)
          VALUES (${oldSlug}, ${row.recordId})
          ON CONFLICT (slug) DO UPDATE SET record_id = EXCLUDED.record_id`;
      }
    }
    // Two-phase slug updates: move changing rows to unique placeholders first so old slugs are freed
    // before any target slug is assigned (otherwise swaps / deletes + inserts would collide on UNIQUE(slug)).
    for (const row of slugChanged) {
      await tx`UPDATE source_table_rows SET slug = ${"__tmp__" + row.recordId} WHERE record_id = ${row.recordId}`;
    }
    for (const row of inserts) {
      await tx`
        INSERT INTO source_table_rows (${tx(COLUMNS as unknown as string[])})
        VALUES (
          ${row.recordId}, ${row.slug}, ${row.code}, ${row.title}, ${row.region}, ${row.lifecycle},
          ${row.businessCategories}, ${row.productFunctions}, ${row.certType}, ${row.publishOrg},
          ${row.applyCountries}, ${row.vehicleTypes}, ${row.vehicleClass}, ${row.publishedOn}, ${row.revisedOn}, ${row.effectiveOn},
          ${row.commentDeadline}, ${row.reportDeadline}, ${row.originUrl}, ${row.archivedState}, ${row.originMode},
          ${row.corroboration}, ${row.corroborationPolicy}, ${row.subscriptionState},
          ${row.regulationInterpretationState}, ${row.businessInterpretationState},
          ${row.owners}, ${row.regulationInterpretationUrl}, ${row.businessInterpretationUrl},
          ${row.summary}, ${row.impact}, ${row.sourceT1}, ${row.sourceT2}, ${row.sourceT3},
          ${row.checkedOn}, ${row.createdOn}, ${row.updatedOn}, ${tx.json(row.raw as never)}
        )`;
    }
    for (const row of updates) {
      await tx`
        UPDATE source_table_rows SET
          slug = ${row.slug}, code = ${row.code}, title = ${row.title}, region = ${row.region}, lifecycle = ${row.lifecycle},
          business_categories = ${row.businessCategories}, product_functions = ${row.productFunctions}, cert_type = ${row.certType},
          publish_org = ${row.publishOrg}, apply_countries = ${row.applyCountries}, vehicle_types = ${row.vehicleTypes}, vehicle_class = ${row.vehicleClass},
          published_on = ${row.publishedOn}, revised_on = ${row.revisedOn}, effective_on = ${row.effectiveOn},
          comment_deadline = ${row.commentDeadline}, report_deadline = ${row.reportDeadline}, origin_url = ${row.originUrl},
          archived_state = ${row.archivedState}, origin_mode = ${row.originMode}, corroboration = ${row.corroboration},
          corroboration_policy = ${row.corroborationPolicy}, subscription_state = ${row.subscriptionState},
          regulation_interpretation_state = ${row.regulationInterpretationState}, business_interpretation_state = ${row.businessInterpretationState},
          owners = ${row.owners}, regulation_interpretation_url = ${row.regulationInterpretationUrl}, business_interpretation_url = ${row.businessInterpretationUrl},
          summary = ${row.summary}, impact = ${row.impact}, source_t1 = ${row.sourceT1}, source_t2 = ${row.sourceT2}, source_t3 = ${row.sourceT3},
          checked_on = ${row.checkedOn}, created_on = ${row.createdOn}, updated_on = ${row.updatedOn}, raw = ${tx.json(row.raw as never)},
          synced_at = now()
        WHERE record_id = ${row.recordId}`;
    }
    return { created: inserts.length, updated: updates.length, removed: deleteIds.length };
  });
}

// --- Watermark --------------------------------------------------------------------------------------

function emptyWatermark(): SourceTableWatermark {
  return { status: "never", at: null, lastOkAt: null, rows: 0, created: 0, updated: 0, removed: 0, error: null, runs: [] };
}

export async function readWatermark(): Promise<SourceTableWatermark> {
  const [row] = await sql<{ value: Partial<SourceTableWatermark> }[]>`SELECT value FROM settings WHERE key = ${WATERMARK_KEY}`;
  if (!row) return emptyWatermark();
  const value = row.value ?? {};
  return {
    status: (value.status as SourceTableSyncStatus) ?? "never",
    at: value.at ?? null,
    lastOkAt: value.lastOkAt ?? null,
    rows: value.rows ?? 0,
    created: value.created ?? 0,
    updated: value.updated ?? 0,
    removed: value.removed ?? 0,
    error: value.error ?? null,
    runs: Array.isArray(value.runs) ? value.runs.slice(0, RUNS_KEPT) : [],
  };
}

async function saveWatermark(next: SourceTableWatermark): Promise<SourceTableWatermark> {
  await sql`
    INSERT INTO settings (key, value, updated_by) VALUES (${WATERMARK_KEY}, ${sql.json(next as never)}, 'source-table')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  return next;
}

/** Records a successful whole-table sync in the watermark (only table-scope runs call this). */
export async function markTableSyncSuccess(at: string, rows: number, diff: RowDiff): Promise<SourceTableWatermark> {
  const previous = await readWatermark();
  return saveWatermark({
    status: "ok",
    at,
    lastOkAt: at,
    rows,
    ...diff,
    error: null,
    runs: [{ at, ok: true, rows }, ...previous.runs].slice(0, RUNS_KEPT),
  });
}

/** Records a failed whole-table sync without touching rows or the last successful timestamp. */
export async function markTableSyncFailure(error: string, at = new Date().toISOString()): Promise<SourceTableWatermark> {
  const previous = await readWatermark();
  return saveWatermark({
    ...previous,
    status: "failed",
    at,
    rows: previous.rows,
    error,
    runs: [{ at, ok: false, rows: 0, error }, ...previous.runs].slice(0, RUNS_KEPT),
  });
}

/**
 * Runs one scheduled whole-table sync through the unified refresh engine. Expected sync failures are
 * recorded in the watermark and the refresh run; an active run records a skipped run and leaves the
 * watermark alone.
 */
export async function syncSourceTable(): Promise<SourceTableWatermark> {
  const { runScheduledTableSync } = await import("./refresh.ts");
  await runScheduledTableSync();
  return readWatermark();
}

/** The status the page shows, resolving environment/schedule states at read time. */
export async function syncState(): Promise<SourceTableWatermark & { every: string; webUrl: string | null }> {
  const cfg = syncConfig();
  const watermark = await readWatermark();
  const schedule = await effectiveSchedule();
  const every = everyLabel(schedule.cron);
  if (!cfg.configured) return { ...watermark, status: "unconfigured", every, webUrl: null };
  if (!schedule.deployEnabled || !schedule.enabled) {
    return { ...watermark, status: watermark.lastOkAt ? "disabled" : "never", every, webUrl: cfg.webUrl };
  }
  return { ...watermark, every, webUrl: cfg.webUrl };
}

/** Import a snapshot of Feishu records (scripts/import-source-table-snapshot.ts): same writer, no request. */
export async function importSnapshot(records: FeishuRecord[]): Promise<SourceTableWatermark> {
  const previous = await readWatermark();
  const at = new Date().toISOString();
  if (records.length === 0) throw new Error("快照是空的，拒绝写入");
  const rows = mapRecords(records);
  const diff = await writeRows(rows);
  return saveWatermark({
    status: "ok",
    at,
    lastOkAt: at,
    rows: rows.length,
    ...diff,
    error: null,
    runs: [{ at, ok: true, rows: rows.length }, ...previous.runs].slice(0, RUNS_KEPT),
  });
}
