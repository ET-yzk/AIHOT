// The mapping from Feishu's value shapes and the whole-table replace, on records that look exactly
// like the ones the API returns (rich-text arrays, a link object, millisecond dates, a person array).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { listRows, loadInterpretation, loadMedia, loadRow } from "../read.ts";
import { fetchRecordsByIds, importSnapshot, interpretationStatesOf, mapRecord, mapRecords, readWatermark, slugFor, writeRows } from "../sync.ts";

const T = "st-test";

function record(id: string, fields: Record<string, unknown>) {
  return { record_id: id, fields };
}

const richText = (text: string) => [{ text, type: "text" }];

function fixture(): Array<{ record_id: string; fields: Record<string, unknown> }> {
  return [
    record(`${T}-a`, {
      法规编号: richText("GB/T 41797-2022"),
      法规全称: richText("驾驶员注意力监测系统性能要求及试验方法"),
      地区: "中国",
      生命周期阶段: "正式发布",
      业务分类: ["DMS", "ADAS"],
      产品功能: ["疲劳检测"],
      法规认证类型: "推荐",
      发布机构: richText("全国汽标委"),
      适用国家: ["中国"],
      适用车型: richText("乘用车"),
      车型分类: "乘用车",
      发布日期: 1644508800000,
      实施日期: 1682899200000,
      修订日期: null,
      征求意见截止日期: null,
      报批稿截止日期: null,
      原文链接: [{ link: "https://example.test/a", text: "官方原文", type: "url" }],
      原文入库: "已入库",
      原文获取方式: "网页在线阅读",
      印证状态: "已印证",
      印证策略: richText("T1 + 行业转载"),
      "信源T1-官方": richText("中汽中心"),
      "信源T2-行业": null,
      "信源T3-资讯": null,
      订阅状态: "高频监控",
      解读状态: ["AI解读-法规"],
      负责人: [{ name: "张三" }, { en_name: "Li Si" }, { name: "张三" }],
      认领人: [{ name: "旧认领人" }],
      法规解读链接: [{ link: "https://example.test/jiedu", text: "法规解读", type: "url" }],
      业务解读链接: "[业务解读](https://example.test/yewu)",
      核心摘要: richText("摘要文本"),
      影响评估: richText("影响文本"),
      上次检查日期: 1763337600000,
      创建时间: 1763337600000,
      更新时间: 1763424000000,
    }),
    record(`${T}-b`, {
      法规编号: null,
      法规全称: richText("没有编号的规程"),
      地区: "欧盟",
      生命周期阶段: "征求意见稿",
      业务分类: ["功能安全"],
      产品功能: [],
      原文链接: richText("[标题](https://example.test/b)"),
    }),
  ];
}

after(async () => {
  await sql`DELETE FROM source_table_rows WHERE record_id LIKE ${T + "%"}`;
  await sql`DELETE FROM source_table_slug_aliases WHERE record_id LIKE ${T + "%"}`;
  await sql`DELETE FROM source_table_docs`;
  await sql`DELETE FROM source_table_doc_assets`;
  await closeDb();
});

test("maps Feishu's shapes onto the columns the pages read", () => {
  const [row] = mapRecords(fixture());
  assert.equal(row!.code, "GB/T 41797-2022");
  assert.equal(row!.slug, "gb-t-41797-2022");
  assert.equal(row!.title, "驾驶员注意力监测系统性能要求及试验方法");
  assert.deepEqual(row!.businessCategories, ["DMS", "ADAS"]);
  assert.equal(row!.vehicleClass, "乘用车");
  assert.equal(row!.publishedOn, "2022-02-11");
  assert.equal(row!.effectiveOn, "2023-05-01");
  assert.equal(row!.revisedOn, null);
  assert.equal(row!.originUrl, "https://example.test/a");
  assert.equal(row!.summary, "摘要文本");
  assert.equal(row!.sourceT2, null);
  assert.equal(row!.checkedOn, "2025-11-17");
  assert.equal(row!.regulationInterpretationState, "AI解读");
  assert.equal(row!.businessInterpretationState, null);
  assert.deepEqual(row!.owners, ["张三", "Li Si"]);
  assert.equal(row!.regulationInterpretationUrl, "https://example.test/jiedu");
  assert.equal(row!.businessInterpretationUrl, "https://example.test/yewu");
  assert.equal(row!.owners.includes("旧认领人"), false);
});

