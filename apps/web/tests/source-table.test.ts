// The regulation sources pages: the default filters the web loader sends, the five group tabs in
// order, the three radio groups rewriting the URL at once, the ALL empty-state path, the AI help
// popover that must not select its radio, the three detail tabs and the old-slug redirect.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import type {
  Facets, InterpretationContent, InterpretationKind, InterpretationSummary,
  ListResult, SourceTableDetail, SourceTableItem, SourceTableSync,
} from "../../../modules/source-table/read.ts";
import { nextCollapsedState } from "../../../modules/source-table/web/header-state.ts";
import {
  DEFAULT_SOURCE_LIST_STATE,
  SOURCE_LIST_PREFS_KEY,
  listStateToSearchParams,
  normalizeSourceListState,
  stateFromSearchParams,
} from "../../../modules/source-table/web/list-prefs.ts";
import { fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";

const SYNCED_AT = "2026-12-17T02:23:00.000Z";
const OLDER_AT = "2026-12-16T02:23:00.000Z";
const REG_DMS = "https://example.feishu.cn/docx/regDms";
const BIZ_OMS = "https://example.feishu.cn/docx/bizOms";
const REG_INFO = "https://example.feishu.cn/docx/regInfo";
const REG_STALE = "https://example.feishu.cn/docx/regStale";
const REG_EU = "https://example.feishu.cn/docx/regEu";
const BIZ_EU = "https://example.feishu.cn/docx/bizEu";
const REG_GSR = "https://example.feishu.cn/docx/regGsr";

const SYNC: SourceTableSync = {
  status: "ok", at: SYNCED_AT, lastOkAt: SYNCED_AT, rows: 145, error: null,
  runs: [{ at: SYNCED_AT, ok: true, rows: 145 }], every: "每 6 小时", webUrl: null, tableName: "信源表_v2.0",
};

const FACETS: Facets = {
  region: [{ value: "中国", count: 120 }, { value: "欧洲", count: 25 }],
  lifecycle: [{ value: "正式发布", count: 100 }, { value: "征求意见稿", count: 45 }],
  vehicleClass: [{ value: "乘用车", count: 110 }, { value: "商用车", count: 55 }],
  certType: [{ value: "强制", count: 90 }, { value: "推荐性", count: 55 }],
  businessCategory: [{ value: "DMS", count: 30 }, { value: "信息安全", count: 20 }],
  archived: [{ value: "已入库", count: 140 }],
  subscription: [{ value: "已订阅", count: 140 }],
};

const GROUP_CATEGORIES: Record<string, string[]> = {
  incabin: ["DMS", "OMS"],
  exterior: ["AVM", "哨兵"],
  infosec: ["信息安全", "脱敏"],
  functional: ["功能安全"],
};

interface Fixture {
  item: SourceTableItem;
  vehicle: string;
  originUrl: string;
  summary: string;
  impact: string;
}

const DMS: Fixture = {
  item: {
    slug: "gb-dms-001", code: "GB/T 12345-2025", title: "驾驶员监测系统技术要求", region: "中国",
    lifecycle: "正式发布", businessCategories: ["DMS"], productFunctions: ["DMS"], certType: "推荐性",
    publishOrg: "工信部", publishedOn: "2025-03-01", effectiveOn: "2026-01-01", updatedOn: "2026-12-16",
    regulationInterpretationState: "AI解读", businessInterpretationState: null, regulationInterpretationUrl: REG_DMS, businessInterpretationUrl: null,
    regulationInterpretationTitle: "驾驶员监测系统技术要求解读", businessInterpretationTitle: null, owners: ["张三"],
  },
  vehicle: "乘用车", originUrl: "https://example.org/gb-dms-001",
  summary: "规定驾驶员监测系统的技术要求与试验方法。", impact: "需要关注 DMS 摄像头的性能与安装要求。",
};
const OMS: Fixture = {
  item: {
    slug: "gd-oms-002", code: "GD-OMS-002", title: "乘员监测系统评价规程", region: "中国",
    lifecycle: "正式发布", businessCategories: ["OMS"], productFunctions: ["OMS"], certType: "强制",
    publishOrg: "中汽中心", publishedOn: "2025-04-01", effectiveOn: "2026-02-01", updatedOn: "2026-12-15",
    regulationInterpretationState: null, businessInterpretationState: "人工审核", regulationInterpretationUrl: null, businessInterpretationUrl: BIZ_OMS,
    regulationInterpretationTitle: null, businessInterpretationTitle: "乘员监测系统评价规程业务解读", owners: [],
  },
  vehicle: "乘用车", originUrl: "https://example.org/gd-oms-002",
  summary: "规定乘员监测系统的评价项目。", impact: "OMS 功能需要纳入整车评价。",
};
const NONE_LINK: Fixture = {
  item: {
    slug: "gb-none-003", code: "GB/T 99999-2024", title: "驾驶员监测系统术语", region: "中国",
    lifecycle: "征求意见稿", businessCategories: ["DMS"], productFunctions: [], certType: "推荐性",
    publishOrg: "工信部", publishedOn: "2024-12-01", effectiveOn: null, updatedOn: "2026-12-14",
    regulationInterpretationState: null, businessInterpretationState: null, regulationInterpretationUrl: null, businessInterpretationUrl: null,
    regulationInterpretationTitle: null, businessInterpretationTitle: null, owners: [],
  },
  vehicle: "乘用车", originUrl: "https://example.org/gb-none-003",
  summary: "统一驾驶员监测系统相关术语。", impact: "暂无影响评估。",
};
const EMPTY_ALL: Fixture = {
  item: {
    slug: "gb-empty-004", code: "GB/T 00004-2025", title: "暂无解读的法规", region: "中国",
    lifecycle: "正式发布", businessCategories: ["DMS"], productFunctions: [], certType: "推荐性",
    publishOrg: "工信部", publishedOn: "2025-01-01", effectiveOn: "2026-03-01", updatedOn: "2026-12-13",
    regulationInterpretationState: null, businessInterpretationState: null, regulationInterpretationUrl: null, businessInterpretationUrl: null,
    regulationInterpretationTitle: null, businessInterpretationTitle: null, owners: [],
  },
  vehicle: "乘用车", originUrl: "https://example.org/gb-empty-004",
  summary: "一条既无解读链接也未填写状态的法规。", impact: "暂无影响评估。",
};
const EU: Fixture = {
  item: {
    slug: "eu-2021-1341", code: "(EU) 2021/1341", title: "欧盟乘用车驾驶员监测法规", region: "欧洲",
    lifecycle: "正式发布", businessCategories: ["OMS"], productFunctions: [], certType: "强制",
    publishOrg: "欧盟委员会", publishedOn: "2021-08-01", effectiveOn: "2024-07-01", updatedOn: "2026-12-12",
    regulationInterpretationState: "人工解读", businessInterpretationState: "AI解读", regulationInterpretationUrl: REG_EU, businessInterpretationUrl: BIZ_EU,
    regulationInterpretationTitle: "欧盟乘用车驾驶员监测法规解读", businessInterpretationTitle: "欧盟乘用车驾驶员监测法规业务解读", owners: ["王五"],
  },
  vehicle: "乘用车", originUrl: "https://example.org/eu-2021-1341",
  summary: "欧盟对驾驶员监测系统的型式认证要求。", impact: "出口欧盟车型需要满足 DMS 要求。",
};
const INFO: Fixture = {
  item: {
    slug: "gb-44495-2024", code: "GB 44495-2024", title: "汽车整车信息安全技术要求", region: "中国",
    lifecycle: "正式发布", businessCategories: ["信息安全"], productFunctions: [], certType: "强制",
    publishOrg: "工信部", publishedOn: "2024-08-01", effectiveOn: "2026-01-01", updatedOn: "2026-12-11",
    regulationInterpretationState: null, businessInterpretationState: null, regulationInterpretationUrl: REG_INFO, businessInterpretationUrl: null,
    regulationInterpretationTitle: null, businessInterpretationTitle: null, owners: ["赵六"],
  },
  vehicle: "乘用车", originUrl: "https://example.org/gb-44495-2024",
  summary: "规定整车信息安全的一般要求。", impact: "信息安全相关功能需完成合规评估。",
};
const GSR: Fixture = {
  item: {
    slug: "eu-gsr", code: "EU GSR-001", title: "欧盟通用安全法规", region: "欧洲",
    lifecycle: "正式发布", businessCategories: ["ADAS"], productFunctions: [], certType: "强制",
    publishOrg: "欧盟委员会", publishedOn: "2019-12-01", effectiveOn: "2022-07-06", updatedOn: "2026-12-10",
    regulationInterpretationState: "AI解读", businessInterpretationState: null, regulationInterpretationUrl: REG_GSR, businessInterpretationUrl: null,
    regulationInterpretationTitle: "欧盟通用安全法规解读——面向乘用车与商用车的合规实施要点与测试评价建议汇编", businessInterpretationTitle: null, owners: ["王五"],
  },
  vehicle: "乘用车", originUrl: "https://example.org/eu-gsr",
  summary: "欧盟通用安全法规汇总。", impact: "涉及多项 ADAS 要求。",
};
const STALE: Fixture = {
  item: {
    slug: "stale-001", code: "FS-001", title: "功能安全测试规程", region: "中国",
    lifecycle: "正式发布", businessCategories: ["功能安全"], productFunctions: [], certType: "强制",
    publishOrg: "工信部", publishedOn: "2024-01-01", effectiveOn: "2025-06-01", updatedOn: "2026-12-09",
    regulationInterpretationState: "AI解读", businessInterpretationState: null, regulationInterpretationUrl: REG_STALE, businessInterpretationUrl: null,
    regulationInterpretationTitle: "功能安全测试规程解读", businessInterpretationTitle: null, owners: ["张三"],
  },
  vehicle: "乘用车", originUrl: "https://example.org/stale-001",
  summary: "功能安全测试的统一规程。", impact: "测试流程需要对齐。",
};

const FIXTURES: Fixture[] = [DMS, OMS, NONE_LINK, EMPTY_ALL, EU, INFO, GSR, STALE];
let tableRows = 145;

function summaryOf(url: string | null, fixture: Fixture, kind: InterpretationKind): InterpretationSummary {
  const title = kind === "regulation" ? fixture.item.regulationInterpretationTitle : fixture.item.businessInterpretationTitle;
  if (!url) return { state: "empty", sourceUrl: null, title: null, syncedAt: null, stale: false };
  if (fixture === INFO && url === REG_INFO) return { state: "unavailable", sourceUrl: url, title, syncedAt: null, stale: false };
  if (fixture === STALE && url === REG_STALE) return { state: "ready", sourceUrl: url, title, syncedAt: OLDER_AT, stale: true };
  return { state: "ready", sourceUrl: url, title, syncedAt: SYNCED_AT, stale: false };
}

function detailOf(fixture: Fixture, patch: Partial<SourceTableDetail> = {}): SourceTableDetail {
  return {
    ...fixture.item,
    fields: [
      { key: "summary", label: "核心摘要", group: "内容", value: fixture.summary },
      { key: "impact", label: "影响评估", group: "内容", value: fixture.impact },
      { key: "lifecycle", label: "生命周期阶段", group: "日期", value: fixture.item.lifecycle },
      { key: "effectiveOn", label: "实施日期", group: "日期", value: fixture.item.effectiveOn },
      { key: "publishedOn", label: "发布日期", group: "日期", value: fixture.item.publishedOn },
      { key: "region", label: "地区", group: "范围", value: fixture.item.region },
      { key: "vehicleTypes", label: "适用车型", group: "范围", value: "M1 类" },
      { key: "certType", label: "法规认证类型", group: "范围", value: fixture.item.certType },
      { key: "publishOrg", label: "发布机构", group: "范围", value: fixture.item.publishOrg },
      { key: "businessCategories", label: "业务分类", group: "分类", value: fixture.item.businessCategories },
      { key: "originUrl", label: "原文链接", group: "原文", value: fixture.originUrl },
      { key: "sourceT1", label: "信源 T1（官方）", group: "信源", value: "https://example.org/source", meta: true, metaGroup: "信源与印证" },
      { key: "subscriptionState", label: "订阅状态", group: "维护", value: "已订阅", meta: true, metaGroup: "维护记录" },
      { key: "checkedOn", label: "上次检查", group: "维护", value: "2026-12-16", meta: true, metaGroup: "维护记录" },
    ],
    extra: [{ label: "自定义字段", value: "扩展值" }],
    sync: { ...SYNC, rows: tableRows },
    interpretations: {
      regulation: summaryOf(fixture.item.regulationInterpretationUrl, fixture, "regulation"),
      business: summaryOf(fixture.item.businessInterpretationUrl, fixture, "business"),
    },
    ...patch,
  };
}

function detailForSlug(slug: string): SourceTableDetail | null {
  if (slug === "e-ncap-2023" || slug === "e-ncap-2023-new") {
    return detailOf(DMS, { slug: "e-ncap-2023-new", code: "E-NCAP-2023", title: "E-NCAP 2023 规程" });
  }
  const fixture = FIXTURES.find((f) => f.item.slug === slug);
  return fixture ? detailOf(fixture) : null;
}

function interpretationFor(slug: string, kind: InterpretationKind): InterpretationContent {
  const fixture = FIXTURES.find((f) => f.item.slug === slug);
  if (!fixture) return { kind, state: "empty", sourceUrl: null, title: null, syncedAt: null, stale: false, html: null, comments: [] };
  const url = kind === "regulation" ? fixture.item.regulationInterpretationUrl : fixture.item.businessInterpretationUrl;
  const title = kind === "regulation" ? fixture.item.regulationInterpretationTitle : fixture.item.businessInterpretationTitle;
  if (!url) return { kind, state: "empty", sourceUrl: null, title: null, syncedAt: null, stale: false, html: null, comments: [] };
  if (fixture === INFO && kind === "regulation") {
    return { kind, state: "unavailable", sourceUrl: url, title, syncedAt: null, stale: false, html: null, comments: [] };
  }
  if (fixture === STALE && kind === "regulation") {
    return { kind, state: "ready", sourceUrl: url, title, syncedAt: OLDER_AT, stale: true, html: "<p>旧快照正文：仍需遵守原要求。</p>", comments: [] };
  }
  if (fixture === DMS && kind === "regulation") {
    return {
      kind, state: "ready", sourceUrl: url, title, syncedAt: SYNCED_AT, stale: false,
      html: "<h2>要点</h2><p>法规解读正文：DMS 摄像头需满足性能要求。</p><table><tbody><tr><td>监测项目</td><td>要求</td></tr></tbody></table>" + "<p>补充说明：用于验证长文阅读时滚动收缩头部与目录高亮。</p>".repeat(24),
      comments: [{ id: "c-1", quote: "引用片段", content: "这里的表述需要再确认。", solved: false, createdAt: SYNCED_AT }],
    };
  }
  if (fixture === OMS && kind === "business") {
    return { kind, state: "ready", sourceUrl: url, title, syncedAt: SYNCED_AT, stale: false, html: "<p>业务解读正文：OMS 评价要点。</p>" + "<p>补充说明：用于验证长文阅读时滚动收缩头部。</p>".repeat(24), comments: [] };
  }
  return { kind, state: "ready", sourceUrl: url, title, syncedAt: SYNCED_AT, stale: false, html: "<p>解读正文快照。</p>", comments: [] };
}

function listFor(url: URL): ListResult {
  const p = url.searchParams;
  const q = (p.get("q") ?? "").trim().toLowerCase();
  const group = p.get("group") ?? "all";
  const rawVehicles = p.getAll("vehicle").filter(Boolean);
  const rawMarkets = p.getAll("market").filter(Boolean);
  const vehicles = rawVehicles.length === 0 || rawVehicles.includes("all") ? [] : rawVehicles;
  const markets = rawMarkets.length === 0 || rawMarkets.includes("all") ? [] : rawMarkets;
  const interpretation = p.get("interpretation");
  const lifecycle = p.getAll("lifecycle");
  const businesses = p.getAll("business");
  const certs = p.getAll("cert");
  const rows = tableRows === 0 ? [] : FIXTURES.filter((f) => {
    if (q && !`${f.item.code ?? ""} ${f.item.title} ${f.summary}`.toLowerCase().includes(q)) return false;
    if (group !== "all" && !f.item.businessCategories.some((c) => (GROUP_CATEGORIES[group] ?? []).includes(c))) return false;
    if (vehicles.length && !vehicles.some((vehicle) => f.vehicle === vehicle || f.vehicle === "两者兼有")) return false;
    if (markets.length === 1) {
      if (markets[0] === "cn" && f.item.region !== "中国") return false;
      if (markets[0] === "overseas" && (!f.item.region || f.item.region === "中国")) return false;
    }
    const states = [f.item.regulationInterpretationState, f.item.businessInterpretationState];
    const blank = (state: string | null) => state === null || state === "" || state === "未解读";
    if (interpretation === "none" && !states.every(blank)) return false;
    if (interpretation === "ai" && !states.some((state) => state === "AI解读" || state === "人工审核")) return false;
    if (interpretation === "human" && !states.some((state) => state === "人工解读")) return false;
    if (lifecycle.length && !lifecycle.includes(f.item.lifecycle ?? "")) return false;
    if (businesses.length && !businesses.some((business) => f.item.businessCategories.includes(business))) return false;
    if (certs.length && !certs.includes(f.item.certType ?? "")) return false;
    return true;
  });
  const sizeValue = Number(p.get("size"));
  const pageSize = ([15, 30, 50] as number[]).includes(sizeValue) ? sizeValue : 30;
  const page = Math.max(1, Math.floor(Number(p.get("page") ?? 1)) || 1);
  const total = rows.length;
  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize).map((f) => f.item),
    total,
    page,
    pageSize: pageSize as ListResult["pageSize"],
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    facets: FACETS,
    sync: { ...SYNC, rows: tableRows },
    updatedOn: "2026-12-16",
  };
}

