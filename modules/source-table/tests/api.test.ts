// /api/site/source-table 的接口契约：筛选、旧 slug 返回规范 slug、解读正文摘要与媒体头。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "../../../site/modules/server.ts";
import { buildApp } from "../../../apps/api/src/app.ts";
import { importSnapshot } from "../sync.ts";

installModules(SERVER_MODULES);
const app = await buildApp();
const DOC_URL = "https://demo.feishu.cn/docx/API_REG";
const MEDIA_TOKEN = "d".repeat(64);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9]);

const record = (id: string, code: string, fields: Record<string, unknown> = {}) => ({
  record_id: id,
  fields: { 法规编号: code, 法规全称: [{ text: `法规 ${code}` }], ...fields },
});

before(async () => {
  await sql`DELETE FROM source_table_rows`;
  await sql`DELETE FROM source_table_slug_aliases`;
  await sql`DELETE FROM source_table_docs`;
  await sql`DELETE FROM source_table_doc_assets`;
  await sql`DELETE FROM source_table_doc_comments`;
  await importSnapshot([
    record("api-row-1", "API-OLD-2020", {
      地区: "中国",
      生命周期阶段: "正式发布",
      业务分类: ["DMS"],
      车型分类: "乘用车",
      解读状态: ["AI解读-法规"],
      负责人: [{ name: "张三" }],
      法规解读链接: [{ link: DOC_URL, text: "法规解读", type: "url" }],
    }),
    record("api-row-2", "API-OVERSEAS", {
      地区: "欧洲",
      生命周期阶段: "正式发布",
      业务分类: ["AVS"],
      车型分类: "商用车",
      解读状态: ["人工解读-业务"],
    }),
  ]);
  // 同一条记录改编号：旧 slug 留别名。
  await importSnapshot([
    record("api-row-1", "API-NEW-2021", {
      地区: "中国",
      生命周期阶段: "正式发布",
      业务分类: ["DMS"],
      车型分类: "乘用车",
      解读状态: ["AI解读-法规"],
      负责人: [{ name: "张三" }],
      法规解读链接: [{ link: DOC_URL, text: "法规解读", type: "url" }],
    }),
    record("api-row-2", "API-OVERSEAS", {
      地区: "欧洲",
      生命周期阶段: "正式发布",
      业务分类: ["AVS"],
      车型分类: "商用车",
      解读状态: ["人工解读-业务"],
    }),
  ]);
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES (${DOC_URL}, '接口解读文档', '7', '<p>接口返回的解读正文</p>', now(), now(), NULL)`;
  await sql`
    INSERT INTO source_table_doc_assets (token, content_type, body, fetched_at)
    VALUES (${MEDIA_TOKEN}, 'image/png', ${PNG}, now())`;
  await sql`
    INSERT INTO source_table_doc_comments (url, comment_id, quote, content, is_solved, created_at)
    VALUES (${DOC_URL}, 'c-api', '引用片段', '接口评论正文', false, '2026-12-17T01:00:00Z')`;
});

after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

test("列表接口支持新筛选参数与旧参数，条目带四个解读字段", async () => {
  const filtered = await app.inject({ method: "GET", url: `/api/site/source-table?group=incabin&market=cn&vehicle=${encodeURIComponent("乘用车")}&interpretation=ai` });
  assert.equal(filtered.statusCode, 200);
  const body = JSON.parse(filtered.body);
  assert.equal(body.total, 1);
  assert.equal(body.items[0].slug, "api-new-2021");
  assert.equal(body.items[0].regulationInterpretationState, "AI解读");
  assert.equal(body.items[0].businessInterpretationState, null);
  assert.equal(body.items[0].regulationInterpretationUrl, DOC_URL);
  assert.equal(body.items[0].businessInterpretationUrl, null);
  assert.equal(body.items[0].regulationInterpretationTitle, "接口解读文档");
  assert.equal(body.items[0].businessInterpretationTitle, null);
  assert.deepEqual(body.items[0].owners, ["张三"]);
  assert.ok(Array.isArray(body.facets.region));

  const legacy = await app.inject({ method: "GET", url: `/api/site/source-table?region=${encodeURIComponent("中国")}&business=DMS` });
  assert.equal(legacy.statusCode, 200);
  const legacyBody = JSON.parse(legacy.body);
  assert.equal(legacyBody.total, 1);
  assert.equal(legacyBody.items[0].code, "API-NEW-2021");
});

test("列表接口支持地区、车型与业务分类多选重复参数", async () => {
  const get = async (query: string) => {
    const res = await app.inject({ method: "GET", url: `/api/site/source-table?${query}` });
    assert.equal(res.statusCode, 200);
    return JSON.parse(res.body);
  };
  const bothMarkets = await get("market=cn&market=overseas");
  assert.equal(bothMarkets.total, 2);
  const cn = await get("market=cn");
  assert.deepEqual(cn.items.map((item: { code: string }) => item.code), ["API-NEW-2021"]);
  const overseas = await get("market=overseas");
  assert.deepEqual(overseas.items.map((item: { code: string }) => item.code), ["API-OVERSEAS"]);
  const allMarket = await get("market=all");
  assert.equal(allMarket.total, 2);
  const vehicles = await get(`vehicle=${encodeURIComponent("乘用车")}&vehicle=${encodeURIComponent("商用车")}`);
  assert.equal(vehicles.total, 2);
  const commercial = await get(`vehicle=${encodeURIComponent("商用车")}`);
  assert.deepEqual(commercial.items.map((item: { code: string }) => item.code), ["API-OVERSEAS"]);
  const businesses = await get("business=DMS&business=AVS");
  assert.equal(businesses.total, 2);
  const dms = await get("business=DMS");
  assert.deepEqual(dms.items.map((item: { code: string }) => item.code), ["API-NEW-2021"]);
});

test("详情接口：旧 slug 返回规范 slug 与两份解读摘要", async () => {
  const old = await app.inject({ method: "GET", url: "/api/site/source-table/api-old-2020" });
  assert.equal(old.statusCode, 200);
  const body = JSON.parse(old.body);
  assert.equal(body.slug, "api-new-2021");
  assert.equal(body.interpretations.regulation.state, "ready");
  assert.equal(body.interpretations.regulation.sourceUrl, DOC_URL);
  assert.equal(body.interpretations.regulation.title, "接口解读文档");
  assert.equal(body.regulationInterpretationTitle, "接口解读文档");
  assert.equal(body.interpretations.regulation.stale, false);
  assert.ok(body.interpretations.regulation.syncedAt);
  assert.equal(body.interpretations.business.state, "empty");
  assert.equal(body.regulationInterpretationState, "AI解读");
  assert.equal(body.businessInterpretationState, null);
  assert.equal("html" in body.interpretations.regulation, false, "详情不内联大正文");
  assert.equal(body.fields.some((field: { label: string }) => field.label === "认领人"), false);

  const missing = await app.inject({ method: "GET", url: "/api/site/source-table/no-such-slug" });
  assert.equal(missing.statusCode, 404);
});

test("解读正文接口：ready / empty / 404 与非法 kind", async () => {
  const ready = await app.inject({ method: "GET", url: "/api/site/source-table/api-new-2021/interpretation/regulation" });
  assert.equal(ready.statusCode, 200);
  const readyBody = JSON.parse(ready.body);
  assert.equal(readyBody.kind, "regulation");
  assert.equal(readyBody.state, "ready");
  assert.equal(readyBody.html, "<p>接口返回的解读正文</p>");
  assert.equal(readyBody.sourceUrl, DOC_URL);
  assert.equal(readyBody.title, "接口解读文档");
  assert.equal(readyBody.comments.length, 1);
  assert.equal(readyBody.comments[0].id, "c-api");
  assert.equal(readyBody.comments[0].quote, "引用片段");
  assert.equal(readyBody.comments[0].content, "接口评论正文");
  assert.equal(readyBody.comments[0].solved, false);
  assert.ok(readyBody.comments[0].createdAt);

  const empty = await app.inject({ method: "GET", url: "/api/site/source-table/api-new-2021/interpretation/business" });
  assert.equal(empty.statusCode, 200);
  const emptyBody = JSON.parse(empty.body);
  assert.equal(emptyBody.state, "empty");
  assert.equal(emptyBody.html, null);
  assert.equal(emptyBody.sourceUrl, null);
  assert.deepEqual(emptyBody.comments, []);

  const badKind = await app.inject({ method: "GET", url: "/api/site/source-table/api-new-2021/interpretation/other" });
  assert.equal(badKind.statusCode, 404);
  const missing = await app.inject({ method: "GET", url: "/api/site/source-table/nope/interpretation/regulation" });
  assert.equal(missing.statusCode, 404);
});

test("媒体接口：白名单缓存图片、nosniff、长缓存，未知与非法 token 404", async () => {
  const ok = await app.inject({ method: "GET", url: `/api/site/source-table/media/${MEDIA_TOKEN}` });
  assert.equal(ok.statusCode, 200);
  assert.match(ok.headers["content-type"] as string, /image\/png/);
  assert.equal(ok.headers["x-content-type-options"], "nosniff");
  assert.match(ok.headers["cache-control"] as string, /max-age=31536000/);
  assert.deepEqual(ok.rawPayload, PNG);

  const unknown = await app.inject({ method: "GET", url: `/api/site/source-table/media/${"e".repeat(64)}` });
  assert.equal(unknown.statusCode, 404);
  const invalid = await app.inject({ method: "GET", url: "/api/site/source-table/media/not-a-token" });
  assert.equal(invalid.statusCode, 404);
});
