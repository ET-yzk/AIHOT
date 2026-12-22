// 刷新引擎：输入校验、单飞 claim、超时回收、行/文档/整表三种 scope 的执行与失败语义。
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { activeRunMessage, claimRun, executeRun, normalizeRefreshInput, runScheduledTableSync } from "../refresh.ts";
import { importSnapshot, readWatermark, syncSourceTable } from "../sync.ts";

const envNames = ["FEISHU_SOURCE_TABLE_APP_TOKEN", "FEISHU_SOURCE_TABLE_TABLE_ID", "FEISHU_APP_ID", "FEISHU_APP_SECRET"] as const;
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
const originalConfig = { enabled: config.sourceTableSyncEnabled, cron: config.sourceTableSyncCron };

type FeishuRecord = { record_id: string; fields: Record<string, unknown> };

const rec = (id: string, code: string, title: string, extra: Record<string, unknown> = {}): FeishuRecord => ({
  record_id: id,
  fields: { 法规编号: code, 法规全称: [{ text: title }], 地区: "中国", ...extra },
});

const docBlocks = (content: string) => [
  { block_id: "page", block_type: 1, children: ["p"] },
  { block_id: "p", block_type: 2, text: { elements: [{ text_run: { content } }] } },
];

interface StubState {
  tableRecords?: FeishuRecord[];
  batchRecords?: FeishuRecord[];
  docs?: Record<string, { revision?: string; title?: string; blocksError?: boolean; metaError?: { code: number; msg: string } | null; blocks?: unknown[] }>;
  blockCalls?: string[];
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function feishuStub(state: StubState): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    const pathname = url.pathname;
    if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      return json({ code: 0, tenant_access_token: "fake-token", expire: 7200 });
    }
    if (pathname.endsWith("/records/search")) {
      return json({ code: 0, data: { items: state.tableRecords ?? [], has_more: false } });
    }
    if (pathname.endsWith("/records/batch_get")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { record_ids?: string[] };
      const wanted = new Set(body.record_ids ?? []);
      return json({ code: 0, data: { records: (state.batchRecords ?? []).filter((item) => wanted.has(item.record_id)) } });
    }
    const metaMatch = /^\/open-apis\/docx\/v1\/documents\/([^/]+)$/.exec(pathname);
    if (metaMatch) {
      const doc = state.docs?.[decodeURIComponent(metaMatch[1]!)];
      if (!doc) return json({ code: 1770002, msg: "doc not found" });
      if (doc.metaError) return json(doc.metaError);
      return json({ code: 0, data: { document: { revision_id: doc.revision ?? "1", ...(doc.title !== undefined ? { title: doc.title } : {}) } } });
    }
    const blocksMatch = /^\/open-apis\/docx\/v1\/documents\/([^/]+)\/blocks$/.exec(pathname);
    if (blocksMatch) {
      const id = decodeURIComponent(blocksMatch[1]!);
      state.blockCalls?.push(id);
      const doc = state.docs?.[id];
      if (!doc) return json({ code: 1770002, msg: "doc not found" });
      if (doc.blocksError) return json({ code: 1770032, msg: "forbidden blocks" });
      return json({ code: 0, data: { items: doc.blocks ?? [], has_more: false } });
    }
    if (pathname.includes("/comments")) return json({ code: 0, data: { items: [], has_more: false } });
    if (pathname.includes("/medias/")) return new Response("not found", { status: 404 });
    return json({ code: 404, msg: `unexpected ${raw}` }, 404);
  }) as typeof fetch;
}