interface ListCall { params: Record<string, string>; raw: URLSearchParams; }
const listCalls: ListCall[] = [];
const detailCalls: string[] = [];
const interpCalls: string[] = [];

const api = fakeApi((url, res) => {
  const p = url.pathname;
  if (p === "/api/site/source-table") {
    listCalls.push({ params: Object.fromEntries(url.searchParams), raw: new URLSearchParams(url.searchParams) });
    return listFor(url);
  }
  if (p.startsWith("/api/site/source-table/")) {
    const rest = p.slice("/api/site/source-table/".length);
    const [rawSlug, second, third] = rest.split("/");
    const slug = decodeURIComponent(rawSlug ?? "");
    if (second === "interpretation" && (third === "regulation" || third === "business")) {
      interpCalls.push(`${slug}/${third}`);
      if (!detailForSlug(slug)) { res.statusCode = 404; return { code: "not_found" }; }
      return interpretationFor(slug, third);
    }
    if (second === undefined) {
      detailCalls.push(slug);
      const detail = detailForSlug(slug);
      if (!detail) { res.statusCode = 404; return { code: "not_found" }; }
      return detail;
    }
  }
  return undefined;
});

let web: WebServer;
let origin: string;
let chrome: Browser;

before(async () => {
  const started = await Promise.allSettled([
    startWebServer(api).then((w) => { web = w; origin = w.origin; }),
    chromium.launch({ channel: "chromium" }).then((b) => { chrome = b; }),
  ]);
  for (const result of started) if (result.status === "rejected") throw result.reason;
});

