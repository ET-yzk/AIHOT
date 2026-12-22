// 正式 /admin/source-table 页面：概览与配置卡片、日程保存（400 错误留在弹窗、成功后审计提示）、
// 文档/行/运行历史标签页、行抽屉、手动刷新弹窗（409 内联错误与提交成功）、活跃任务轮询与完成提示。
// Run after `npm run build -w @aihot/web`. Real production server/router, synthetic HTTP API only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

const DOC1 = "https://demo.feishu.cn/docx/WEB_DOC_1";
const DOC2 = "https://demo.feishu.cn/docx/WEB_DOC_2";
const AT = "2026-12-22T02:00:00.000Z";
const ACTOR = "后台测试";

const row1 = {
  record_id: "row-1",
  slug: "row-1",
  code: "WEB-001",
  title: "网络法规甲",
  region: "中国",
  lifecycle: "正式发布",
  publish_org: "全国汽标委",
  vehicle_class: "乘用车",
  regulation_interpretation_state: "AI解读",
  business_interpretation_state: null,
  regulation_interpretation_url: DOC1,
  business_interpretation_url: null,
  published_on: "2026-01-01",
  effective_on: "2026-07-01",
  checked_on: "2026-12-20",
  updated_on: "2026-12-21",
  created_on: "2026-01-01",
};

const row2 = {
  ...row1,
  record_id: "row-2",
  slug: "row-2",
  code: "WEB-002",
  title: "网络法规乙",
  region: "欧洲",
  lifecycle: "征求意见稿",
  vehicle_class: "商用车",
  regulation_interpretation_state: null,
  business_interpretation_state: "人工解读",
  regulation_interpretation_url: null,
  business_interpretation_url: DOC2,
  updated_on: "2026-12-20",
};

const doc1 = {
  url: DOC1,
  title: "法规甲解读",
  revision_id: "3",
  ready: true,
  has_body: true,
  synced_at: "2026-12-21T08:00:00.000Z",
  attempted_at: "2026-12-21T08:00:00.000Z",
  error: null,
  comment_count: 2,
  linked_rows: 1,
  linked_codes: ["WEB-001"],
};

const doc2 = {
  url: DOC2,
  title: "法规乙解读",
  revision_id: "1",
  ready: false,
  has_body: false,
  synced_at: null,
  attempted_at: "2026-12-21T09:00:00.000Z",
  error: "读文档块失败：forBidden (1770032)",
  comment_count: 0,
  linked_rows: 1,
  linked_codes: ["WEB-002"],
};

interface Run {
  id: number;
  trigger_kind: string;
  scope: string;
  status: string;
  actor: string;
  target_count: number;
  summary: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

const oldRun: Run = {
  id: 1,
  trigger_kind: "schedule",
  scope: "table",
  status: "ok",
  actor: "worker",
  target_count: 0,
  summary: { rows: { created: 1, updated: 2, removed: 0 }, docs: { total: 2, processed: 2, failed: 0 } },
  error: null,
  created_at: "2026-12-21T00:00:00.000Z",
  started_at: "2026-12-21T00:00:00.000Z",
  finished_at: "2026-12-21T00:01:00.000Z",
};

type ScheduleState = {
  enabled: boolean;
  cron: string;
  effective_cron: string | null;
  source: "settings" | "env";
  deploy_enabled: boolean;
  updated_at: string | null;
  updated_by: string | null;
  next_runs: string[];
};
let scheduleState: ScheduleState = {
  enabled: true,
  cron: "0 */6 * * *",
  effective_cron: "0 */6 * * *",
  source: "env",
  deploy_enabled: true,
  updated_at: null,
  updated_by: null,
  next_runs: ["2026-12-22T04:00:00.000Z", "2026-12-22T10:00:00.000Z", "2026-12-22T16:00:00.000Z"],
};
let activeRun: Run | null = null;
let runsState: Run[] = [oldRun];
let scheduleAttempts = 0;
let refreshMode: "ok" | "conflict" = "conflict";
let sourceTableReads = 0;
let manyDocs = false;
const writes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];

