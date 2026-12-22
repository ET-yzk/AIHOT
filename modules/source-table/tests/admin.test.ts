// /api/admin/source-table* 接口：鉴权/CSRF、概览筛选、日程保存与审计、手动刷新校验与单飞冲突、执行完成。
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, beforeEach, test } from "node:test";
import { SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { sha256 } from "@aihot/backend/lib/ids";
import { installModules } from "@aihot/backend/modules";
import { buildApp } from "../../../apps/api/src/app.ts";
import { SERVER_MODULES } from "../../../site/modules/server.ts";
import { executeRun } from "../refresh.ts";
import { SCHEDULE_KEY } from "../schedule.ts";
import { importSnapshot } from "../sync.ts";

const T = `st-admin-${randomUUID().slice(0, 8)}`;
const TOKEN = "bascn_admin_test_token_1234";
const TABLE_ID = "tbl_admin_test";
const WEB_URL = "https://demo.feishu.cn/base/admin";
const DOC1 = "https://demo.feishu.cn/docx/ADMIN_DOC_1";
const DOC2 = "https://demo.feishu.cn/docx/ADMIN_DOC_2";
const DOC3 = "https://demo.feishu.cn/docx/ADMIN_DOC_3";

const envNames = ["FEISHU_SOURCE_TABLE_APP_TOKEN", "FEISHU_SOURCE_TABLE_TABLE_ID", "FEISHU_SOURCE_TABLE_WEB_URL", "FEISHU_APP_ID", "FEISHU_APP_SECRET"] as const;
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
const originalConfig = { enabled: config.sourceTableSyncEnabled, cron: config.sourceTableSyncCron };

installModules(SERVER_MODULES);
const app = await buildApp();

const rec = (id: string, code: string, title: string, extra: Record<string, unknown> = {}) => ({
  record_id: id,
  fields: { 法规编号: code, 法规全称: [{ text: title }], 地区: "中国", ...extra },
});

function seedRecords() {
  return [
    rec("adm-row-1", "ADM-001", "法规甲", {
      地区: "中国",
      生命周期阶段: "正式发布",
      业务分类: ["DMS"],
      车型分类: "乘用车",
      解读状态: ["AI解读-法规"],
      法规解读链接: [{ link: DOC1, text: "解读", type: "url" }],
      更新时间: 1763424000000,
    }),
    rec("adm-row-2", "ADM-002", "法规乙", {
      地区: "欧洲",
      生命周期阶段: "征求意见稿",
      解读状态: ["人工解读-业务"],
      业务解读链接: [{ link: DOC2, text: "解读", type: "url" }],
    }),
    rec("adm-row-3", "ADM-003", "法规丙", { 地区: "中国", 解读状态: ["未解读"] }),
  ];
}

async function adminHeaders(label: string) {
  const token = `source-table-session-${label}-${T}`;
  const csrf = `source-table-csrf-${label}-${T}`;
  const [user] = await sql`INSERT INTO admin_users (display_name) VALUES ('法规信源管理员') RETURNING id`;
  config.adminPassword = "source-table-test-password";
  const binding = createHmac("sha256", process.env.SESSION_SECRET!).update(JSON.stringify(["admin-session-v1", "password", config.adminPassword])).digest("hex");
  await sql`
    INSERT INTO admin_sessions (id_hash, user_id, csrf_token, expires_at, auth_method, auth_binding)
    VALUES (${sha256(token)}, ${user!.id}, ${csrf}, now() + interval '1 hour', 'password', ${binding})`;
  return {
    headers: { cookie: `${SESSION_COOKIE}=${token}`, "x-csrf-token": csrf, "idempotency-key": `st-${label}-${T}` },
    actor: `admin:${user!.id}`,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(async () => {
  config.sourceTableSyncEnabled = true;
  config.sourceTableSyncCron = "0 */6 * * *";
  process.env.FEISHU_SOURCE_TABLE_APP_TOKEN = TOKEN;
  process.env.FEISHU_SOURCE_TABLE_TABLE_ID = TABLE_ID;
  process.env.FEISHU_SOURCE_TABLE_WEB_URL = WEB_URL;
  process.env.FEISHU_APP_ID = "cli_admin_test";
  process.env.FEISHU_APP_SECRET = "secret_admin_test";

  await sql`DELETE FROM source_table_refresh_runs`;
  await sql`DELETE FROM source_table_rows`;
  await sql`DELETE FROM source_table_slug_aliases`;
  await sql`DELETE FROM source_table_docs`;
  await sql`DELETE FROM source_table_doc_comments`;
  await sql`DELETE FROM source_table_doc_assets`;
  await sql`DELETE FROM settings WHERE key IN ('source_table.schedule', 'source_table.sync')`;
  await sql`DELETE FROM audit_log WHERE action IN ('source-table.schedule', 'source-table.refresh')`;

  await importSnapshot(seedRecords());
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES (${DOC1}, '法规甲解读', '3', '<p>甲</p>', now() - interval '1 hour', now() - interval '10 minutes', NULL),
           (${DOC2}, '法规乙解读', '1', NULL, NULL, now() - interval '20 minutes', '读文档块失败：forBidden (1770032)'),
           (${DOC3}, '未引用文档', '2', '<p>丙</p>', now() - interval '2 hours', now() - interval '2 hours', NULL)`;
  await sql`
    INSERT INTO source_table_doc_comments (url, comment_id, quote, content, is_solved, created_at)
    VALUES (${DOC1}, 'c1', '引用', '评论', false, now())`;
  await sql`
    INSERT INTO source_table_refresh_runs (trigger_kind, scope, status, actor, targets, summary, created_at, started_at, finished_at)
    VALUES ('schedule', 'table', 'ok', 'worker', '{}'::jsonb,
            ${sql.json({ rows: { created: 1, updated: 0, removed: 0 }, docs: { total: 2, processed: 2, failed: 0 } } as never)},
            now() - interval '1 hour', now() - interval '1 hour', now() - interval '59 minutes')`;
});


after(async () => {
  config.sourceTableSyncEnabled = originalConfig.enabled;
  config.sourceTableSyncCron = originalConfig.cron;
  for (const name of envNames) {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await app.close();
  await stopBoss();
  await closeDb();
});

test("GET /api/admin/source-table：登录校验、插槽缺失 404、配置脱敏与筛选分页", async () => {
  const { headers } = await adminHeaders("read");
  const denied = await app.inject({ method: "GET", url: "/api/admin/source-table" });
  assert.equal(denied.statusCode, 401);

  installModules([]);
  try {
    const missing = await app.inject({ method: "GET", url: "/api/admin/source-table", headers });
    assert.equal(missing.statusCode, 404);
  } finally {
    installModules(SERVER_MODULES);
  }

  const res = await app.inject({ method: "GET", url: "/api/admin/source-table", headers });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  const body = res.json();
  assert.equal(body.configured, true);
  assert.equal(body.deploy_enabled, true);
  assert.equal(body.feishu_web_url, WEB_URL);
  assert.deepEqual(body.missing_env, []);
  assert.equal(body.config.table_name, "信源表_v2.0");
  assert.equal(body.config.app_token_masked, "bascn••••1234");
  assert.equal(body.config.table_id, TABLE_ID);
  assert.equal(body.config.web_url, WEB_URL);
  assert.equal(body.config.deploy_enabled, true);
  assert.equal(body.config.default_cron, "0 */6 * * *");
  assert.equal(JSON.stringify(body).includes(TOKEN), false, "完整 App Token 不回传");

  assert.equal(body.overview.rows, 3);
  assert.equal(body.overview.docs, 3);
  assert.equal(body.overview.docs_ready, 2);
  assert.equal(body.overview.docs_failed, 1);
  assert.equal(body.overview.comments, 1);
  assert.equal(body.overview.last_sync.status, "ok");
  assert.equal(body.overview.last_sync.rows, 3);
  assert.equal(body.overview.last_sync.every, "每 6 小时");

  assert.equal(body.schedule.source, "env");
  assert.equal(body.schedule.cron, "0 */6 * * *");
  assert.equal(body.schedule.effective_cron, "0 */6 * * *");
  assert.equal(body.schedule.enabled, true);
  assert.equal(body.schedule.deploy_enabled, true);
  assert.equal(body.schedule.next_runs.length, 3);

  assert.equal(body.rows.total, 3);
  assert.equal(body.rows.page, 1);
  assert.equal(body.rows.page_size, 25);
  assert.deepEqual(body.rows.regions, ["中国", "欧洲"]);
  assert.equal(body.rows.items.length, 3);

  assert.equal(body.docs.length, 3);
  const doc1 = body.docs.find((doc: { url: string }) => doc.url === DOC1);
  assert.equal(doc1.title, "法规甲解读");
  assert.equal(doc1.ready, true);
  assert.equal(doc1.has_body, true);
  assert.equal(doc1.comment_count, 1);
  assert.equal(doc1.linked_rows, 1);
  assert.deepEqual(doc1.linked_codes, ["ADM-001"]);
  const doc2 = body.docs.find((doc: { url: string }) => doc.url === DOC2);
  assert.equal(doc2.ready, false);
  assert.match(doc2.error, /forBidden/);
  assert.deepEqual(doc2.linked_codes, ["ADM-002"]);
  const doc3 = body.docs.find((doc: { url: string }) => doc.url === DOC3);
  assert.equal(doc3.linked_rows, 0);
  assert.deepEqual(doc3.linked_codes, []);

  assert.equal(body.runs.total, 1);
  assert.equal(body.runs.page, 1);
  assert.equal(body.runs.page_size, 20);
  assert.equal(body.runs.items[0].status, "ok");
  assert.equal(body.active_run, null);

  const filtered = (await app.inject({ method: "GET", url: `/api/admin/source-table?q=${encodeURIComponent("ADM-002")}`, headers })).json();
  assert.equal(filtered.rows.total, 1);
  assert.equal(filtered.rows.items[0].code, "ADM-002");
  const byRegion = (await app.inject({ method: "GET", url: `/api/admin/source-table?region=${encodeURIComponent("中国")}`, headers })).json();
  assert.equal(byRegion.rows.total, 2);
  const none = (await app.inject({ method: "GET", url: "/api/admin/source-table?interpretation=none", headers })).json();
  assert.deepEqual(none.rows.items.map((row: { code: string }) => row.code), ["ADM-003"]);
  const regulation = (await app.inject({ method: "GET", url: "/api/admin/source-table?interpretation=regulation", headers })).json();
  assert.deepEqual(regulation.rows.items.map((row: { code: string }) => row.code), ["ADM-001"]);
  const business = (await app.inject({ method: "GET", url: "/api/admin/source-table?interpretation=business", headers })).json();
  assert.deepEqual(business.rows.items.map((row: { code: string }) => row.code), ["ADM-002"]);
  const farPage = (await app.inject({ method: "GET", url: "/api/admin/source-table?page=99&runPage=99", headers })).json();
  assert.equal(farPage.rows.page, 1);
  assert.equal(farPage.runs.page, 1);
});

test("PUT /api/admin/source-table/schedule：CSRF、校验、保存审计与部署级硬开关", async () => {
  const { headers, actor } = await adminHeaders("schedule");
  const url = "/api/admin/source-table/schedule";
  const noCsrf = await app.inject({ method: "PUT", url, headers: { cookie: headers.cookie }, payload: { enabled: true, cron: "0 2 * * *", reason: "x" } });
  assert.equal(noCsrf.statusCode, 403);
  const badReason = await app.inject({ method: "PUT", url, headers, payload: { enabled: true, cron: "0 2 * * *", reason: "  " } });
  assert.equal(badReason.statusCode, 400);
  assert.match(badReason.json().detail, /理由/);
  const badCron = await app.inject({ method: "PUT", url, headers, payload: { enabled: true, cron: "*/5 * * * *", reason: "调频" } });
  assert.equal(badCron.statusCode, 400);
  assert.match(badCron.json().detail, /15 分钟/);
  const badEnabled = await app.inject({ method: "PUT", url, headers, payload: { enabled: "on", cron: "0 2 * * *", reason: "调频" } });
  assert.equal(badEnabled.statusCode, 400);

  const saved = await app.inject({ method: "PUT", url, headers, payload: { enabled: false, cron: "0 2 * * *", reason: "暂停自动同步" } });
  assert.equal(saved.statusCode, 200);
  const savedBody = saved.json();
  assert.equal(savedBody.enabled, false);
  assert.equal(savedBody.cron, "0 2 * * *");
  assert.equal(savedBody.source, "settings");
  assert.equal(savedBody.effective_cron, null);
  assert.deepEqual(savedBody.next_runs, []);
  assert.equal(savedBody.updated_by, actor);
  const [setting] = await sql<{ value: Record<string, unknown>; updated_by: string }[]>`SELECT value, updated_by FROM settings WHERE key = ${SCHEDULE_KEY}`;
  assert.equal(setting!.updated_by, actor);
  assert.equal(setting!.value.cron, "0 2 * * *");
  assert.equal(setting!.value.enabled, false);
  const audits = await sql<{ action: string; subject: string | null; reason: string | null; actor: string; before: Record<string, unknown>; after: Record<string, unknown> }[]>`
    SELECT action, subject, reason, actor, before, after FROM audit_log WHERE action = 'source-table.schedule' ORDER BY id`;
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.subject, "source-table");
  assert.equal(audits[0]!.reason, "暂停自动同步");
  assert.equal(audits[0]!.actor, actor);
  assert.equal(audits[0]!.before.enabled, true);
  assert.equal(audits[0]!.before.cron, "0 */6 * * *");
  assert.equal(audits[0]!.before.source, "env");
  assert.equal(audits[0]!.after.enabled, false);
  assert.equal(audits[0]!.after.cron, "0 2 * * *");
  assert.equal(audits[0]!.after.source, "settings");

  const resumed = await app.inject({ method: "PUT", url, headers, payload: { enabled: true, cron: "0 2 * * *", reason: "恢复夜间同步" } });
  assert.equal(resumed.statusCode, 200);
  const resumedBody = resumed.json();
  assert.equal(resumedBody.enabled, true);
  assert.equal(resumedBody.effective_cron, "0 2 * * *");
  assert.equal(resumedBody.next_runs.length, 3);
  const auditsAfter = await sql<{ before: Record<string, unknown>; after: Record<string, unknown> }[]>`
    SELECT before, after FROM audit_log WHERE action = 'source-table.schedule' ORDER BY id`;
  assert.equal(auditsAfter.length, 2);
  assert.equal(auditsAfter[1]!.before.enabled, false);
  assert.equal(auditsAfter[1]!.after.enabled, true);

  config.sourceTableSyncEnabled = false;
  const blocked = await app.inject({ method: "PUT", url, headers, payload: { enabled: true, cron: "0 2 * * *", reason: "试图绕过" } });
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().detail, /部署级开关已关闭/);
  const view = (await app.inject({ method: "GET", url: "/api/admin/source-table", headers })).json();
  assert.equal(view.deploy_enabled, false);
  assert.equal(view.config.deploy_enabled, false);
  assert.equal(view.schedule.effective_cron, null);
  assert.equal(view.schedule.deploy_enabled, false);
});

test("POST /api/admin/source-table/refresh：CSRF、校验、部署级禁用、冲突 409、审计与整表执行完成", async () => {
  const { headers, actor } = await adminHeaders("refresh");
  const url = "/api/admin/source-table/refresh";
  const noCsrf = await app.inject({ method: "POST", url, headers: { cookie: headers.cookie }, payload: { scope: "table" } });
  assert.equal(noCsrf.statusCode, 403);
  const badScope = await app.inject({ method: "POST", url, headers, payload: { scope: "bogus" } });
  assert.equal(badScope.statusCode, 400);
  const tooMany = await app.inject({
    method: "POST",
    url,
    headers,
    payload: { scope: "rows", record_ids: Array.from({ length: 51 }, (_, i) => `id-${i}`) },
  });
  assert.equal(tooMany.statusCode, 400);
  assert.match(tooMany.json().detail, /最多刷新 50 行/);
  const unknownDoc = await app.inject({ method: "POST", url, headers, payload: { scope: "docs", urls: ["https://example.test/unknown"] } });
  assert.equal(unknownDoc.statusCode, 400);
  assert.match(unknownDoc.json().detail, /未知的解读文档链接/);

  delete process.env.FEISHU_SOURCE_TABLE_APP_TOKEN;
  const unconfigured = await app.inject({ method: "POST", url, headers, payload: { scope: "table" } });
  assert.equal(unconfigured.statusCode, 409);
  assert.match(unconfigured.json().detail, /未配置飞书/);
  process.env.FEISHU_SOURCE_TABLE_APP_TOKEN = TOKEN;

  config.sourceTableSyncEnabled = false;
  const deployOff = await app.inject({ method: "POST", url, headers, payload: { scope: "table" } });
  assert.equal(deployOff.statusCode, 409);
  assert.match(deployOff.json().detail, /部署级开关已关闭/);
  config.sourceTableSyncEnabled = true;

  const first = await app.inject({ method: "POST", url, headers, payload: { scope: "table" } });
  assert.equal(first.statusCode, 200);
  const run = first.json().run;
  assert.equal(run.trigger_kind, "manual");
  assert.equal(run.scope, "table");
  assert.equal(run.status, "queued");
  assert.equal(run.actor, actor);
  assert.equal(run.target_count, 0);
  const audits = await sql<{ reason: string | null; after: Record<string, unknown> }[]>`
    SELECT reason, after FROM audit_log WHERE action = 'source-table.refresh' ORDER BY id`;
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.reason, null);
  assert.deepEqual(audits[0]!.after, { runId: run.id, scope: "table", force: false });

  const view = (await app.inject({ method: "GET", url: "/api/admin/source-table", headers })).json();
  assert.equal(view.active_run.id, run.id);
  const conflict = await app.inject({ method: "POST", url, headers, payload: { scope: "rows", record_ids: ["adm-row-1"] } });
  assert.equal(conflict.statusCode, 409);
  assert.match(conflict.json().detail, /已有刷新任务进行中/);

  const originalFetch = globalThis.fetch;
  const tableRecords = seedRecords();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathname = new URL(raw).pathname;
    if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (pathname.endsWith("/records/search")) return json({ code: 0, data: { items: tableRecords, has_more: false } });
    if (pathname.includes("/comments")) return json({ code: 0, data: { items: [], has_more: false } });
    if (pathname.endsWith("/documents/ADMIN_DOC_1")) return json({ code: 0, data: { document: { revision_id: "3", title: "法规甲解读" } } });
    if (pathname.endsWith("/documents/ADMIN_DOC_2")) return json({ code: 1770032, msg: "permission denied" });
    if (pathname.endsWith("/documents/ADMIN_DOC_1/blocks")) return json({ code: 0, data: { items: [], has_more: false } });
    return json({ code: 404, msg: `unexpected ${raw}` }, 404);
  }) as typeof fetch;
  try {
    await executeRun(run.id);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const doneView = (await app.inject({ method: "GET", url: "/api/admin/source-table", headers })).json();
  assert.equal(doneView.active_run, null);
  const doneRun = doneView.runs.items.find((item: { id: number }) => item.id === run.id);
  assert.equal(doneRun.status, "partial");
  assert.deepEqual(doneRun.summary.rows, { created: 0, updated: 0, removed: 0 });
  assert.deepEqual(doneRun.summary.docs, { total: 2, processed: 1, failed: 1 });
  assert.equal(doneView.overview.last_sync.status, "ok");
});

test("POST 手动刷新 docs（force）与 rows 的审计与执行结果", async () => {
  const { headers } = await adminHeaders("scopes");
  const url = "/api/admin/source-table/refresh";
  const originalFetch = globalThis.fetch;

  const docsRes = await app.inject({ method: "POST", url, headers, payload: { scope: "docs", urls: [DOC1], force: true } });
  assert.equal(docsRes.statusCode, 200);
  const docsRun = docsRes.json().run;
  assert.equal(docsRun.scope, "docs");
  assert.equal(docsRun.target_count, 1);
  const docsAudit = await sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'source-table.refresh' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(docsAudit[0]!.after, { runId: docsRun.id, scope: "docs", urls: [DOC1], force: true });

  globalThis.fetch = (async (input: string | URL | Request) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathname = new URL(raw).pathname;
    if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (pathname.includes("/comments")) return json({ code: 0, data: { items: [], has_more: false } });
    if (pathname.endsWith("/documents/ADMIN_DOC_1")) return json({ code: 0, data: { document: { revision_id: "3", title: "法规甲解读" } } });
    if (pathname.endsWith("/documents/ADMIN_DOC_1/blocks")) {
      return json({
        code: 0,
        data: {
          items: [
            { block_id: "page", block_type: 1, children: ["p"] },
            { block_id: "p", block_type: 2, text: { elements: [{ text_run: { content: "强制刷新正文" } }] } },
          ],
          has_more: false,
        },
      });
    }
    return json({ code: 404, msg: `unexpected ${raw}` }, 404);
  }) as typeof fetch;
  try {
    await executeRun(docsRun.id);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const [docsDone] = await sql<{ status: string; summary: Record<string, unknown> }[]>`SELECT status, summary FROM source_table_refresh_runs WHERE id = ${docsRun.id}`;
  assert.equal(docsDone!.status, "ok");
  assert.deepEqual(docsDone!.summary, { docs: { total: 1, processed: 1, failed: 0 } });
  const [doc1Row] = await sql<{ content_html: string | null; revision_id: string | null }[]>`SELECT content_html, revision_id FROM source_table_docs WHERE url = ${DOC1}`;
  assert.match(doc1Row!.content_html ?? "", /强制刷新正文/);
  assert.equal(doc1Row!.revision_id, "3");

  const rowsRes = await app.inject({ method: "POST", url, headers, payload: { scope: "rows", record_ids: ["adm-row-1"] } });
  assert.equal(rowsRes.statusCode, 200);
  const rowsRun = rowsRes.json().run;
  assert.equal(rowsRun.scope, "rows");
  assert.equal(rowsRun.target_count, 1);
  const rowsAudit = await sql<{ after: Record<string, unknown> }[]>`SELECT after FROM audit_log WHERE action = 'source-table.refresh' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(rowsAudit[0]!.after, { runId: rowsRun.id, scope: "rows", record_ids: ["adm-row-1"], force: false });

  globalThis.fetch = (async (input: string | URL | Request) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathname = new URL(raw).pathname;
    if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (pathname.endsWith("/records/batch_get")) {
      return json({
        code: 0,
        data: { records: [rec("adm-row-1", "ADM-001", "法规甲新", { 地区: "中国", 解读状态: ["AI解读-法规"], 法规解读链接: [{ link: DOC1, text: "解读", type: "url" }] })] },
      });
    }
    if (pathname.includes("/comments")) return json({ code: 0, data: { items: [], has_more: false } });
    if (pathname.endsWith("/documents/ADMIN_DOC_1")) return json({ code: 0, data: { document: { revision_id: "3", title: "法规甲解读" } } });
    return json({ code: 404, msg: `unexpected ${raw}` }, 404);
  }) as typeof fetch;
  try {
    await executeRun(rowsRun.id);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const [rowsDone] = await sql<{ status: string; summary: Record<string, unknown> }[]>`SELECT status, summary FROM source_table_refresh_runs WHERE id = ${rowsRun.id}`;
  assert.equal(rowsDone!.status, "ok");
  assert.deepEqual(rowsDone!.summary, {
    rows: { created: 0, updated: 1, removed: 0 },
    docs: { total: 1, processed: 1, failed: 0 },
  });
  const [row1] = await sql<{ title: string }[]>`SELECT title FROM source_table_rows WHERE record_id = 'adm-row-1'`;
  assert.equal(row1!.title, "法规甲新");
});