after(async () => {
  await chrome?.close();
  await web?.stop();
});

function linkHrefs($: cheerio.CheerioAPI, text: string): string[] {
  return $("a").filter((_, el) => $(el).text().trim() === text).map((_, el) => $(el).attr("href") ?? "").get();
}

function paramsOf(href: string): URLSearchParams {
  return new URL(href, "http://fixture.invalid").searchParams;
}

function radioChecked($: cheerio.CheerioAPI, name: string, value: string): boolean {
  return $(`input[type="radio"][name="${name}"][value="${value}"]`).attr("checked") !== undefined;
}

function checkboxChecked($: cheerio.CheerioAPI, name: string, value: string): boolean {
  return $(`input[type="checkbox"][name="${name}"][value="${value}"]`).attr("checked") !== undefined;
}

async function withPage(run: (page: Page) => Promise<void>) {
  const context = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    await run(page);
  } finally {
    await context.close();
  }
}

test("the list page sends the defaults to the API and renders the five groups, three radio groups and interpretation columns", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before];
  assert.ok(call, "the list loader called the API");
  assert.deepEqual(call.params, { group: "incabin", vehicle: "乘用车", market: "cn" });

  const $ = cheerio.load(await res.text());
  assert.match($("body").text(), /符合\s*4\s*条\s*\/\s*全表 145 条/);
  assert.ok($("h1").text().includes("法规信源"));

  const tabs = $('nav[aria-label="业务分组"] a');
  assert.deepEqual(tabs.map((_, el) => $(el).text().trim()).get(), ["InCabin", "舱外影像", "信息安全", "功能安全", "ALL"]);
  assert.equal(tabs.filter((_, el) => $(el).text().trim() === "InCabin").attr("aria-current"), "page");

  for (const group of ["车型分类", "地区", "解读状态"]) {
    assert.equal($(`[role="radiogroup"][aria-label="${group}"]`).length, 1, `one radiogroup for ${group}`);
  }
  assert.deepEqual(
    $('input[type="radio"][name="vehicle"]').map((_, el) => $(el).attr("value")).get(),
    ["乘用车", "商用车", "all"],
    "全部 sits last in the vehicle group",
  );
  assert.deepEqual(
    $('input[type="radio"][name="market"]').map((_, el) => $(el).attr("value")).get(),
    ["cn", "overseas", "all"],
    "全部 sits last in the market group",
  );
  assert.equal($('input[name="vehicle"][value="all"]').closest("label").text().trim(), "全部");
  assert.equal($('input[name="market"][value="all"]').closest("label").text().trim(), "全部");
  assert.ok(radioChecked($, "vehicle", "乘用车"));
  assert.equal($('input[type="radio"][name="vehicle"]:checked').length, 1);
  assert.ok(radioChecked($, "market", "cn"));
  assert.equal($('input[type="radio"][name="market"]:checked').length, 1);
  assert.ok(radioChecked($, "interpretation", ""));
  assert.deepEqual(
    $('input[type="radio"][name="interpretation"]').map((_, el) => $(el).attr("value")).get(),
    ["", "ai", "human"],
    "the removed 暂未解读 option is not rendered",
  );
  assert.equal($('[role="radiogroup"][aria-label="解读状态"] button').length, 0, "the AI help button sits after the group");

  const headers = $("table thead th").map((_, el) => $(el).text().trim()).get();
  assert.deepEqual(headers, ["法规", "法规解读", "业务解读", "地区", "生命周期", "业务分类"]);
  const colStyles = $("table colgroup col").map((_, el) => $(el).attr("style") ?? $(el).attr("class") ?? "").get();
  assert.equal(colStyles.length, 6);
  assert.match(colStyles[0] ?? "", /28\.7%/, "wide-screen width is shared with the interpretation columns instead of all going to the regulation column");
  assert.match(colStyles[1] ?? "", /25\.5%/);
  assert.match(colStyles[2] ?? "", /25\.5%/);
  assert.equal($("table tbody tr").filter((_, el) => $(el).text().includes("GB/T 12345-2025")).find("td").length, 6);
  const firstCard = $("ul li.card").first();
  assert.ok(firstCard.text().includes("驾驶员监测系统技术要求"));
  assert.ok(firstCard.text().includes("中国"));
  assert.ok(firstCard.find('a[href="/sources/gb-dms-001"]').length === 1);
  assert.ok(!firstCard.text().includes("2026-01-01"), "dates are no longer shown on cards");
  assert.ok(!firstCard.text().includes("工信部"), "the publishing org is no longer shown on cards");

  const body = $("body").text();
  assert.equal(linkHrefs($, "查看 →").length, 0, "the old link text is gone");
  const dmsRow = $("table tbody tr").filter((_, el) => $(el).text().includes("GB/T 12345-2025"));
  assert.equal(dmsRow.length, 1);
  assert.ok(dmsRow.text().includes("驾驶员监测系统技术要求"));
  const dmsReg = dmsRow.find(`a[href="${REG_DMS}"]`);
  assert.equal(dmsReg.length, 1);
  assert.equal(dmsReg.attr("target"), "_blank");
  assert.match(dmsReg.attr("rel") ?? "", /noopener/);
  assert.equal(dmsReg.text().trim(), "驾驶员监测系统技术要求解读");
  assert.equal(dmsReg.attr("aria-label"), "法规解读：驾驶员监测系统技术要求解读（打开飞书原文）");
  assert.equal(dmsReg.find("svg").length, 0, "no icon sits inside the document link");
  assert.equal(dmsRow.find('a[href^="/sources/gb-dms-001?tab="]').length, 0, "the list links straight to the Feishu document");
  const dmsIcon = dmsRow.find('button[aria-label="AI解读，暂未人工审核"]');
  assert.equal(dmsIcon.length, 1);
  assert.equal(dmsIcon.find("svg").length, 1);
  assert.equal(dmsReg.parent().find('button[aria-label="AI解读，暂未人工审核"]').length, 1, "the status icon shares the document name's row");
  const omsRow = $("table tbody tr").filter((_, el) => $(el).text().includes("GD-OMS-002"));
  const omsBiz = omsRow.find(`a[href="${BIZ_OMS}"]`);
  assert.equal(omsBiz.length, 1);
  assert.equal(omsBiz.attr("target"), "_blank");
  assert.equal(omsBiz.text().trim(), "乘员监测系统评价规程业务解读");
  assert.equal(omsBiz.attr("aria-label"), "业务解读：乘员监测系统评价规程业务解读（打开飞书原文）");
  assert.equal(omsRow.find('button[aria-label="AI解读，人工审核通过"]').length, 1);
  assert.ok(omsRow.text().includes("—"));

  const noneRow = $("table tbody tr").filter((_, el) => $(el).text().includes("GB/T 99999-2024"));
  assert.equal(noneRow.length, 1);
  assert.ok(noneRow.text().includes("—"));
  assert.ok(!noneRow.text().includes("未解读"), "no badge is shown for an unread record");
  assert.equal($('nav[aria-label="业务分组"] a').filter((_, el) => $(el).text().trim() === "InCabin").attr("aria-current"), "page");
  assert.ok(body.includes("信源同步于"));
  assert.ok(body.includes("法规信息更新于 2026-12-16"));
});

test("the list page passes search and advanced filters through and shows removable chips", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources?q=${encodeURIComponent("监测")}&lifecycle=${encodeURIComponent("正式发布")}&sort=published`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before]!;
  assert.equal(call.params.q, "监测");
  assert.equal(call.params.lifecycle, "正式发布");
  assert.equal(call.params.group, "incabin");
  assert.equal(call.params.sort, "published");

  const $ = cheerio.load(await res.text());
  const searchChip = $("a").filter((_, el) => $(el).text().trim().startsWith("搜索：监测"));
  assert.equal(searchChip.length, 1);
  assert.equal(paramsOf(searchChip.attr("href") ?? "").get("q"), null);
  assert.equal(paramsOf(searchChip.attr("href") ?? "").get("lifecycle"), "正式发布");

  const lifecycleChip = $("a").filter((_, el) => $(el).text().trim().startsWith("正式发布"));
  assert.equal(lifecycleChip.length, 1);
  assert.equal(paramsOf(lifecycleChip.attr("href") ?? "").get("lifecycle"), null);
  assert.equal(paramsOf(lifecycleChip.attr("href") ?? "").get("q"), "监测");

  const reset = linkHrefs($, "重置筛选");
  assert.deepEqual(reset, ["/sources?sort=published"]);
});

test("the list page normalises invalid filter values to the defaults before calling the API", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources?group=bogus&market=mars&interpretation=weird&vehicle=boat`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before]!;
  assert.equal(call.params.group, "incabin");
  assert.equal(call.params.vehicle, "乘用车");
  assert.equal(call.params.market, "cn");
  assert.equal(call.params.interpretation, undefined);
  const $ = cheerio.load(await res.text());
  assert.ok(radioChecked($, "vehicle", "乘用车"));
  assert.ok(radioChecked($, "market", "cn"));
  assert.ok(radioChecked($, "interpretation", ""));
});