test("解读状态多选按法规/业务后缀拆分，未解读与无后缀值不猜测归属", () => {
  assert.deepEqual(interpretationStatesOf(["AI解读-法规"]), { regulation: "AI解读", business: null });
  assert.deepEqual(interpretationStatesOf(["人工审核-法规", "人工解读-业务"]), { regulation: "人工审核", business: "人工解读" });
  assert.deepEqual(interpretationStatesOf(["未解读"]), { regulation: null, business: null });
  assert.deepEqual(interpretationStatesOf(["AI解读-业务"]), { regulation: null, business: "AI解读" });
  assert.deepEqual(interpretationStatesOf("人工解读-法规"), { regulation: "人工解读", business: null });
  assert.deepEqual(interpretationStatesOf(["AI解读", "未知选项"]), { regulation: null, business: null });
  assert.deepEqual(interpretationStatesOf(null), { regulation: null, business: null });
});

test("a record without a code falls back to the record id, and a Markdown link is still read", () => {
  const [, row] = mapRecords(fixture());
  assert.equal(row!.slug, `reg-${T}-b`);
  assert.equal(row!.originUrl, "https://example.test/b");
  // 车型分类在飞书是必填，但历史行可能还没回填：缺字段照常入库为 null，不丢行。
  assert.equal(row!.vehicleClass, null);
});

test("two records with the same code get distinct slugs", () => {
  const taken = new Set<string>();
  const first = slugFor(`${T}-x`, "GB 44495-2024", taken);
  taken.add(first);
  const second = slugFor(`${T}-y`, "GB 44495-2024", taken);
  assert.equal(first, "gb-44495-2024");
  assert.equal(second, "gb-44495-2024-2");
  assert.equal(mapRecord(record(`${T}-x`, {}), new Set<string>()).slug, `reg-${T}-x`);
});

test("importing the same snapshot twice leaves the same rows and reports the diff", async () => {
  const first = await importSnapshot(fixture());
  assert.equal(first.status, "ok");
  assert.equal(first.rows, 2);
  const second = await importSnapshot(fixture());
  assert.equal(second.rows, 2);
  assert.equal(second.created, 0);
  assert.equal(second.removed, 0);
  const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_rows`;
  assert.equal(count!.n, 2);
  const watermark = await readWatermark();
  assert.equal(watermark.status, "ok");
  assert.equal(watermark.runs.length, 2);
  assert.equal(watermark.runs[0]!.ok, true);
});

test("an empty snapshot is refused and leaves the rows alone", async () => {
  await assert.rejects(() => importSnapshot([]), /空/);
  const [count] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM source_table_rows`;
  assert.equal(count!.n, 2);
});

test("only the last five runs are kept", async () => {
  for (let i = 0; i < 5; i++) await importSnapshot(fixture());
  const watermark = await readWatermark();
  assert.equal(watermark.runs.length, 5);
});

test("乘用车/商用车筛选带上「两者兼有」，「两者兼有」不是独立筛选项", async () => {
  const rows: Array<[string, string, string]> = [
    ["v1", "V-1", "乘用车"],
    ["v2", "V-2", "商用车"],
    ["v3", "V-3", "两者兼有"],
    ["v4", "V-4", "未明确"],
    ["v5", "V-5", ""],
  ];
  await importSnapshot(
    rows.map(([id, code, vehicleClass]) =>
      record(`${T}-${id}`, {
        法规编号: code,
        法规全称: richText(`${vehicleClass || "未回填"}法规`),
        车型分类: vehicleClass || null,
      }),
    ),
  );

  const passenger = await listRows({ vehicleClass: ["乘用车"] });
  assert.equal(passenger.total, 2);
  assert.deepEqual(passenger.items.map((item) => item.code), ["V-1", "V-3"]);

  const commercial = await listRows({ vehicleClass: ["商用车"] });
  assert.equal(commercial.total, 2);
  assert.deepEqual(commercial.items.map((item) => item.code), ["V-2", "V-3"]);

  const unspecified = await listRows({ vehicleClass: ["未明确"] });
  assert.equal(unspecified.total, 1);
  assert.equal(unspecified.items[0]!.code, "V-4");

  // 两组一起选是并集；未回填（null）不落进「未明确」。
  const both = await listRows({ vehicleClass: ["乘用车", "商用车"] });
  assert.equal(both.total, 3);
  assert.deepEqual(both.facets.vehicleClass, [
    { value: "乘用车", count: 2 },
    { value: "商用车", count: 2 },
    { value: "未明确", count: 1 },
  ]);

  const detail = await loadRow("v-3");
  assert.equal(detail?.fields.find((field) => field.label === "车型分类")?.value, "两者兼有");
  assert.equal(detail?.extra.some((field) => field.label === "车型分类"), false);
});