async function withFetch<T>(stub: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

before(async () => {
  config.sourceTableSyncEnabled = true;
  config.sourceTableSyncCron = "0 */6 * * *";
  process.env.FEISHU_SOURCE_TABLE_APP_TOKEN = "bascn_refresh_token";
  process.env.FEISHU_SOURCE_TABLE_TABLE_ID = "tbl_refresh";
  process.env.FEISHU_APP_ID = "cli_refresh";
  process.env.FEISHU_APP_SECRET = "secret_refresh";
  await sql`DELETE FROM settings WHERE key IN ('source_table.sync', 'source_table.schedule')`;
  await sql`DELETE FROM audit_log WHERE action IN ('source-table.refresh', 'source-table.schedule')`;
});

beforeEach(async () => {
  await sql`DELETE FROM source_table_refresh_runs`;
  await sql`DELETE FROM source_table_rows`;
  await sql`DELETE FROM source_table_slug_aliases`;
  await sql`DELETE FROM source_table_docs`;
  await sql`DELETE FROM source_table_doc_comments`;
  await sql`DELETE FROM source_table_doc_assets`;
  await sql`DELETE FROM settings WHERE key IN ('source_table.sync', 'source_table.schedule')`;
});

after(async () => {
  config.sourceTableSyncEnabled = originalConfig.enabled;
  config.sourceTableSyncCron = originalConfig.cron;
  for (const name of envNames) {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await closeDb();
});

test("normalizeRefreshInput 校验 scope 与参数上限 50，docs 链接必须在本地存在", async () => {
  await importSnapshot([
    rec("rf-norm-1", "NORM-1", "规范甲", { 法规解读链接: [{ link: "https://demo.feishu.cn/docx/NORM_DOC", text: "解读", type: "url" }] }),
  ]);
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES ('https://demo.feishu.cn/docx/NORM_KNOWN', '已知文档', '1', '<p>x</p>', now(), now(), NULL)`;

  const bad = async (input: unknown, pattern: RegExp) =>
    assert.rejects(normalizeRefreshInput(input), (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 400);
      assert.match((error as Error).message, pattern);
      return true;
    });
  await bad(null, /JSON 对象/);
  await bad({ scope: "other" }, /scope 必须是/);
  await bad({ scope: "table", force: true }, /整表刷新不接受/);
  await bad({ scope: "table", record_ids: ["a"] }, /整表刷新不接受/);
  await bad({ scope: "rows", record_ids: [] }, /至少选择一个信源行/);
  await bad({ scope: "rows", record_ids: "a" }, /record_ids 必须是字符串数组/);
  await bad({ scope: "rows", record_ids: [""] }, /只能包含非空字符串/);
  await bad({ scope: "rows", record_ids: ["a"], force: true }, /不支持强制重抓/);
  await bad({ scope: "rows", record_ids: ["a"], urls: [] }, /不接受 urls/);
  await bad({ scope: "rows", record_ids: Array.from({ length: 51 }, (_, i) => `id-${i}`) }, /最多刷新 50 行/);
  await bad({ scope: "docs", urls: [] }, /至少选择一篇解读文档/);
  await bad({ scope: "docs", urls: ["not-a-url"] }, /非法链接/);
  await bad({ scope: "docs", urls: ["ftp://example.test/a"] }, /只支持 http\/https/);
  await bad({ scope: "docs", urls: Array.from({ length: 51 }, (_, i) => `https://example.test/${i}`) }, /最多刷新 50 篇文档/);
  await bad({ scope: "docs", urls: ["https://example.test/unknown"] }, /未知的解读文档链接/);
  await bad({ scope: "docs", urls: ["https://demo.feishu.cn/docx/NORM_KNOWN"], record_ids: ["x"] }, /不接受 record_ids/);

  assert.deepEqual(await normalizeRefreshInput({ scope: "table" }), { scope: "table" });
  assert.deepEqual(await normalizeRefreshInput({ scope: "rows", record_ids: [" a ", "a", "b"] }), { scope: "rows", record_ids: ["a", "b"] });
  assert.deepEqual(
    await normalizeRefreshInput({
      scope: "docs",
      urls: ["https://demo.feishu.cn/docx/NORM_DOC", "https://demo.feishu.cn/docx/NORM_KNOWN", "https://demo.feishu.cn/docx/NORM_DOC"],
    }),
    { scope: "docs", urls: ["https://demo.feishu.cn/docx/NORM_DOC", "https://demo.feishu.cn/docx/NORM_KNOWN"], force: false },
  );
  assert.deepEqual(await normalizeRefreshInput({ scope: "docs", urls: ["https://demo.feishu.cn/docx/NORM_DOC"], force: true }), {
    scope: "docs",
    urls: ["https://demo.feishu.cn/docx/NORM_DOC"],
    force: true,
  });
});

test("claimRun 单飞互斥：活跃任务冲突、30 分钟超时回收、手动刷新写审计", async () => {
  const first = await claimRun({ trigger_kind: "manual", scope: "table", actor: "tester", targets: {} });
  assert.ok("run" in first);
  const run = first.run;
  assert.equal(run.status, "queued");
  const audits = await sql<{ action: string; actor: string; reason: string | null; before: unknown; after: Record<string, unknown> }[]>`
    SELECT action, actor, reason, before, after FROM audit_log WHERE action = 'source-table.refresh' ORDER BY id`;
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.actor, "tester");
  assert.equal(audits[0]!.reason, null);
  assert.equal(audits[0]!.before, null);
  assert.deepEqual(audits[0]!.after, { runId: run.id, scope: "table", force: false });

  const second = await claimRun({ trigger_kind: "manual", scope: "rows", actor: "tester", targets: { record_ids: ["a"] } });
  assert.ok("conflict" in second);
  assert.equal(second.conflict.id, run.id);
  assert.match(activeRunMessage(second.conflict), /已有刷新任务进行中/);
  assert.match(activeRunMessage(second.conflict), /刷新整表/);
  assert.equal((await sql`SELECT 1 FROM source_table_refresh_runs`).length, 1);

  await sql`
    UPDATE source_table_refresh_runs
    SET status = 'running', started_at = now() - interval '31 minutes', created_at = now() - interval '31 minutes'
    WHERE id = ${run.id}`;
  const third = await claimRun({ trigger_kind: "schedule", scope: "table", actor: "worker", targets: {} });
  assert.ok("run" in third);
  assert.notEqual(third.run.id, run.id);
  const [stale] = await sql<{ status: string; error: string | null; finished_at: Date | null }[]>`
    SELECT status, error, finished_at FROM source_table_refresh_runs WHERE id = ${run.id}`;
  assert.equal(stale!.status, "failed");
  assert.match(stale!.error ?? "", /超时/);
  assert.ok(stale!.finished_at);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE action = 'source-table.refresh'`).length, 1, "定时 claim 不写手动审计");
});

test("executeRun（rows）：只更新/删除选中记录，其他行保持不动，不改整表水位", async () => {
  await importSnapshot([rec("rf-rows-a", "ROWS-A", "甲"), rec("rf-rows-b", "ROWS-B", "乙"), rec("rf-rows-c", "ROWS-C", "丙")]);
  const watermarkBefore = await readWatermark();
  const claimed = await claimRun({ trigger_kind: "manual", scope: "rows", actor: "tester", targets: { record_ids: ["rf-rows-a", "rf-rows-b"] } });
  assert.ok("run" in claimed);
  const state: StubState = { batchRecords: [rec("rf-rows-a", "ROWS-A", "甲改")] };
  await withFetch(feishuStub(state), () => executeRun(claimed.run.id));
  const [run] = await sql<{ status: string; summary: Record<string, unknown>; error: string | null }[]>`
    SELECT status, summary, error FROM source_table_refresh_runs WHERE id = ${claimed.run.id}`;
  assert.equal(run!.status, "ok");
  assert.equal(run!.error, null);
  assert.deepEqual(run!.summary, {
    rows: { created: 0, updated: 1, removed: 1 },
    docs: { total: 0, processed: 0, failed: 0 },
  });
  const rows = await sql<{ record_id: string; title: string }[]>`SELECT record_id, title FROM source_table_rows ORDER BY record_id`;
  assert.deepEqual(rows.map((row) => [row.record_id, row.title]), [
    ["rf-rows-a", "甲改"],
    ["rf-rows-c", "丙"],
  ]);
  const watermarkAfter = await readWatermark();
  assert.equal(watermarkAfter.lastOkAt, watermarkBefore.lastOkAt);
  assert.equal(watermarkAfter.rows, watermarkBefore.rows);
});

test("executeRun（docs）：revision 未变跳过正文、force 强制重抓、部分失败 partial、全失败 failed", async () => {
  const d1 = "https://demo.feishu.cn/docx/RF_D1";
  const d2 = "https://demo.feishu.cn/docx/RF_D2";
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES (${d1}, '文档一', '1', '<p>旧正文</p>', now(), now(), NULL),
           (${d2}, '文档二', '1', '<p>文档二</p>', now(), now(), NULL)`;

  const partialState: StubState = {
    docs: {
      RF_D1: { revision: "1", title: "文档一", blocks: docBlocks("新正文") },
      RF_D2: { revision: "1", title: "文档二", metaError: { code: 1770032, msg: "permission denied" } },
    },
    blockCalls: [],
  };
  const first = await claimRun({ trigger_kind: "manual", scope: "docs", actor: "tester", targets: { urls: [d1, d2], force: false } });
  assert.ok("run" in first);
  await withFetch(feishuStub(partialState), () => executeRun(first.run.id));
  const [partialRun] = await sql<{ status: string; summary: Record<string, unknown>; error: string | null }[]>`
    SELECT status, summary, error FROM source_table_refresh_runs WHERE id = ${first.run.id}`;
  assert.equal(partialRun!.status, "partial");
  assert.equal(partialRun!.error, null);
  assert.deepEqual(partialRun!.summary, { docs: { total: 2, processed: 1, failed: 1 } });
  assert.deepEqual(partialState.blockCalls, [], "revision 未变且无错误时不抓块");
  const [d1Row] = await sql<{ content_html: string | null; error: string | null }[]>`SELECT content_html, error FROM source_table_docs WHERE url = ${d1}`;
  assert.equal(d1Row!.content_html, "<p>旧正文</p>");
  const [d2Row] = await sql<{ content_html: string | null; error: string | null }[]>`SELECT content_html, error FROM source_table_docs WHERE url = ${d2}`;
  assert.equal(d2Row!.content_html, "<p>文档二</p>");
  assert.match(d2Row!.error ?? "", /permission denied/);

  const forceState: StubState = {
    docs: { RF_D1: { revision: "1", title: "文档一", blocks: docBlocks("强制新正文") } },
    blockCalls: [],
  };
  const forced = await claimRun({ trigger_kind: "manual", scope: "docs", actor: "tester", targets: { urls: [d1], force: true } });
  assert.ok("run" in forced);
  await withFetch(feishuStub(forceState), () => executeRun(forced.run.id));
  const [forcedRun] = await sql<{ status: string; summary: Record<string, unknown> }[]>`
    SELECT status, summary FROM source_table_refresh_runs WHERE id = ${forced.run.id}`;
  assert.equal(forcedRun!.status, "ok");
  assert.deepEqual(forcedRun!.summary, { docs: { total: 1, processed: 1, failed: 0 } });
  assert.deepEqual(forceState.blockCalls, ["RF_D1"]);
  const [forcedDoc] = await sql<{ content_html: string | null; revision_id: string | null; error: string | null }[]>`
    SELECT content_html, revision_id, error FROM source_table_docs WHERE url = ${d1}`;
  assert.match(forcedDoc!.content_html ?? "", /强制新正文/);
  assert.equal(forcedDoc!.error, null);

  const failState: StubState = {
    docs: { RF_D2: { revision: "1", title: "文档二", metaError: { code: 1770032, msg: "permission denied again" } } },
  };
  const failed = await claimRun({ trigger_kind: "manual", scope: "docs", actor: "tester", targets: { urls: [d2], force: false } });
  assert.ok("run" in failed);
  await withFetch(feishuStub(failState), () => executeRun(failed.run.id));
  const [failedRun] = await sql<{ status: string; error: string | null; summary: Record<string, unknown> }[]>`
    SELECT status, error, summary FROM source_table_refresh_runs WHERE id = ${failed.run.id}`;
  assert.equal(failedRun!.status, "failed");
  assert.match(failedRun!.error ?? "", /permission denied again/);
  assert.deepEqual(failedRun!.summary, { docs: { total: 1, processed: 0, failed: 1 } });
});

test("runScheduledTableSync：活跃任务写 skipped 不改水位并裁剪到 200 条；成功后按差异写表；0 行保护；重复投递 no-op", async () => {
  const blocker = await claimRun({ trigger_kind: "manual", scope: "table", actor: "tester", targets: {} });
  assert.ok("run" in blocker);
  await sql`
    INSERT INTO settings (key, value, updated_by)
    VALUES ('source_table.sync', ${sql.json({ status: "ok", at: "2026-01-01T00:00:00.000Z", lastOkAt: "2026-01-01T00:00:00.000Z", rows: 1, created: 1, updated: 0, removed: 0, error: null, runs: [] } as never)}, 'test')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await sql`
    INSERT INTO source_table_refresh_runs (trigger_kind, scope, status, actor, targets, created_at, finished_at)
    SELECT 'schedule', 'table', 'skipped', 'worker', '{}'::jsonb, now() - (g || ' seconds')::interval, now()
    FROM generate_series(1, 205) g`;
  await runScheduledTableSync();
  const [skipped] = await sql<{ status: string; summary: Record<string, unknown> }[]>`
    SELECT status, summary FROM source_table_refresh_runs WHERE status = 'skipped' ORDER BY id DESC LIMIT 1`;
  assert.equal(skipped!.status, "skipped");
  assert.deepEqual(skipped!.summary, { reason: "已有刷新任务进行中" });
  const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_refresh_runs`;
  assert.ok(count!.n <= 200, "收尾裁剪保留最近 200 条");
  const [blockerRow] = await sql<{ status: string }[]>`SELECT status FROM source_table_refresh_runs WHERE id = ${blocker.run.id}`;
  assert.equal(blockerRow!.status, "queued");
  assert.equal((await readWatermark()).lastOkAt, "2026-01-01T00:00:00.000Z");

  await sql`UPDATE source_table_refresh_runs SET status = 'failed', finished_at = now() WHERE status IN ('queued', 'running')`;
  await sql`DELETE FROM source_table_refresh_runs`;

  const state: StubState = { tableRecords: [rec("rf-tbl-1", "TBL-1", "整表甲"), rec("rf-tbl-2", "TBL-2", "整表乙")] };
  const watermark = await withFetch(feishuStub(state), () => syncSourceTable());
  assert.equal(watermark.status, "ok");
  assert.equal(watermark.rows, 2);
  assert.equal(watermark.created, 2);
  assert.equal(watermark.updated, 0);
  assert.equal(watermark.removed, 0);
  const [okRun] = await sql<{ id: number; status: string; trigger_kind: string; summary: Record<string, unknown> }[]>`
    SELECT id, status, trigger_kind, summary FROM source_table_refresh_runs ORDER BY id DESC LIMIT 1`;
  assert.equal(okRun!.status, "ok");
  assert.equal(okRun!.trigger_kind, "schedule");
  assert.deepEqual(okRun!.summary, { rows: { created: 2, updated: 0, removed: 0 }, docs: { total: 0, processed: 0, failed: 0 } });

  await withFetch(feishuStub({ tableRecords: [rec("rf-tbl-3", "TBL-3", "不应写入")] }), () => executeRun(okRun!.id));
  const [afterDup] = await sql<{ status: string }[]>`SELECT status FROM source_table_refresh_runs WHERE id = ${okRun!.id}`;
  assert.equal(afterDup!.status, "ok");
  assert.equal((await sql`SELECT 1 FROM source_table_rows WHERE record_id = 'rf-tbl-3'`).length, 0);

  const failed = await withFetch(feishuStub({ tableRecords: [] }), () => syncSourceTable());
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /0 条记录/);
  assert.equal(failed.rows, 2);
  assert.equal((await sql`SELECT count(*)::int AS n FROM source_table_rows`)[0]!.n, 2);
  const [failedRun] = await sql<{ status: string; error: string | null }[]>`SELECT status, error FROM source_table_refresh_runs ORDER BY id DESC LIMIT 1`;
  assert.equal(failedRun!.status, "failed");
  assert.match(failedRun!.error ?? "", /0 条记录/);
});