test("selecting 全部 for vehicle and market omits the filter from the API", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources?vehicle=all&market=all`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before]!;
  assert.equal(call.raw.has("vehicle"), false, "全部 omits the vehicle filter from the API");
  assert.equal(call.raw.has("market"), false, "全部 omits the market filter from the API");
  assert.equal(call.params.group, "incabin");
  const $ = cheerio.load(await res.text());
  assert.ok(radioChecked($, "vehicle", "all"));
  assert.ok(radioChecked($, "market", "all"));
  assert.equal($('input[type="radio"][name="vehicle"]:checked').length, 1);
  assert.equal($('input[type="radio"][name="market"]:checked').length, 1);
  assert.ok($("body").text().includes("欧盟乘用车驾驶员监测法规"), "全部 market includes overseas rows");

  const singleBefore = listCalls.length;
  const singleRes = await fetch(`${origin}/sources?vehicle=${encodeURIComponent("商用车")}&market=overseas`);
  assert.equal(singleRes.status, 200, web.logs());
  const singleCall = listCalls[singleBefore]!;
  assert.equal(singleCall.raw.get("vehicle"), "商用车");
  assert.equal(singleCall.raw.get("market"), "overseas");
  const $single = cheerio.load(await singleRes.text());
  assert.ok(radioChecked($single, "vehicle", "商用车"));
  assert.ok(radioChecked($single, "market", "overseas"));
});

test("the advanced panel lists business category before archived and drops subscription", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources?group=all&business=${encodeURIComponent("DMS")}&business=${encodeURIComponent("信息安全")}&subscription=${encodeURIComponent("已订阅")}`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before]!;
  assert.deepEqual(call.raw.getAll("business"), ["DMS", "信息安全"]);
  assert.equal(call.raw.has("subscription"), false, "subscription is no longer forwarded");
  const $ = cheerio.load(await res.text());
  const legends = $("details fieldset legend").map((_, el) => $(el).text().trim()).get();
  assert.deepEqual(legends, ["生命周期", "认证类型", "业务分类", "原文入库"]);
  assert.equal($("details fieldset legend").filter((_, el) => $(el).text().includes("订阅状态")).length, 0);
  assert.ok(checkboxChecked($, "business", "DMS"));
  assert.ok(checkboxChecked($, "business", "信息安全"));
  const removable = $("a").filter((_, el) => {
    const params = paramsOf($(el).attr("href") ?? "");
    return $(el).text().trim().startsWith("DMS") && params.getAll("business").join(",") === "信息安全";
  });
  assert.equal(removable.length, 1, "the DMS active chip removes only itself");
});

test("the removed 暂未解读 value falls back to 全部, and a linked unread row shows a neutral 未解读 link and a dash", async () => {
  const before = listCalls.length;
  const res = await fetch(`${origin}/sources?group=infosec&interpretation=none`);
  assert.equal(res.status, 200, web.logs());
  const call = listCalls[before]!;
  assert.equal(call.params.group, "infosec");
  assert.equal(call.params.vehicle, "乘用车");
  assert.equal(call.params.market, "cn");
  assert.equal(call.params.interpretation, undefined, "the removed option is not sent to the API");
  const $ = cheerio.load(await res.text());
  assert.equal($('nav[aria-label="业务分组"] a').filter((_, el) => $(el).text().trim() === "信息安全").attr("aria-current"), "page");
  assert.ok(radioChecked($, "interpretation", ""));
  const row = $("table tbody tr").filter((_, el) => $(el).text().includes("GB 44495-2024"));
  assert.equal(row.length, 1);
  const link = row.find(`a[href="${REG_INFO}"]`);
  assert.equal(link.length, 1);
  assert.equal(link.attr("target"), "_blank");
  assert.equal(link.text().trim(), "打开飞书文档", "a link without a synced title falls back to a readable label");
  assert.equal(link.attr("aria-label"), "法规解读：打开飞书文档（打开飞书原文）");
  assert.equal(row.find("button").length, 0, "an unread or unknown state shows no status icon");
  assert.ok(!row.text().includes("未解读"));
  assert.ok(!row.text().includes("AI 解读"));
  assert.ok(row.text().includes("—"));
  assert.match($("body").text(), /符合\s*1\s*条/);
});

test("the empty state offers ALL with the other conditions and one reset that keeps sort and size", async () => {
  const res = await fetch(`${origin}/sources?q=GSR&market=overseas&sort=published&size=15`);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const text = $("body").text();
  assert.ok(text.includes("当前条件下没有符合条件的法规"));
  assert.ok(text.includes("当前范围：InCabin · 乘用车 · 海外 · 搜索「GSR」。"));
  assert.match(text, /符合\s*0\s*条\s*\/\s*全表 145 条/);

  const allLinks = linkHrefs($, "在 ALL 中查看");
  assert.equal(allLinks.length, 1);
  const allParams = paramsOf(allLinks[0]!);
  assert.equal(allParams.get("group"), "all");
  assert.equal(allParams.get("q"), "GSR");
  assert.equal(allParams.get("market"), "overseas");
  assert.equal(allParams.get("sort"), "published");
  assert.equal(allParams.get("size"), "15");

  const resetLinks = linkHrefs($, "重置筛选");
  assert.equal(resetLinks.length, 1);
  const resetParams = paramsOf(resetLinks[0]!);
  assert.equal(resetParams.get("sort"), "published");
  assert.equal(resetParams.get("size"), "15");
  assert.equal(resetParams.get("q"), null);
  assert.equal(resetParams.get("market"), null);
  assert.equal(resetParams.get("group"), null);
});

test("a whole table with no synced rows shows the sync empty state and no filters action", async () => {
  tableRows = 0;
  try {
    const res = await fetch(`${origin}/sources`);
    assert.equal(res.status, 200, web.logs());
    const $ = cheerio.load(await res.text());
    const text = $("body").text();
    assert.ok(text.includes("还没有同步到法规"));
    assert.equal(linkHrefs($, "在 ALL 中查看").length, 0);
    assert.equal(linkHrefs($, "重置筛选").length, 0);
  } finally {
    tableRows = 145;
  }
});

test("the basic detail tab shows identity, the interpretation block and folded metadata without the retired field", async () => {
  const beforeInterp = interpCalls.length;
  const res = await fetch(`${origin}/sources/gb-dms-001`);
  assert.equal(res.status, 200, web.logs());
  assert.equal(interpCalls.length, beforeInterp, "the basic tab does not fetch interpretation bodies");

  const $ = cheerio.load(await res.text());
  const text = $("body").text();
  assert.ok($("h1").text().includes("驾驶员监测系统技术要求"));
  assert.equal($("header").attr("data-collapsed"), "false", "the basic tab shares the collapsible header component");
  assert.ok(text.includes("GB/T 12345-2025"));

  const tabs = $('nav[aria-label="法规详情"] a');
  assert.deepEqual(tabs.map((_, el) => $(el).text().trim()).get(), ["基本信息", "法规解读", "业务解读"]);
  assert.deepEqual(tabs.map((_, el) => $(el).attr("href")).get(), [
    "/sources/gb-dms-001", "/sources/gb-dms-001?tab=regulation", "/sources/gb-dms-001?tab=business",
  ]);
  assert.equal(tabs.filter((_, el) => $(el).text().trim() === "基本信息").attr("aria-current"), "page");

  const originLink = $('header a[href="https://example.org/gb-dms-001"]');
  assert.equal(originLink.length, 1);
  assert.equal(originLink.text().trim(), "打开原文", "the origin link replaces the text arrow with the external-link icon");
  assert.equal(originLink.find("svg").length, 1);
  assert.match(originLink.attr("class") ?? "", /h-\[22px\]/, "the origin link matches the enlarged badges' height");
  assert.match(originLink.attr("class") ?? "", /text-ui-label/, "the header row stays below the body text size");
  const badgeRow = originLink.parent();
  assert.ok(badgeRow.text().includes("正式发布") && badgeRow.text().includes("推荐性") && badgeRow.text().includes("中国"), "the origin link sits in the badges row");
  assert.ok(!text.includes("打开原文 ↗"), "no text arrow remains for the origin link");
  assert.ok(text.includes("核心摘要"));
  assert.ok(text.includes("规定驾驶员监测系统的技术要求与试验方法。"));
  assert.ok(text.includes("影响评估"));
  assert.ok(text.includes("需要关注 DMS 摄像头的性能与安装要求。"));

  const sectionTitles = $("h2").map((_, el) => $(el).text().trim()).get();
  assert.ok(sectionTitles.includes("法规解读"));
  assert.ok(text.includes("法规解读状态") && text.includes("业务解读状态"), "the single state is split into regulation and business rows");
  assert.ok(text.includes("AI 解读 · 待审核"));
  assert.ok(text.includes("张三"));
  assert.equal(linkHrefs($, "站内阅读 →").length, 0, "the basic tab no longer links to the in-site reading tab");
  assert.equal(linkHrefs($, "飞书原文 ↗").length, 0);
  const regDoc = $(`a[href="${REG_DMS}"]`);
  assert.equal(regDoc.length, 1);
  assert.equal(regDoc.attr("target"), "_blank");
  assert.match(regDoc.attr("rel") ?? "", /noopener/);
  assert.match(regDoc.text(), /驾驶员监测系统技术要求解读/);

  const details = $("details").text();
  assert.ok(details.includes("订阅状态"));
  assert.ok(details.includes("信源 T1（官方）"));
  assert.ok(details.includes("自定义字段"));
  assert.ok(!details.includes("认领人"));
  assert.ok(!details.includes("解读状态"));
  assert.ok(!text.includes("认领人"));
  assert.ok(!text.includes("打开飞书原文"));
});