test("四类链接形态都能读，非法 scheme 按空处理；负责人只读新字段", () => {
  const mapped = mapRecords([
    record(`${T}-link-a`, {
      法规编号: "L-1",
      法规解读链接: [{ link: "https://example.test/obj", text: "解读", type: "url" }],
      业务解读链接: [{ text: "[业务](https://example.test/md)", type: "text" }],
      负责人: [{ name: "张三" }, { en_name: "Li Si" }, { name: "张三" }],
      认领人: [{ name: "旧认领人" }],
    }),
    record(`${T}-link-b`, {
      法规编号: "L-2",
      法规解读链接: "https://example.test/raw",
      业务解读链接: "javascript:alert(1)",
      负责人: [{ name: "王五" }],
    }),
    record(`${T}-link-c`, {
      法规编号: "L-3",
      法规解读链接: "ftp://example.test/file",
      业务解读链接: [{ text: "  https://example.test/padded  ", type: "text" }],
      负责人: [],
    }),
  ]);
  assert.equal(mapped[0]!.regulationInterpretationUrl, "https://example.test/obj");
  assert.equal(mapped[0]!.businessInterpretationUrl, "https://example.test/md");
  assert.deepEqual(mapped[0]!.owners, ["张三", "Li Si"]);
  assert.equal(mapped[0]!.owners.includes("旧认领人"), false);
  assert.equal(mapped[1]!.regulationInterpretationUrl, "https://example.test/raw");
  assert.equal(mapped[1]!.businessInterpretationUrl, null);
  assert.equal(mapped[2]!.regulationInterpretationUrl, null);
  assert.equal(mapped[2]!.businessInterpretationUrl, "https://example.test/padded");
  assert.deepEqual(mapped[2]!.owners, []);
});

function filterFixture() {
  const base = (id: string, code: string, fields: Record<string, unknown>) =>
    record(`${T}-${id}`, { 法规编号: code, 法规全称: richText(`法规 ${code}`), ...fields });
  return [
    base("f1", "F-INCABIN-CN-AI", {
      地区: "中国", 生命周期阶段: "正式发布", 业务分类: ["DMS", "OMS"], 车型分类: "乘用车",
      法规认证类型: "强制", 原文入库: "已入库", 订阅状态: "高频监控",
      解读状态: ["AI解读-法规"], 负责人: [{ name: "张三" }], 更新时间: 1763424000000,
      法规解读链接: [{ link: "https://example.test/f1-reg", text: "解读", type: "url" }],
    }),
    base("f2", "F-INCABIN-OVERSEAS-REVIEWED", {
      地区: "欧洲", 生命周期阶段: "正式发布", 业务分类: ["DMS"], 车型分类: "两者兼有",
      法规认证类型: "推荐", 原文入库: "已入库", 订阅状态: "常规",
      解读状态: ["人工审核-业务"], 业务解读链接: "https://example.test/f2-biz",
    }),
    base("f3", "F-EXTERIOR-CN-HUMAN", {
      地区: "中国", 生命周期阶段: "征求意见稿", 业务分类: ["AVM", "哨兵"], 车型分类: "商用车",
      法规认证类型: "强制", 原文入库: "未入库", 订阅状态: "高频监控",
      解读状态: ["人工解读-法规"], 法规解读链接: "[标题](https://example.test/f3-reg)",
    }),
    base("f4", "F-INFOSEC-UN-NONE", {
      地区: "联合国/UNECE", 生命周期阶段: "正式发布", 业务分类: ["信息安全", "脱敏"], 车型分类: "未明确",
      法规认证类型: "推荐", 原文入库: "已入库", 订阅状态: "低频",
      解读状态: ["未解读"],
    }),
    base("f5", "F-FUNCTIONAL-OVERSEAS-EMPTY", {
      地区: "美国", 生命周期阶段: "报批稿", 业务分类: ["功能安全"], 车型分类: "商用车",
      法规认证类型: "强制", 原文入库: "未入库", 订阅状态: "常规",
      解读状态: null,
    }),
    base("f6", "F-ADAS-ONLY", {
      地区: "中国", 生命周期阶段: "正式发布", 业务分类: ["ADAS"], 车型分类: "乘用车",
      法规认证类型: "强制", 原文入库: "已入库", 订阅状态: "高频监控",
      解读状态: ["人工审核-法规", "人工解读-业务"],
    }),
  ];
}