function makeView(search: URLSearchParams) {
  const docs = manyDocs
    ? Array.from({ length: 51 }, (_, index) => ({
        ...doc1,
        url: `https://demo.feishu.cn/docx/LIMIT_${index}`,
        title: `限制文档 ${index}`,
        linked_rows: 0,
        linked_codes: [],
      }))
    : [doc1, doc2];
  const q = (search.get("q") ?? "").toLowerCase();
  const region = search.get("region") ?? "";
  const interpretation = search.get("interpretation") ?? "";
  const items = [row1, row2].filter((row) => {
    if (region && row.region !== region) return false;
    if (interpretation === "regulation" && !(row.regulation_interpretation_state || row.regulation_interpretation_url)) return false;
    if (interpretation === "business" && !(row.business_interpretation_state || row.business_interpretation_url)) return false;
    if (interpretation === "none" && (row.regulation_interpretation_state || row.regulation_interpretation_url || row.business_interpretation_state || row.business_interpretation_url)) return false;
    if (q && !`${row.code}\n${row.title}\n${row.record_id}`.toLowerCase().includes(q)) return false;
    return true;
  });
  return {
    configured: true,
    deploy_enabled: true,
    feishu_web_url: "https://demo.feishu.cn/base/web",
    missing_env: [],
    config: {
      table_name: "信源表_v2.0",
      app_token_masked: "bascn••••1234",
      table_id: "tbl_web_test",
      web_url: "https://demo.feishu.cn/base/web",
      deploy_enabled: true,
      default_cron: "0 */6 * * *",
    },
    overview: {
      rows: 2,
      docs: docs.length,
      docs_ready: manyDocs ? docs.length : 1,
      docs_failed: manyDocs ? 0 : 1,
      comments: 2,
      last_sync: {
        status: "ok",
        at: AT,
        last_ok_at: AT,
        rows: 2,
        created: 0,
        updated: 1,
        removed: 0,
        error: null,
        every: "每 6 小时",
      },
    },
    schedule: scheduleState,
    active_run: activeRun,
    rows: { items, page: 1, page_size: 25, total: items.length, has_more: false, regions: ["中国", "欧洲"] },
    docs,
    runs: { items: runsState, page: 1, page_size: 20, total: runsState.length, has_more: false },
  };
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => resolve(raw));
  });
}

const api = fakeApi(async (url, res, req) => {
  if (url.pathname === "/api/admin/me") return { name: ACTOR, csrf: "fixture-csrf", dev: true };
  if (url.pathname === "/api/admin/nav-counts") return {};
  if (req.method === "GET" && url.pathname === "/api/admin/source-table") {
    sourceTableReads += 1;
    return makeView(url.searchParams);
  }
  if (req.method === "PUT" && url.pathname === "/api/admin/source-table/schedule") {
    const body = JSON.parse(await readBody(req)) as { enabled: boolean; cron: string; reason: string };
    writes.push({ method: "PUT", path: url.pathname, body });
    scheduleAttempts += 1;
    if (scheduleAttempts === 1) {
      res.statusCode = 400;
      return { detail: "触发间隔不能小于 15 分钟（当前约 10 分钟）" };
    }
    scheduleState = {
      enabled: body.enabled,
      cron: body.cron,
      effective_cron: body.enabled ? body.cron : null,
      source: "settings",
      deploy_enabled: true,
      updated_at: AT,
      updated_by: ACTOR,
      next_runs: body.enabled ? ["2026-12-22T18:00:00.000Z", "2026-12-23T18:00:00.000Z", "2026-12-24T18:00:00.000Z"] : [],
    };
    return scheduleState;
  }
  if (req.method === "POST" && url.pathname === "/api/admin/source-table/refresh") {
    const body = JSON.parse(await readBody(req)) as { scope: string; record_ids?: string[]; urls?: string[]; force?: boolean };
    writes.push({ method: "POST", path: url.pathname, body });
    if (refreshMode === "conflict") {
      res.statusCode = 409;
      return { detail: "已有刷新任务进行中：整表（开始于 2026-12-22 10:00）" };
    }
    const run: Run = {
      id: runsState.length + 10,
      trigger_kind: "manual",
      scope: body.scope,
      status: "queued",
      actor: ACTOR,
      target_count: body.scope === "table" ? 0 : body.scope === "rows" ? (body.record_ids?.length ?? 0) : (body.urls?.length ?? 0),
      summary: null,
      error: null,
      created_at: AT,
      started_at: null,
      finished_at: null,
    };
    activeRun = run;
    runsState = [run, ...runsState];
    return { run };
  }
  return undefined;
});