test("the regulation reading tab shows one info bar, the snapshot body and the other interpretation link", async () => {
  const before = interpCalls.length;
  const res = await fetch(`${origin}/sources/gb-dms-001?tab=regulation`);
  assert.equal(res.status, 200, web.logs());
  assert.deepEqual(interpCalls.slice(before), ["gb-dms-001/regulation"]);
  const $ = cheerio.load(await res.text());
  const text = $("body").text();

  const tab = $('nav[aria-label="法规详情"] a').filter((_, el) => $(el).text().trim() === "法规解读");
  assert.equal(tab.attr("aria-current"), "page");
  assert.ok(text.includes("法规解读正文：DMS 摄像头需满足性能要求。"));
  const prose = $(".prose");
  assert.equal(prose.length, 1);
  assert.equal($(".card").filter((_, el) => $(el).find(".prose").length > 0).length, 0, "the article body sits on the page background, without an extra card");
  assert.match(prose.parent().attr("class") ?? "", /mx-auto.*max-w-\[760px\]|max-w-\[760px\].*mx-auto/, "the prose keeps the 760px reading measure centred in the middle column");
  assert.ok($('aside[aria-label="文档目录"]').text().includes("要点"), "the reading tab renders the outline from the document headings");
  const headingId = prose.find("h2").attr("id");
  assert.ok(headingId && $( `#${headingId}` ).length === 1, "headings carry anchor ids for the outline");
  assert.ok(text.includes("文档评论"));
  assert.ok(text.includes("引用片段"));
  assert.ok(text.includes("这里的表述需要再确认。"));
  assert.ok(text.includes("要点"));
  assert.ok(text.includes("监测项目"));
  assert.ok(text.includes("要求"));

  assert.equal((text.match(/负责人/g) ?? []).length, 1, "the owner is shown only in the info bar");
  assert.equal((text.match(/AI 解读 · 待审核/g) ?? []).length, 1, "the state badge is shown only in the info bar");
  assert.ok(text.includes("负责人：张三"));
  assert.match(text, /内容同步于 12-17 \d{2}:\d{2}/);
  assert.equal(linkHrefs($, "打开飞书原文 ↗").length, 1);
  assert.ok(linkHrefs($, "打开飞书原文 ↗").includes(REG_DMS));
  assert.ok(!text.includes("站内阅读 →"));
  assert.ok(!$("h2").map((_, el) => $(el).text().trim()).get().includes("摘要与影响"));
  assert.ok(!text.includes("最新修订暂未同步"));

  assert.ok(text.includes("当前法规"));
  assert.ok(text.includes("另一份解读"));
  assert.ok(linkHrefs($, "查看业务解读 →").includes("/sources/gb-dms-001?tab=business"));
});

test("the business tab without a link shows its natural empty state and keeps the info bar", async () => {
  const res = await fetch(`${origin}/sources/gb-dms-001?tab=business`);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const text = $("body").text();
  assert.ok(text.includes("暂无业务解读"));
  assert.ok(text.includes("这条法规还没有提供业务解读链接。"));
  const emptyPanel = $(".card").filter((_, el) => $(el).text().includes("暂无业务解读"));
  assert.equal(emptyPanel.length, 1);
  assert.match(emptyPanel.attr("class") ?? "", /flex-1/, "the natural empty state fills the main column too");
  assert.ok(text.includes("负责人：张三"));
  assert.ok(text.includes("未解读"), "the business tab reads the business status, not the regulation one");
  assert.ok(!text.includes("AI 解读 · 待审核"));
  assert.equal(linkHrefs($, "打开飞书原文 ↗").length, 0);
  assert.ok(linkHrefs($, "查看法规解读 →").includes("/sources/gb-dms-001?tab=regulation"));
});

test("a linked document without a snapshot falls back to the Feishu link without exposing errors", async () => {
  const res = await fetch(`${origin}/sources/gb-44495-2024?tab=regulation`);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const text = $("body").text();
  assert.ok(text.includes("暂时无法在站内打开这份文档"));
  assert.ok(text.includes("这份文档暂时没有可用的站内快照，可以前往飞书查看原文。"));
  assert.equal(linkHrefs($, "打开飞书原文 ↗").length, 1, "the info bar keeps its external link");
  assert.ok(linkHrefs($, "打开飞书原文 ↗").includes(REG_INFO));
  assert.deepEqual(linkHrefs($, "打开飞书原文"), [REG_INFO], "the empty state panel offers its own external action");
  const fallbackPanel = $(".card").filter((_, el) => $(el).text().includes("暂时无法在站内打开这份文档"));
  assert.equal(fallbackPanel.length, 1);
  assert.match(fallbackPanel.attr("class") ?? "", /flex-1/, "the fallback panel fills the main column instead of stopping at 760px");
  assert.ok((fallbackPanel.find("svg").length ?? 0) > 0, "the fallback panel carries a document icon");
  assert.ok(text.includes("未解读"));
});

test("a stale snapshot keeps the old body and shows the stale notice and external link", async () => {
  const res = await fetch(`${origin}/sources/stale-001?tab=regulation`);
  assert.equal(res.status, 200, web.logs());
  const $ = cheerio.load(await res.text());
  const text = $("body").text();
  assert.ok(text.includes("旧快照正文：仍需遵守原要求。"));
  assert.match(text, /当前为 12-16 \d{2}:\d{2} 同步的版本，最新修订暂未同步/);
  assert.ok(linkHrefs($, "打开飞书原文 ↗").includes(REG_STALE));
});

test("an unread record without links shows 未解读, 暂无 and the natural empty state", async () => {
  const basic = await fetch(`${origin}/sources/gb-empty-004`);
  assert.equal(basic.status, 200, web.logs());
  const $basic = cheerio.load(await basic.text());
  assert.ok($basic("body").text().includes("未解读"));
  assert.ok($basic("body").text().includes("暂无"));
  assert.equal(linkHrefs($basic, "站内阅读 →").length, 0);
  assert.equal(linkHrefs($basic, "飞书原文 ↗").length, 0);

  const reading = await fetch(`${origin}/sources/gb-empty-004?tab=regulation`);
  assert.equal(reading.status, 200, web.logs());
  const $reading = cheerio.load(await reading.text());
  const text = $reading("body").text();
  assert.ok(text.includes("暂无法规解读"));
  assert.ok(text.includes("这条法规还没有提供法规解读链接。"));
  assert.ok(text.includes("负责人：暂无"));
  assert.ok(text.includes("未解读"));
  assert.equal(linkHrefs($reading, "打开飞书原文 ↗").length, 0);
});

test("an old slug redirects to the canonical slug and keeps the query", async () => {
  const res = await fetch(`${origin}/sources/e-ncap-2023?tab=business`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/sources/e-ncap-2023-new?tab=business");
});

test("a slug without a current row returns 404", async () => {
  const res = await fetch(`${origin}/sources/deleted-001`);
  assert.equal(res.status, 404);
});

test("single-select market and vehicle filters update the URL at once, with 全部 last, and history restores them", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?q=${encodeURIComponent("系统")}&size=15&page=2`);
    const market = page.getByRole("radiogroup", { name: "地区" });
    const china = market.getByRole("radio", { name: "中国" });
    const overseas = market.getByRole("radio", { name: "海外" });
    const allMarket = market.getByRole("radio", { name: "全部" });
    await expect(china).toBeChecked();
    await expect(overseas).not.toBeChecked();
    await expect(allMarket).not.toBeChecked();

    await market.getByText("海外", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("market") === "overseas");
    const changed = new URL(page.url()).searchParams;
    assert.equal(changed.get("q"), "系统");
    assert.equal(changed.get("size"), "15");
    assert.equal(changed.get("page"), null);
    await expect(overseas).toBeChecked();
    await expect(china).not.toBeChecked();

    await market.getByText("全部", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("market") === "all");
    await expect(allMarket).toBeChecked();
    await expect(china).not.toBeChecked();
    await expect(overseas).not.toBeChecked();

    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("market")).toBe("overseas");
    await expect(overseas).toBeChecked();
    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("market")).toBe(null);
    await expect(china).toBeChecked();
    assert.equal(new URL(page.url()).searchParams.get("q"), "系统");

    const vehicle = page.getByRole("radiogroup", { name: "车型分类" });
    const passenger = vehicle.getByRole("radio", { name: "乘用车" });
    const commercial = vehicle.getByRole("radio", { name: "商用车" });
    const allVehicle = vehicle.getByRole("radio", { name: "全部" });
    await expect(passenger).toBeChecked();
    await expect(commercial).not.toBeChecked();
    await expect(allVehicle).not.toBeChecked();

    await vehicle.getByText("商用车", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("vehicle") === "商用车");
    await expect(commercial).toBeChecked();
    await expect(passenger).not.toBeChecked();

    await vehicle.getByText("全部", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("vehicle") === "all");
    await expect(allVehicle).toBeChecked();
    await expect(passenger).not.toBeChecked();
    await expect(commercial).not.toBeChecked();

    await vehicle.getByText("乘用车", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("vehicle") === null);
    await expect(passenger).toBeChecked();
  });
});

test("the search form keeps single-select filters including 全部", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all&market=all&vehicle=${encodeURIComponent("商用车")}`);
    const search = page.getByPlaceholder("搜索法规编号、名称、发布机构…");
    await search.fill("DMS");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("q") === "DMS");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("market"), "all");
    assert.equal(params.get("vehicle"), "商用车");
    assert.equal(params.get("group"), "all");
  });
});