test("分组、地区、车型与解读状态筛选按 AND 组合，原有筛选与 facets 仍兼容", async () => {
  await importSnapshot(filterFixture());
  const codes = (result: Awaited<ReturnType<typeof listRows>>) => result.items.map((item) => item.code ?? "").sort();

  assert.deepEqual(codes(await listRows({ group: "incabin" })), ["F-INCABIN-CN-AI", "F-INCABIN-OVERSEAS-REVIEWED"]);
  assert.deepEqual(codes(await listRows({ group: "exterior" })), ["F-EXTERIOR-CN-HUMAN"]);
  assert.deepEqual(codes(await listRows({ group: "infosec" })), ["F-INFOSEC-UN-NONE"]);
  assert.deepEqual(codes(await listRows({ group: "functional" })), ["F-FUNCTIONAL-OVERSEAS-EMPTY"]);
  assert.equal((await listRows({ group: "all" })).total, 6);
  assert.equal((await listRows({})).total, 6);

  assert.equal((await listRows({ market: ["cn"] })).total, 3);
  assert.deepEqual(codes(await listRows({ market: ["overseas"] })), ["F-FUNCTIONAL-OVERSEAS-EMPTY", "F-INCABIN-OVERSEAS-REVIEWED", "F-INFOSEC-UN-NONE"]);
  assert.equal((await listRows({ market: ["cn", "overseas"] })).total, 6);
  assert.equal((await listRows({ market: [] })).total, 6);
  assert.equal((await listRows({ region: ["中国"] })).total, 3);
  assert.equal((await listRows({ vehicleClass: ["乘用车"] })).total, 3);
  assert.equal((await listRows({ vehicleClass: ["商用车"] })).total, 3);
  assert.equal((await listRows({ businessCategory: ["DMS"] })).total, 2);
  assert.equal((await listRows({ businessCategory: ["DMS", "AVM"] })).total, 3);
  assert.equal((await listRows({ lifecycle: ["正式发布"] })).total, 4);
  assert.equal((await listRows({ certType: ["强制"] })).total, 4);
  assert.equal((await listRows({ archived: ["已入库"] })).total, 4);
  assert.equal((await listRows({ subscription: ["高频监控"] })).total, 3);

  assert.deepEqual(codes(await listRows({ interpretation: "none" })), ["F-FUNCTIONAL-OVERSEAS-EMPTY", "F-INFOSEC-UN-NONE"]);
  assert.deepEqual(codes(await listRows({ interpretation: "ai" })), ["F-ADAS-ONLY", "F-INCABIN-CN-AI", "F-INCABIN-OVERSEAS-REVIEWED"]);
  assert.deepEqual(codes(await listRows({ interpretation: "human" })), ["F-ADAS-ONLY", "F-EXTERIOR-CN-HUMAN"]);

  const combined = await listRows({ group: "incabin", market: ["cn"], vehicleClass: ["乘用车"], interpretation: "ai" });
  assert.deepEqual(codes(combined), ["F-INCABIN-CN-AI"]);
  assert.equal(combined.total, 1);
  assert.equal(combined.updatedOn, "2025-11-18");

  const all = await listRows({ group: "all" });
  assert.deepEqual(Object.keys(all.facets).sort(), ["archived", "businessCategory", "certType", "lifecycle", "region", "subscription", "vehicleClass"]);

  // 无效的枚举值按不过滤处理，不让接口报错。
  assert.equal((await listRows({ group: "bogus", market: ["bogus"], interpretation: "bogus" })).total, 6);
});