let web: WebServer;
let browser: Browser;

before(async () => {
  web = await startWebServer(api);
  browser = await chromium.launch({ channel: "chromium" });
});
after(async () => {
  await browser?.close();
  await web?.stop();
});

test("the source-table admin page renders the approved layout, saves a schedule with inline errors, refreshes docs/rows and polls the active run", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(web.origin + "/admin/source-table");
    await expect(page.getByRole("heading", { name: "法规信源", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "法规信源", exact: true }).first()).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("config-card")).toBeVisible();
    await expect(page.getByTestId("config-card")).toContainText("信源表_v2.0");
    await expect(page.getByTestId("config-card")).toContainText("bascn••••1234");
    await expect(page.getByTestId("config-card")).toContainText("tbl_web_test");
    await expect(page.getByTestId("config-card")).toContainText("FEISHU_SOURCE_TABLE_APP_TOKEN");
    await expect(page.getByTestId("config-card")).toContainText("SOURCE_TABLE_SYNC_ENABLED=true");
    await expect(page.getByTestId("config-card")).toContainText("优先级：部署级开关（关闭则全禁）");
    await expect(page.getByTestId("schedule-card")).toBeVisible();
    await expect(page.getByTestId("next-runs")).toContainText("接下来 3 次运行");
    await expect(page.getByRole("link", { name: /打开飞书表格/ })).toHaveAttribute("href", "https://demo.feishu.cn/base/web");
    await expect(page.getByTestId("overview")).toContainText("信源行");
    await expect(page.getByTestId("overview")).toContainText("解读文档");
    assert.ok(sourceTableReads >= 1);

    // 日程保存：第一次 400 在弹窗内显示且不关闭，第二次成功并刷新配置卡片来源。
    await page.getByLabel("频率预设").selectOption("0 2 * * *");
    await expect(page.getByLabel("cron 表达式")).toHaveValue("0 2 * * *");
    await expect(page.getByTestId("schedule-card")).toContainText("按此表达式：每天 02:00");
    await page.getByRole("button", { name: "保存日程" }).click();
    const dialog = page.locator('form[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("保存同步日程");
    await dialog.locator("textarea").fill("调整夜间同步");
    await dialog.getByRole("button", { name: "保存日程" }).click();
    await expect(dialog.getByRole("alert")).toContainText("触发间隔不能小于 15 分钟（当前约 10 分钟）");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "保存日程" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("日程已保存，约 1 分钟内生效")).toBeVisible();
    await expect(page.getByTestId("config-card")).toContainText("后台设置 · 后台测试");
    const scheduleWrite = writes.find((w) => w.method === "PUT");
    assert.deepEqual(scheduleWrite?.body, { enabled: true, cron: "0 2 * * *", reason: "调整夜间同步" });

    // 解读文档：筛选失败、刷新单篇（先 409 内联错误，再提交成功并出现活跃任务）。
    await page.getByRole("tab", { name: /解读文档/ }).click();
    await expect(page.getByTestId("docs-card")).toBeVisible();
    await expect(page.getByTestId("docs-card")).toContainText("法规甲解读");
    await expect(page.getByTestId("docs-card")).toContainText("法规乙解读");
    await page.getByRole("button", { name: /^失败/ }).click();
    await expect(page.getByTestId("docs-card")).not.toContainText("法规甲解读");
    await expect(page.getByTestId("docs-card")).toContainText("法规乙解读");
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    const refreshDialog = page.locator('form[role="dialog"]');
    await expect(refreshDialog).toContainText("刷新选中文档（1 篇）");
    await refreshDialog.getByTestId("force-refetch").check();
    await refreshDialog.getByRole("button", { name: "开始刷新" }).click();
    await expect(refreshDialog.getByRole("alert")).toContainText("已有刷新任务进行中");
    await expect(refreshDialog).toBeVisible();
    refreshMode = "ok";
    await refreshDialog.getByRole("button", { name: "开始刷新" }).click();
    await expect(refreshDialog).toBeHidden();
    await expect(page.getByText("已提交刷新任务：文档 × 1")).toBeVisible();
    const docsWrite = writes.filter((w) => w.method === "POST").at(-1);
    assert.deepEqual(docsWrite?.body, { scope: "docs", urls: [DOC2], force: true });
    await expect(page.getByTestId("active-run-pill")).toContainText("文档 × 1");

    // 活跃任务存在时轮询 loader；结束后通过运行历史看到结果并提示完成。
    const readsWithActive = sourceTableReads;
    await expect.poll(() => sourceTableReads, { timeout: 8_000 }).toBeGreaterThan(readsWithActive);
    const active = activeRun!;
    activeRun = null;
    runsState = runsState.map((run) =>
      run.id === active.id
        ? { ...run, status: "ok", summary: { docs: { total: 1, processed: 1, failed: 0 } }, started_at: AT, finished_at: AT }
        : run,
    );
    await page.getByRole("tab", { name: /运行历史/ }).click();
    await expect(page.getByTestId("runs-card")).toBeVisible();
    await expect(page.getByText("刷新完成：成功 1 · 失败 0")).toBeVisible();
    await expect(page.getByTestId("runs-card")).toContainText("文档 × 1");

    // 信源行：搜索防抖写 URL、勾选刷新（rows scope）、行详情抽屉。
    await page.getByRole("tab", { name: /信源行/ }).click();
    await expect(page.getByTestId("rows-card")).toBeVisible();
    await page.getByLabel("搜索信源行").fill("WEB-002");
    await expect(page.getByTestId("rows-card")).not.toContainText("网络法规甲");
    await expect(page.getByTestId("rows-card")).toContainText("网络法规乙");
    await expect(page).toHaveURL(/[?&]q=WEB-002/);
    await page.getByLabel("搜索信源行").fill("");
    await expect(page.getByTestId("rows-card")).toContainText("网络法规甲");
    await page.getByLabel("选择信源行 WEB-001").check();
    await page.getByRole("button", { name: "刷新所选行 (1)" }).click();
    const rowsDialog = page.locator('form[role="dialog"]');
    await expect(rowsDialog).toContainText("刷新所选行（1 行）");
    await rowsDialog.getByRole("button", { name: "开始刷新" }).click();
    await expect(rowsDialog).toBeHidden();
    const rowsWrite = writes.filter((w) => w.method === "POST").at(-1);
    assert.deepEqual(rowsWrite?.body, { scope: "rows", record_ids: ["row-1"] });

    await page.getByText("网络法规甲", { exact: true }).click();
    const drawer = page.getByTestId("row-drawer");
    await expect(drawer).toBeVisible();
    await expect(page.getByRole("dialog", { name: "信源行详情" })).toBeVisible();
    await expect(drawer).toContainText("revision 3");
    await expect(drawer.getByRole("link", { name: /查看站内详情/ })).toHaveAttribute("href", "/sources/row-1");
    await drawer.getByRole("button", { name: "关闭详情" }).click();
    await expect(drawer).toBeHidden();
  } finally {
    await context.close();
  }
});

test("docs selection refuses more than 50 targets at once", async () => {
  manyDocs = true;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(web.origin + "/admin/source-table?tab=docs");
    await expect(page.getByTestId("docs-card")).toBeVisible();
    await expect(page.getByTestId("docs-card")).toContainText("解读文档（51）");
    await page.getByLabel("选择全部符合条件的解读文档").click();
    await expect(page.getByText("一次最多刷新 50 篇文档，请减少勾选")).toBeVisible();
    await expect(page.getByTestId("docs-card")).toContainText("已选 0 篇");
  } finally {
    await context.close();
  }
});