test("the empty state moves to ALL while keeping search, market, sort and size", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?q=GSR&market=overseas&sort=published&size=15`);
    await expect(page.getByText("当前条件下没有符合条件的法规")).toBeVisible();
    await page.getByRole("link", { name: "在 ALL 中查看" }).click();
    await page.waitForURL((url) => url.searchParams.get("group") === "all");
    const changed = new URL(page.url()).searchParams;
    assert.equal(changed.get("q"), "GSR");
    assert.equal(changed.get("market"), "overseas");
    assert.equal(changed.get("sort"), "published");
    assert.equal(changed.get("size"), "15");
    await expect(page.getByRole("link", { name: "欧盟通用安全法规" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "AI解读，暂未人工审核" }).first()).toBeVisible();
  });
});

test("the AI help popover opens without selecting the radio and closes on Escape and outside click", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources`);
    const interpretation = page.getByRole("radiogroup", { name: "解读状态" });
    const help = page.getByRole("button", { name: "AI解读说明" });
    const tooltip = help.locator("..").getByRole("tooltip");

    await expect(help).toHaveAttribute("aria-expanded", "false");
    await expect(tooltip).toBeHidden();

    await help.click();
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("包含 AI 解读 · 待审核 与 AI 解读 · 已审核 两类记录");
    await expect(interpretation.getByRole("radio", { name: "全部" })).toBeChecked();
    assert.equal(new URL(page.url()).searchParams.get("interpretation"), null);

    await page.keyboard.press("Escape");
    await expect(help).toHaveAttribute("aria-expanded", "false");
    await expect(tooltip).toBeHidden();
    await expect(help).toBeFocused();

    await help.click();
    await expect(tooltip).toBeVisible();
    await page.getByRole("heading", { name: "法规信源" }).click();
    await expect(tooltip).toBeHidden();
    await expect(interpretation.getByRole("radio", { name: "全部" })).toBeChecked();

    await interpretation.getByText("AI解读", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("interpretation") === "ai");
    await expect(interpretation.getByRole("radio", { name: "AI解读" })).toBeChecked();
    await expect(tooltip).toBeHidden();
    await expect(page.getByRole("button", { name: "AI解读，暂未人工审核" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "AI解读，人工审核通过" }).first()).toBeVisible();
  });
});

test("a touch tap opens the AI help popover without selecting the radio", async () => {
  const context = await chrome.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/sources`);
    const filterToggle = page.locator('button[aria-controls="source-filters"]');
    await expect(filterToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("radiogroup", { name: "解读状态" })).toBeHidden();
    await filterToggle.tap();
    await expect(filterToggle).toHaveAttribute("aria-expanded", "true");
    const interpretation = page.getByRole("radiogroup", { name: "解读状态" });
    const help = page.getByRole("button", { name: "AI解读说明" });
    const tooltip = help.locator("..").getByRole("tooltip");
    await expect(interpretation.getByRole("radio", { name: "全部" })).toBeChecked();
    await help.tap();
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await expect(tooltip).toBeVisible();
    await expect(interpretation.getByRole("radio", { name: "全部" })).toBeChecked();
    assert.equal(new URL(page.url()).searchParams.get("interpretation"), null);
    await page.getByRole("heading", { name: "法规信源" }).tap();
    await expect(tooltip).toBeHidden();
  } finally {
    await context.close();
  }
});

test("the search form submits together with a non-default group", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all`);
    const search = page.getByPlaceholder("搜索法规编号、名称、发布机构…");
    await search.fill("44495");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("q") === "44495");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("group"), "all");
    assert.equal(params.get("q"), "44495");
    await expect(page.getByRole("link", { name: "GB 44495-2024" }).first()).toBeVisible();
  });
});

test("narrow screens fold the three filter groups behind 筛选 and expand them on demand", async () => {
  const context = await chrome.newContext({ viewport: { width: 768, height: 900 } });
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/sources?group=all&market=overseas`);
    await expect(page.locator("table")).toBeHidden();
    await expect(page.getByRole("link", { name: "欧盟通用安全法规", exact: true })).toBeVisible();
    const toggle = page.locator('button[aria-controls="source-filters"]');
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("筛选 · 1");
    await expect(page.getByRole("radiogroup", { name: "地区" })).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("radiogroup", { name: "地区" })).toBeVisible();
    await expect(page.getByRole("radio", { name: "海外" })).toBeChecked();
    await expect(page.getByRole("radiogroup", { name: "解读状态" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("the sort select and the advanced filter chips rebuild the URL and keep the current conditions", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all&market=overseas`);
    await page.getByRole("combobox", { name: "排序" }).selectOption("published");
    await page.waitForURL((url) => url.searchParams.get("sort") === "published");
    assert.equal(new URL(page.url()).searchParams.get("group"), "all");
    assert.equal(new URL(page.url()).searchParams.get("market"), "overseas");

    await page.locator("summary").filter({ hasText: "高级筛选" }).click();
    const panel = page.locator("details").filter({ hasText: "认证类型" });
    await panel.getByText("正式发布", { exact: true }).click();
    await panel.getByRole("button", { name: "查看结果" }).click();
    await page.waitForURL((url) => url.searchParams.get("lifecycle") === "正式发布");
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("sort"), "published");
    assert.equal(params.get("group"), "all");
    await expect(page.getByRole("link", { name: "正式发布", exact: true })).toBeVisible();
  });
});

test("advanced filters add business category before archived and its removable chips work", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all`);
    await page.locator("summary").filter({ hasText: "高级筛选" }).click();
    const panel = page.locator("details").filter({ hasText: "业务分类" });
    const legends = (await panel.locator("fieldset legend").allTextContents()).map((text) => text.trim());
    assert.deepEqual(legends, ["生命周期", "认证类型", "业务分类", "原文入库"]);
    await expect(panel.getByText("订阅状态", { exact: true })).toHaveCount(0);

    await panel.getByText("DMS", { exact: true }).click();
    await panel.getByText("信息安全", { exact: true }).click();
    await panel.getByRole("button", { name: "查看结果" }).click();
    await page.waitForURL((url) => url.searchParams.getAll("business").length === 2);
    assert.deepEqual(new URL(page.url()).searchParams.getAll("business"), ["DMS", "信息安全"]);

    const chip = page.getByRole("link", { name: /^DMS/ });
    await expect(chip).toBeVisible();
    await chip.click();
    await page.waitForURL((url) => url.searchParams.getAll("business").join(",") === "信息安全");
  });
});

test("interpretation status icons sit inline beside the document name and tooltips explain each state", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources`);
    const omsRow = page.locator("table tbody tr").filter({ hasText: "GD-OMS-002" });
    const reviewed = omsRow.getByRole("button", { name: "AI解读，人工审核通过" });
    await expect(reviewed).toBeVisible();
    const reviewedTip = reviewed.locator("..").getByRole("tooltip");
    await reviewed.hover();
    await expect(reviewedTip).toBeVisible();
    await expect(reviewedTip).toHaveText("AI解读，人工审核通过");
    await page.mouse.move(10, 10);
    await expect(reviewedTip).toBeHidden();

    await visit(page, `${origin}/sources?group=all&market=overseas`);
    const euRow = page.locator("table tbody tr").filter({ hasText: "欧盟乘用车驾驶员监测法规" });
    const humanIcon = euRow.getByRole("button", { name: "人工解读" }).first();
    const humanTip = humanIcon.locator("..").getByRole("tooltip");
    await expect(humanIcon).toBeVisible();
    await humanIcon.hover();
    await expect(humanTip).toBeVisible();
    await expect(humanTip).toHaveText("人工解读");
    await page.mouse.move(10, 10);
    await expect(humanTip).toBeHidden();

    await humanIcon.focus();
    await expect(humanTip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(humanTip).toBeHidden();

    const urlBefore = page.url();
    await humanIcon.click();
    await expect(humanTip).toBeVisible();
    assert.equal(page.url(), urlBefore, "opening the tooltip never navigates the document link");
    await page.getByRole("heading", { name: "法规信源" }).click();
    await expect(humanTip).toBeHidden();

    const gsrRow = page.locator("table tbody tr").filter({ hasText: "EU GSR-001" });
    const pending = gsrRow.getByRole("button", { name: "AI解读，暂未人工审核" });
    await expect(pending).toBeVisible();
    const longDoc = gsrRow.locator('a[target="_blank"]');
    await expect(longDoc).toHaveAttribute("title", /测试评价建议汇编/);
    await pending.hover();
    await expect(pending.locator("..").getByRole("tooltip")).toHaveText("AI解读，暂未人工审核");
  });
});