test("详情带出四个解读字段，元数据不再出现解读状态与认领人", async () => {
  await importSnapshot(filterFixture());
  const detail = await loadRow("f-incabin-cn-ai");
  assert.ok(detail);
  assert.equal(detail.regulationInterpretationState, "AI解读");
  assert.equal(detail.businessInterpretationState, null);
  assert.equal((await loadRow("f-adas-only"))!.regulationInterpretationState, "人工审核");
  assert.equal((await loadRow("f-adas-only"))!.businessInterpretationState, "人工解读");
  assert.deepEqual(detail.owners, ["张三"]);
  assert.equal(detail.regulationInterpretationUrl, "https://example.test/f1-reg");
  assert.equal(detail.businessInterpretationUrl, null);
  const group = detail.fields.filter((field) => field.group === "解读");
  assert.deepEqual(group.map((field) => field.label), ["法规解读状态", "业务解读状态", "负责人", "法规解读", "业务解读"]);
  assert.equal(detail.fields.some((field) => field.meta && (field.label === "解读状态" || field.label === "认领人")), false);
  assert.equal(detail.extra.some((field) => ["认领人", "负责人", "法规解读链接", "业务解读链接"].includes(field.label)), false);
  assert.equal(detail.interpretations.regulation.state, "unavailable");
  assert.equal(detail.interpretations.business.state, "empty");

  const noLink = await loadRow("f-functional-overseas-empty");
  assert.ok(noLink);
  assert.equal(noLink.interpretations.regulation.state, "empty");
  assert.equal(noLink.interpretations.business.state, "empty");
});