test("a touch tap on a status icon shows its tooltip without leaving the page", async () => {
  const context = await chrome.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/sources`);
    const card = page.locator("ul li.card").filter({ hasText: "驾驶员监测系统技术要求" }).first();
    const icon = card.getByRole("button", { name: "AI解读，暂未人工审核" });
    await expect(icon).toBeVisible();
    await icon.tap();
    const tip = icon.locator("..").getByRole("tooltip");
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText("AI解读，暂未人工审核");
    await page.getByRole("heading", { name: "法规信源" }).tap();
    await expect(tip).toBeHidden();
  } finally {
    await context.close();
  }
});

test("the detail tabs switch through the URL and the sidebar links to the other interpretation", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources/gb-dms-001`);
    const tabs = page.getByRole("navigation", { name: "法规详情" });
    await expect(page.getByText("摘要与影响")).toBeVisible();

    await tabs.getByRole("link", { name: "法规解读", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("tab") === "regulation");
    await expect(page.getByText("法规解读正文：DMS 摄像头需满足性能要求。")).toBeVisible();
    await expect(page.getByRole("link", { name: "打开飞书原文 ↗" })).toHaveCount(1);

    await tabs.getByRole("link", { name: "业务解读", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("tab") === "business");
    await expect(page.getByText("暂无业务解读")).toBeVisible();

    await page.getByRole("link", { name: "查看法规解读 →" }).click();
    await page.waitForURL((url) => url.searchParams.get("tab") === "regulation");
    await expect(page.getByText("法规解读正文：DMS 摄像头需满足性能要求。")).toBeVisible();

    await tabs.getByRole("link", { name: "基本信息", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe(null);
    await expect(page.getByText("摘要与影响")).toBeVisible();
  });
});

test("the shared scroll-collapsing header applies to all three detail tabs", async () => {
  const context = await chrome.newContext({ viewport: { width: 1280, height: 560 } });
  const page = await context.newPage();
  try {
    for (const path of ["/sources/gb-dms-001", "/sources/gb-dms-001?tab=regulation", "/sources/gd-oms-002?tab=business"]) {
      await visit(page, `${origin}${path}`);
      const header = page.locator("article header").first();
      await expect(header).toHaveAttribute("data-collapsed", "false");
      const scroller = page.locator("article div[class*='overflow-y-auto']").first();
      await scroller.evaluate((el) => { el.scrollTop = 160; });
      await expect(header).toHaveAttribute("data-collapsed", "true");
      await expect(header.locator("a", { hasText: "打开原文" }).last()).toBeVisible();
      await scroller.evaluate((el) => { el.scrollTop = 0; });
      await expect(header).toHaveAttribute("data-collapsed", "false");
    }
  } finally {
    await context.close();
  }
});

test("the header collapse state machine uses a dynamic threshold and hysteresis", () => {
  assert.equal(nextCollapsedState({ collapsed: false, top: 56, expandedHeight: 80 }), false);
  assert.equal(nextCollapsedState({ collapsed: false, top: 95, expandedHeight: 80 }), false, "below expandedHeight + buffer");
  assert.equal(nextCollapsedState({ collapsed: false, top: 97, expandedHeight: 80 }), true);
  assert.equal(nextCollapsedState({ collapsed: false, top: 70, expandedHeight: 80 }), false, "short content stays expanded");
  assert.equal(nextCollapsedState({ collapsed: true, top: 9, expandedHeight: 80 }), true, "a clamped scrollTop keeps it collapsed");
  assert.equal(nextCollapsedState({ collapsed: true, top: 8, expandedHeight: 80 }), false, "scrolling back to the top expands it");
});

test("a short page at a tall viewport does not flicker when scrolled to the bottom", async () => {
  const context = await chrome.newContext({ viewport: { width: 2560, height: 1440 } });
  const page = await context.newPage();
  const setMaxScroll = async (target: number) => {
    for (let i = 0; i < 18; i++) {
      const metrics = await page.evaluate(() => {
        const scroller = document.querySelector("article div[class*='overflow-y-auto']") as HTMLElement | null;
        if (!scroller) return null;
        return { max: scroller.scrollHeight - scroller.clientHeight, inner: window.innerHeight };
      });
      if (!metrics) throw new Error("detail scroller not found");
      if (Math.abs(metrics.max - target) <= 6) return metrics;
      // 阅读区网格带 min-h-full：未溢出时 scrollHeight 会随视口拉伸，先按固定步长缩小视口直到出现溢出。
      const next = metrics.max === 0
        ? metrics.inner - 80
        : Math.round(metrics.inner + metrics.max - target);
      await page.setViewportSize({ width: 2560, height: Math.max(240, next) });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    }
    return null;
  };
  const waitFrames = async (count: number) => {
    await page.evaluate((total) => {
      document.body.dataset.rafCount = "0";
      const tick = () => {
        const seen = Number(document.body.dataset.rafCount ?? "0") + 1;
        document.body.dataset.rafCount = String(seen);
        if (seen < total) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, count);
    await page.waitForFunction((total) => Number(document.body.dataset.rafCount ?? "0") >= total, count, { timeout: 10_000 });
  };
  const scrollToBottomAndWatch = async () => {
    await page.evaluate(() => {
      const header = document.querySelector("article header");
      const scroller = document.querySelector("article div[class*='overflow-y-auto']") as HTMLElement | null;
      if (!header || !scroller) throw new Error("detail layout missing");
      document.body.dataset.collapsedChanges = "0";
      const observer = new MutationObserver(() => {
        const count = Number(document.body.dataset.collapsedChanges ?? "0");
        document.body.dataset.collapsedChanges = String(count + 1);
      });
      observer.observe(header, { attributes: true, attributeFilter: ["data-collapsed"] });
      scroller.scrollTop = scroller.scrollHeight;
    });
  };
  const readState = () => page.evaluate(() => ({
    changes: Number(document.body.dataset.collapsedChanges ?? "0"),
    collapsed: document.querySelector("article header")?.getAttribute("data-collapsed") ?? null,
  }));
  try {
    // 2K 宽屏下的短内容页面：把视口高度调到展开态最大滚动距离落在旧阈值 56 与旧混合区间内，
    // 旧实现会收起 -> 被夹紧到阈值以下 -> 展开 -> 再收起，反复闪烁。
    await visit(page, `${origin}/sources/stale-001?tab=regulation`);
    const expandedHeight = await page.evaluate(() =>
      document.querySelector("article header > div[aria-hidden='false'] > div")?.getBoundingClientRect().height ?? 0);
    assert.ok(expandedHeight > 50, "measured the expanded header block");
    const small = await setMaxScroll(expandedHeight + 4);
    assert.ok(small, "fitted the small scroll range");
    await scrollToBottomAndWatch();
    await waitFrames(45);
    const smallResult = await readState();
    assert.equal(smallResult.collapsed, "false", "a short scroll range never collapses");
    assert.equal(smallResult.changes, 0, "no collapse toggle happens at the bottom");

    await page.setViewportSize({ width: 2560, height: 1440 });
    await visit(page, `${origin}/sources/stale-001?tab=regulation`);
    const big = await setMaxScroll(expandedHeight + 90);
    assert.ok(big, "fitted the larger scroll range");
    await scrollToBottomAndWatch();
    await expect(page.locator("article header").first()).toHaveAttribute("data-collapsed", "true");
    await waitFrames(45);
    const bigResult = await readState();
    assert.equal(bigResult.collapsed, "true", "once collapsed it stays collapsed after the bottom clamp");
    assert.ok(bigResult.changes <= 1, `no oscillation after collapsing (saw ${bigResult.changes} changes)`);
    await page.evaluate(() => {
      const scroller = document.querySelector("article div[class*='overflow-y-auto']") as HTMLElement | null;
      if (scroller) scroller.scrollTop = 0;
    });
    await expect(page.locator("article header").first()).toHaveAttribute("data-collapsed", "false");
  } finally {
    await context.close();
  }
});

test("source list preferences normalize invalid values and round-trip through the URL", () => {
  const parsed = stateFromSearchParams(new URLSearchParams(
    "group=all&vehicle=all&market=overseas&interpretation=ai&q=" + encodeURIComponent("安全") +
    "&lifecycle=" + encodeURIComponent("正式发布") + "&lifecycle=" + encodeURIComponent("正式发布") +
    "&business=DMS&sort=published&size=15&page=3",
  ));
  assert.deepEqual(parsed, {
    ...DEFAULT_SOURCE_LIST_STATE,
    group: "all",
    vehicle: "all",
    market: "overseas",
    interpretation: "ai",
    q: "安全",
    lifecycle: ["正式发布"],
    business: ["DMS"],
    sort: "published",
    size: 15,
  });
  const query = listStateToSearchParams(parsed);
  assert.equal(query.get("page"), null, "page numbers are not persisted");
  assert.deepEqual([...query.keys()], ["group", "vehicle", "market", "interpretation", "q", "lifecycle", "business", "sort", "size"]);
  const invalid = normalizeSourceListState({
    group: "bogus", vehicle: "boat", market: "mars", interpretation: "weird", q: 123,
    lifecycle: [1, " ", "x"], cert: "not-array", sort: "bogus", size: 999,
  });
  assert.deepEqual(invalid, { ...DEFAULT_SOURCE_LIST_STATE, lifecycle: ["x"] });
  assert.equal(listStateToSearchParams(DEFAULT_SOURCE_LIST_STATE).toString(), "");
});

test("the list view is remembered in localStorage and restored when returning to a bare /sources", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources`);
    await page.getByRole("link", { name: "ALL", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("group") === "all");
    await page.getByRole("radiogroup", { name: "地区" }).getByText("海外", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("market") === "overseas");
    await page.getByRole("radiogroup", { name: "车型分类" }).getByText("全部", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("vehicle") === "all");
    await page.getByRole("radiogroup", { name: "解读状态" }).getByText("AI解读", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("interpretation") === "ai");
    await page.getByRole("combobox", { name: "排序" }).selectOption("published");
    await page.waitForURL((url) => url.searchParams.get("sort") === "published");
    await page.locator("summary").filter({ hasText: "高级筛选" }).click();
    const panel = page.locator("details").filter({ hasText: "业务分类" });
    await panel.getByText("正式发布", { exact: true }).click();
    await panel.getByRole("button", { name: "查看结果" }).click();
    await page.waitForURL((url) => url.searchParams.get("lifecycle") === "正式发布");
    await page.getByRole("link", { name: "每页 15 条" }).click();
    await page.waitForURL((url) => url.searchParams.get("size") === "15");
    const search = page.getByPlaceholder("搜索法规编号、名称、发布机构…");
    await search.fill("安全");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("q") === "安全");
    await page.waitForFunction((key) => {
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? "null");
        return saved?.q === "安全" && saved?.size === 15 && saved?.lifecycle?.[0] === "正式发布";
      } catch {
        return false;
      }
    }, SOURCE_LIST_PREFS_KEY);
    const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), SOURCE_LIST_PREFS_KEY);
    assert.deepEqual(stored, {
      version: 1, group: "all", vehicle: "all", market: "overseas", interpretation: "ai", q: "安全",
      lifecycle: ["正式发布"], cert: [], business: [], archived: [], sort: "published", size: 15,
    });
    assert.equal("page" in stored, false, "page numbers are not persisted");

    await page.locator('table tbody a[href="/sources/eu-gsr"]').click();
    await page.waitForURL((url) => url.pathname === "/sources/eu-gsr");
    await page.getByRole("link", { name: /返回法规信源/ }).click();
    await page.waitForURL((url) =>
      url.pathname === "/sources" &&
      url.searchParams.get("group") === "all" &&
      url.searchParams.get("vehicle") === "all" &&
      url.searchParams.get("market") === "overseas" &&
      url.searchParams.get("interpretation") === "ai" &&
      url.searchParams.get("q") === "安全" &&
      url.searchParams.get("lifecycle") === "正式发布" &&
      url.searchParams.get("sort") === "published" &&
      url.searchParams.get("size") === "15",
    );
    await expect(page.getByRole("radiogroup", { name: "地区" }).getByRole("radio", { name: "海外" })).toBeChecked();
    await expect(page.getByRole("radiogroup", { name: "车型分类" }).getByRole("radio", { name: "全部" })).toBeChecked();
    await expect(page.getByRole("radiogroup", { name: "解读状态" }).getByRole("radio", { name: "AI解读" })).toBeChecked();
    await expect(page.getByRole("combobox", { name: "排序" })).toHaveValue("published");
    await expect(page.getByPlaceholder("搜索法规编号、名称、发布机构…")).toHaveValue("安全");
    await expect(page.getByRole("link", { name: "正式发布", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "每页 15 条" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator('nav[aria-label="业务分组"] a[aria-current="page"]')).toHaveText("ALL");
  });
});

test("resetting filters or clearing the last condition updates the remembered view", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all&market=overseas&interpretation=ai`);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.group, SOURCE_LIST_PREFS_KEY)).toBe("all");
    await page.getByRole("link", { name: "重置筛选" }).click();
    await page.waitForURL((url) => url.pathname === "/sources" && url.search === "");
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.group, SOURCE_LIST_PREFS_KEY)).toBe("incabin");
    await page.goto(`${origin}/sources/gb-dms-001`);
    await page.getByRole("link", { name: /返回法规信源/ }).click();
    await page.waitForURL((url) => url.pathname === "/sources" && url.search === "");
    await expect(page.getByRole("radiogroup", { name: "地区" }).getByRole("radio", { name: "中国" })).toBeChecked();
    await expect(page.locator('nav[aria-label="业务分组"] a[aria-current="page"]')).toHaveText("InCabin");

    await visit(page, `${origin}/sources?q=${encodeURIComponent("监测")}`);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.q, SOURCE_LIST_PREFS_KEY)).toBe("监测");
    await page.getByRole("link", { name: /搜索：监测/ }).click();
    await page.waitForURL((url) => url.pathname === "/sources" && url.search === "");
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.q, SOURCE_LIST_PREFS_KEY)).toBe("");
    await page.goto(`${origin}/sources/gb-dms-001`);
    await page.getByRole("link", { name: /返回法规信源/ }).click();
    await page.waitForURL((url) => url.pathname === "/sources" && url.search === "");
    await expect(page.getByPlaceholder("搜索法规编号、名称、发布机构…")).toHaveValue("");
  });
});

test("explicit URLs win over saved preferences and damaged storage falls back to defaults", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?group=all&market=overseas`);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.market, SOURCE_LIST_PREFS_KEY)).toBe("overseas");
    await visit(page, `${origin}/sources?group=infosec`);
    assert.equal(new URL(page.url()).searchParams.get("group"), "infosec");
    assert.equal(new URL(page.url()).searchParams.get("market"), null);
    await expect(page.getByRole("radiogroup", { name: "地区" }).getByRole("radio", { name: "中国" })).toBeChecked();
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.group, SOURCE_LIST_PREFS_KEY)).toBe("infosec");

    await page.evaluate((key) => localStorage.setItem(key, "{not-json"), SOURCE_LIST_PREFS_KEY);
    await visit(page, `${origin}/sources`);
    assert.equal(new URL(page.url()).search, "");
    await expect(page.getByRole("radiogroup", { name: "地区" }).getByRole("radio", { name: "中国" })).toBeChecked();
  });
});

test("switching back from another sidebar item restores the saved view without requesting defaults first", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources`);
    await page.getByRole("link", { name: "ALL", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("group") === "all");
    await page.getByRole("radiogroup", { name: "地区" }).getByText("海外", { exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("market") === "overseas");
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.market, SOURCE_LIST_PREFS_KEY)).toBe("overseas");

    const nav = page.locator('nav[aria-label="主导航"]:visible');
    await nav.locator('a[href="/"]').click();
    await page.waitForURL((url) => url.pathname === "/");
    await page.waitForLoadState("networkidle");
    // Drop the HTTP cache of the earlier view so the restored request has to reach the server.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.clearBrowserCache");
    await cdp.detach();
    const before = listCalls.length;
    await nav.locator('a[href="/sources"]').click();
    await page.waitForURL((url) =>
      url.pathname === "/sources" && url.searchParams.get("group") === "all" && url.searchParams.get("market") === "overseas",
    );
    await expect(page.getByRole("radiogroup", { name: "地区" }).getByRole("radio", { name: "海外" })).toBeChecked();
    await page.waitForLoadState("networkidle");
    const calls = listCalls.slice(before);
    assert.deepEqual(calls.map((call) => call.params), [
      { group: "all", market: "overseas", vehicle: "乘用车" },
    ], "returning to /sources asks only for the saved view, never the defaults");
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/");
    assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.market, SOURCE_LIST_PREFS_KEY), "overseas");
  });
});

test("submitting the search form with an empty query clears the remembered query", async () => {
  await withPage(async (page) => {
    await visit(page, `${origin}/sources?q=${encodeURIComponent("监测")}`);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.q, SOURCE_LIST_PREFS_KEY)).toBe("监测");
    const search = page.getByPlaceholder("搜索法规编号、名称、发布机构…");
    await search.fill("");
    await search.press("Enter");
    await page.waitForURL((url) => url.pathname === "/sources" && url.searchParams.get("q") === "");
    await page.waitForFunction(() => (globalThis as { __reactRouterDataRouter?: { state: { initialized: boolean } } }).__reactRouterDataRouter?.state.initialized);
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null")?.q, SOURCE_LIST_PREFS_KEY)).toBe("");
    await page.goto(`${origin}/sources/gb-dms-001`);
    await page.getByRole("link", { name: /返回法规信源/ }).click();
    await page.waitForURL((url) => url.pathname === "/sources" && url.search === "");
    await expect(page.getByPlaceholder("搜索法规编号、名称、发布机构…")).toHaveValue("");
  });
});