test("解读正文读取只读快照：ready / stale / unavailable / empty，刷新失败保留旧正文", async () => {
  await importSnapshot(filterFixture());
  const url = "https://example.test/f1-reg";
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES (${url}, 'DMS 法规解读文档', '1', '<p>解读正文</p>', now(), now(), NULL)`;
  const ready = await loadRow("f-incabin-cn-ai");
  assert.equal(ready!.interpretations.regulation.state, "ready");
  assert.equal(ready!.interpretations.regulation.stale, false);
  assert.ok(ready!.interpretations.regulation.syncedAt);
  assert.equal(ready!.interpretations.regulation.sourceUrl, url);
  assert.equal(ready!.interpretations.regulation.title, "DMS 法规解读文档");
  assert.equal(ready!.regulationInterpretationTitle, "DMS 法规解读文档");
  assert.equal(ready!.businessInterpretationTitle, null);
  assert.equal(ready!.interpretations.business.title, null);

  const listed = await listRows({ group: "incabin" });
  const listedItem = listed.items.find((item) => item.slug === "f-incabin-cn-ai")!;
  assert.equal(listedItem.regulationInterpretationTitle, "DMS 法规解读文档");
  assert.equal(listedItem.businessInterpretationTitle, null);

  const content = await loadInterpretation("f-incabin-cn-ai", "regulation");
  assert.equal(content!.kind, "regulation");
  assert.equal(content!.state, "ready");
  assert.equal(content!.title, "DMS 法规解读文档");
  assert.equal(content!.html, "<p>解读正文</p>");
  assert.equal(content!.stale, false);

  await sql`UPDATE source_table_docs SET error = 'timeout' WHERE url = ${url}`;
  const stale = await loadInterpretation("f-incabin-cn-ai", "regulation");
  assert.equal(stale!.state, "ready");
  assert.equal(stale!.stale, true);
  assert.equal(stale!.html, "<p>解读正文</p>");

  const business = await loadInterpretation("f-incabin-cn-ai", "business");
  assert.equal(business!.state, "empty");
  assert.equal(business!.html, null);
  assert.equal(business!.sourceUrl, null);

  const unavailable = await loadInterpretation("f-incabin-overseas-reviewed", "business");
  assert.equal(unavailable!.state, "unavailable");
  assert.equal(unavailable!.sourceUrl, "https://example.test/f2-biz");
  assert.equal(unavailable!.html, null);
});

test("旧 slug 跳新 slug，连续改名不产生跳转链，旧地址被复用或记录被删时按当前行处理", async () => {
  const snapshot = (items: Array<[string, string, string]>) =>
    items.map(([id, code, title]) => record(id, { 法规编号: code, 法规全称: richText(title) }));
  await importSnapshot(snapshot([[`${T}-alias1`, "OLD-2020", "原记录"]]));
  assert.equal((await loadRow("old-2020"))!.slug, "old-2020");

  await importSnapshot(snapshot([[`${T}-alias1`, "NEW-2021", "原记录"]]));
  assert.equal((await loadRow("old-2020"))!.slug, "new-2021");

  await importSnapshot(snapshot([[`${T}-alias1`, "NEW-2022", "原记录"]]));
  assert.equal((await loadRow("old-2020"))!.slug, "new-2022");
  assert.equal((await loadRow("new-2021"))!.slug, "new-2022");

  await importSnapshot(snapshot([[`${T}-alias1`, "NEW-2022", "原记录"], [`${T}-alias2`, "OLD-2020", "新记录"]]));
  const reused = await loadRow("old-2020");
  assert.equal(reused!.slug, "old-2020");
  assert.equal(reused!.title, "新记录");

  await importSnapshot(snapshot([[`${T}-alias2`, "OLD-2020", "新记录"]]));
  assert.equal(await loadRow("new-2022"), null);
  assert.equal(await loadRow("new-2021"), null);
  assert.equal((await loadRow("old-2020"))!.title, "新记录");
});

test("媒体只读取白名单缓存图片", async () => {
  const body = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const token = "a".repeat(64);
  await sql`
    INSERT INTO source_table_doc_assets (token, content_type, body, fetched_at)
    VALUES (${token}, 'image/png', ${body}, now())
    ON CONFLICT (token) DO UPDATE SET body = EXCLUDED.body`;
  const asset = await loadMedia(token);
  assert.ok(asset);
  assert.equal(asset!.contentType, "image/png");
  assert.deepEqual(Buffer.from(asset!.body), body);
  assert.equal(await loadMedia("b".repeat(64)), null);
  assert.equal(await loadMedia("not-a-token"), null);
  const svgToken = "c".repeat(64);
  await sql`
    INSERT INTO source_table_doc_assets (token, content_type, body, fetched_at)
    VALUES (${svgToken}, 'image/svg+xml', ${Buffer.from("<svg/>")}, now())
    ON CONFLICT (token) DO UPDATE SET content_type = EXCLUDED.content_type`;
  assert.equal(await loadMedia(svgToken), null);
});

test("writeRows 按差异写入：未变行不更新 synced_at；subset 只增删改选中的记录", async () => {
  const base = (id: string, code: string, title: string) => record(id, { 法规编号: code, 法规全称: richText(title), 地区: "中国" });
  const id1 = `${T}-diff-1`;
  const id2 = `${T}-diff-2`;
  const id3 = `${T}-diff-3`;
  await importSnapshot([base(id1, "DIFF-1", "原始一"), base(id2, "DIFF-2", "原始二")]);
  await sql`UPDATE source_table_rows SET synced_at = '2020-01-01T00:00:00Z' WHERE record_id IN (${id1}, ${id2})`;

  const changed = await writeRows(mapRecords([base(id1, "DIFF-1", "原始一"), base(id2, "DIFF-2", "改后的二")]), { mode: "snapshot" });
  assert.deepEqual(changed, { created: 0, updated: 1, removed: 0 });
  const timestamps = async () =>
    new Map(
      (await sql<{ record_id: string; synced_at: Date | string; title: string }[]>`
        SELECT record_id, synced_at, title FROM source_table_rows WHERE record_id IN (${id1}, ${id2})`).map((row) => [
        row.record_id,
        { at: new Date(row.synced_at).toISOString(), title: row.title },
      ]),
    );
  const afterChange = await timestamps();
  assert.equal(afterChange.get(id1)!.at, "2020-01-01T00:00:00.000Z", "未变化行的 synced_at 不动");
  assert.equal(afterChange.get(id2)!.title, "改后的二");
  assert.notEqual(afterChange.get(id2)!.at, "2020-01-01T00:00:00.000Z");

  const unchanged = await writeRows(mapRecords([base(id1, "DIFF-1", "原始一"), base(id2, "DIFF-2", "改后的二")]), { mode: "snapshot" });
  assert.deepEqual(unchanged, { created: 0, updated: 0, removed: 0 });
  assert.deepEqual(await timestamps(), afterChange, "内容未变时一行也不写");

  const removed = await writeRows(mapRecords([base(id1, "DIFF-1", "原始一")]), { mode: "snapshot" });
  assert.deepEqual(removed, { created: 0, updated: 0, removed: 1 });
  assert.equal((await sql`SELECT 1 FROM source_table_rows WHERE record_id = ${id2}`).length, 0);

  await importSnapshot([base(id1, "DIFF-1", "原始一"), base(id2, "DIFF-2", "原始二")]);
  const subsetUpdate = await writeRows(mapRecords([base(id1, "DIFF-1", "只改一行")]), { mode: "subset", requestedIds: [id1] });
  assert.deepEqual(subsetUpdate, { created: 0, updated: 1, removed: 0 });
  const [kept] = await sql<{ title: string }[]>`SELECT title FROM source_table_rows WHERE record_id = ${id2}`;
  assert.equal(kept!.title, "原始二", "subset 不动未选中的行");

  const subsetSame = await writeRows(mapRecords([base(id2, "DIFF-2", "原始二")]), { mode: "subset", requestedIds: [id2] });
  assert.deepEqual(subsetSame, { created: 0, updated: 0, removed: 0 });

  const subsetRemoved = await writeRows([], { mode: "subset", requestedIds: [id1] });
  assert.deepEqual(subsetRemoved, { created: 0, updated: 0, removed: 1 });
  assert.equal((await sql`SELECT 1 FROM source_table_rows WHERE record_id = ${id1}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM source_table_rows WHERE record_id = ${id2}`).length, 1);

  const subsetInsert = await writeRows(mapRecords([base(id3, "DIFF-3", "新增三")]), { mode: "subset", requestedIds: [id3] });
  assert.deepEqual(subsetInsert, { created: 1, updated: 0, removed: 0 });

  // 两条记录互换 slug：两阶段占位更新不应撞 UNIQUE(slug)。
  const swapped = await writeRows(mapRecords([base(id2, "DIFF-3", "二改"), base(id3, "DIFF-2", "三改")]), { mode: "snapshot" });
  assert.deepEqual(swapped, { created: 0, updated: 2, removed: 0 });
  assert.equal((await loadRow("diff-2"))!.title, "三改");
  assert.equal((await loadRow("diff-3"))!.title, "二改");
});

test("fetchRecordsByIds 分批 100 条并返回缺失 ID", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; recordIds: string[] }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as { record_ids: string[] };
    calls.push({ url, recordIds: body.record_ids });
    const records = body.record_ids.filter((id) => id !== "missing-1").map((id) => ({ record_id: id, fields: {} }));
    return new Response(JSON.stringify({ code: 0, data: { records } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const ids = Array.from({ length: 105 }, (_, i) => `rec-${i}`);
    const result = await fetchRecordsByIds("tok", "app", "tbl", [...ids, "missing-1", "rec-0"]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.url.includes("/bitable/v1/apps/app/tables/tbl/records/batch_get"), true);
    assert.deepEqual(calls.map((call) => call.recordIds.length), [100, 6]);
    assert.equal(result.records.length, 105);
    assert.deepEqual(result.missingIds, ["missing-1"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
