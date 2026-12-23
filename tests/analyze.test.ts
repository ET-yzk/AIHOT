// The judging and writing steps (editorial/analyze.ts): the prefilter decides relevance, two scores
// against the source's threshold (its tier's, raised by its class) decide 精选, selected and near-selected items are written by the content
// understanding and the rest by the title/summary translation, a structure step gives the category,
// subjects and fact. Material with only a feed summary has its page fetched first.
import { pointModels, Reply, stub, tag } from "./setup.ts";
import { analysisStep, LAUNCH_ITEM_TYPE, type AnalysisStep } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { analyzeArticle, buildMaterial, loadAnalyzeInput, normalizeStructure, SCORE_CRITICAL_BAND, selectionThreshold, StructureSchema, UNDERSTAND_FLOOR } from "@aihot/backend/editorial/analyze";
import { overrideFields } from "@aihot/backend/admin/content";
import { createSource, updateSource } from "@aihot/backend/admin/sources";
import { collectFindings } from "@aihot/backend/operations/alerts";
import { processArticle, queueProcessing } from "@aihot/backend/jobs/content";
import { getBoss, QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { publishArticle } from "@aihot/backend/publication/publish";
import { compactAnswerFirstSummary, enforceIdentity, MAX_BODY_CHARS, parseTranslateOutput } from "@aihot/backend/editorial/writing";
import { READER_WORDING } from "@aihot/industry/wording";
import { SELECTION } from "@aihot/industry/selection";
import { ITEM_TYPES } from "@aihot/industry/taxonomy";

const T = tag();
const SOURCE = `test-analyze-${T}`;
const X_SOURCE = `test-analyze-x-${T}`;
const CLASSED_SOURCE = `test-analyze-classed-${T}`;

/** The tier the test's sources are filed under: the pack's first scored level. */
const TIER = Object.keys(SELECTION.thresholds)[0]!;

interface Req { step: AnalysisStep; marker: string; user: string }
const requests: Req[] = [];
const MARKERS = ["CLEAR", "RESCUE", "LOW", "OFFTOPIC", "BARE", "VAGUE", "THIN", "SENSITIVE", "推文", "WORDY", "REFUSAL", "RENUMBER", "UNMENDED", "SLIPPED", "UNFIXED", "DOUBLED", "ECOSYS", "UNCONFIRMED_EMPTY", "UNCONFIRMED_SUMMARY"];
// The scores sit a few points around the pack's T1 threshold and understand floor, so each case means
// the same after a site recalibrates them: selected when the two add up to 2 × T1, written like a
// selected item when they add up to more than 2 × FLOOR, translated otherwise.
const T1 = selectionThreshold({ tier: "T1" })!;
const T2 = selectionThreshold({ tier: "T2" })!;
const FLOOR = UNDERSTAND_FLOOR;
// A pack class whose floor lies between the official and the media threshold: it raises the first, not the second.
const [CLASS, CLASS_FLOOR] = Object.entries(SELECTION.classes).map(([key, c]) => [key, c.threshold] as const).find(([, t]) => t > T1 && t < T2) ?? [undefined, NaN];
const scoreAnswers: Record<string, number[]> = {
  CLEAR: [T1 + 3, T1 - 1], RESCUE: [FLOOR + 1, FLOOR], LOW: [FLOOR, FLOOR - 1], THIN: [T1, T1], SENSITIVE: [T1, T1], 推文: [FLOOR, FLOOR],
  BARE: [FLOOR - 2, FLOOR - 4], VAGUE: [T1, T1 + 2], WORDY: [T1, T1], REFUSAL: [T1, T1], RENUMBER: [T1, T1], UNMENDED: [T1, T1],
  SLIPPED: [T1, T1], UNFIXED: [T1, T1], DOUBLED: [Math.max(0, T1 - SCORE_CRITICAL_BAND - 5)],
  UNCONFIRMED_SUMMARY: [Math.max(0, T1 - SCORE_CRITICAL_BAND - 9)],
  ECOSYS: [CLASS_FLOOR, CLASS_FLOOR - 1],
};

const WORDY = ["WORDY", "REFUSAL", "RENUMBER", "UNMENDED"];

// One stub stands in for DashScope (prefilter, structure), Zhipu (score, understand) and DeepSeek (summarize).
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> };
  const last = body.messages[body.messages.length - 1]!.content;
  const user = typeof last === "string" ? last : JSON.stringify(last);
  const step = analysisStep(req.body);
  const marker = MARKERS.find((m) => user.includes(m)) ?? "";
  requests.push({ step, marker, user });
  const answer = (content: unknown) => ({ id: `stub-${requests.length}`, model: "stub", choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  if (step === "prefilter") return answer({ label: marker === "OFFTOPIC" || marker === "BARE" ? "BLOCK" : marker === "VAGUE" ? "UNKNOWN" : "PASS", reason: "测试" });
  if (step === "score") return answer({ attentionScore: scoreAnswers[marker]!.shift() });
  // Copy with a word a site keeps from readers (added to the pack's list below), and its mended form: whole (WORDY),
  // refused by the provider, with a number changed, or with as many such words as before.
  if (step === "understand" && WORDY.includes(marker)) return answer({ itemType: ITEM_TYPES[0], authorRole: "principal", tags: [], editorialJudgment: `理由里有禁用词 ${marker}`, titleZh: `标题里有禁用词 ${marker}`, summaryZh: `${marker} 的摘要。第二句补充 3 个数字。` });
  // An amount ten times the original's, and its mended form: right (SLIPPED), or right with another number changed (UNFIXED).
  if (step === "understand" && (marker === "SLIPPED" || marker === "UNFIXED")) return answer({ itemType: ITEM_TYPES[0], authorRole: "observer", tags: [], editorialJudgment: `理由 ${marker}`, titleZh: `2000 亿美元融资受阻 ${marker}`, summaryZh: `${marker} 的目标从 300 亿美元下调。第二句说有 3 家投资方。` });
  if (step === "figures" && marker === "DOUBLED") return answer({ titleZh: `速度快 17 倍 ${marker}`, summaryZh: `${marker} 快 17 倍。第二句补充影响。`, reasonZh: null });
  if (step === "figures") return answer({ titleZh: `200 亿美元融资受阻 ${marker}`, summaryZh: `${marker} 的目标从 300 亿美元下调。第二句说有 ${marker === "UNFIXED" ? 5 : 3} 家投资方。`, reasonZh: `理由 ${marker}` });
  // A refusal in a provider's own words: each provider words its own, and the same request would meet it again.
  if (step === "wording" && marker === "REFUSAL") return new Reply(400, { error: { message: "request refused", type: "invalid_request_error" } });
  if (step === "wording") {
    const unmended = marker === "UNMENDED" ? "有禁用词" : "换了说法";
    return answer({ titleZh: `标题里${unmended} ${marker}`, summaryZh: `${marker} 的摘要。第二句补充 ${marker === "RENUMBER" ? 4 : 3} 个数字。`, reasonZh: `理由里${unmended} ${marker}` });
  }
  if (step === "understand") {
    if (marker === "SENSITIVE") return new Reply(400, { contentFilter: [{ level: 1, role: "user" }], error: { code: "1301", message: "系统检测到输入或生成内容可能包含不安全或敏感内容" } });
    return answer({ itemType: LAUNCH_ITEM_TYPE, authorRole: "principal", tags: ["新车发布", "OTA 升级", "不存在的标签"], editorialJudgment: `理由 ${marker}`, titleZh: `理解标题 ${marker}`, summaryZh: `理解摘要 ${marker}。第二句补充一个关键数字。` });
  }
  if (step === "structure_summarize" && marker === "DOUBLED") {
    return answer({ category: "regulation", tags: ["法规动态"], subjects: [], scope: "single", fact: null, titleZh: `速度快 17 17 倍 ${marker}`, summaryZh: `${marker} 快 17 倍。第二句补充影响。` });
  }
  if (step === "structure" || step === "structure_summarize") return answer({ category: "regulation", tags: ["法规动态", "功能安全"], subjects: ["miit", "unknown-co"], scope: "single", fact: { title: `事实 ${marker}`, subject: "某公司", action: "发布", object: "车型", occurredAt: null, evidence: "a team released a version", conditions: [] }, ...(step === "structure_summarize" ? { titleZh: `翻译标题 ${marker}`, summaryZh: `翻译摘要 ${marker}。第二句补充影响。` } : {}) });
  return answer(`title_zh: 翻译标题 ${marker}\nsummary_zh: 翻译摘要 ${marker}。第二句补充影响。`);
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Test analyze source', 'rss', ${TIER}, 'editorial', '2100-01-01'),
    (${X_SOURCE}, 'Test X account', 'x_search', ${TIER}, 'editorial', '2100-01-01'),
    (${CLASSED_SOURCE}, 'Test official source that gets a class', 'rss', ${TIER}, 'editorial', '2100-01-01')`;
  // The whole file runs within a minute, and an edition may send every step to one service.
  await sql`UPDATE budgets SET per_minute = 10000`;
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

// The tag keeps each material unique: identical input would reuse an earlier run's paid answers.
const LONG = "a team released a version with a comparison table and pricing details. ".repeat(8);
const titleOf = (marker: string) => `${marker} launch note ${T}`;
const article = async (marker: string, extra: Record<string, unknown> = {}) =>
  (await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${marker}-${T}`, title: titleOf(marker), bodyText: `${marker}: ${LONG} (${T})`,
    bodyStatus: "ok", via: "fetch", publishedAt: new Date("2026-09-28T01:02:03Z"), ...extra,
  } as never)).articleId;
const calls = (marker: string) => requests.filter((r) => r.marker === marker).map((r) => r.step);
const row = async (id: string) =>
  (await sql<{ selected: boolean; relevance: string; score: string | null; title_zh: string; reason_zh: string | null; category: string | null; tags: string[]; subjects: string[]; receipt_ids: string[]; output: Record<string, any> }[]>`
    SELECT selected, relevance, score, title_zh, reason_zh, category, tags, subjects, receipt_ids, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`)[0]!;

test("a selected item: prefilter, two scores, the content understanding and the structure", async () => {
  assert.ok(FLOOR >= 4 && FLOOR < T1 && T1 <= 97, "the cases need the understand floor below the T1 threshold, and a few points either side");
  const id = await article("CLEAR");
  const res = await analyzeArticle(id);
  assert.deepEqual([res!.output!.selected, res!.output!.score], [true, T1 + 1], `${T1 + 3} + ${T1 - 1} >= 2 × ${T1}; the mean is shown`);
  assert.deepEqual(calls("CLEAR").sort(), ["prefilter", "score", "score", "structure", "understand"]);
  const r = await row(id);
  assert.deepEqual([r.title_zh, r.reason_zh, r.category, r.receipt_ids.length], ["理解标题 CLEAR", "理由 CLEAR", "regulation", 5]);
  // Failure case: the writer's independent labels contradict the structural category.
  assert.deepEqual(r.tags, ["法规动态", "功能安全", "工信部"], "category and tags come from the same structural judgement, plus the verified subject tag");
  assert.deepEqual(r.subjects, ["miit"]);
  assert.deepEqual([r.output.writer, r.output.itemType, r.output.prefilter.label, r.output.fact.title], ["understand", LAUNCH_ITEM_TYPE, "PASS", "事实 CLEAR"]);
  assert.equal(r.output.scope, "single");
  // The stub's quote has to be in the source text: grounded() keeps only what the input actually says.
  assert.equal(r.output.fact.evidence, "a team released a version");
  const score = requests.find((q) => q.marker === "CLEAR" && q.step === "score")!;
  assert.match(score.user, /【标题】\nCLEAR launch note/, "the score reads the original title, before any writing");
});

test("a word the site keeps from readers goes back once to be changed; copy without one is not sent", async () => {
  // A word only this test bans: the pack's list is the site's own (empty in the template).
  (READER_WORDING as Array<readonly [RegExp, string]>).push([/禁用词/u, "换一个说法"]);
  try {
    const id = await article("WORDY");
    await analyzeArticle(id);
    assert.equal(calls("WORDY").filter((s) => s === "wording").length, 1);
    const r = await row(id);
    assert.deepEqual([r.title_zh, r.reason_zh], ["标题里换了说法 WORDY", "理由里换了说法 WORDY"], "the mended copy is stored");
    const sent = requests.find((q) => q.marker === "WORDY" && q.step === "wording")!;
    assert.ok(sent.user.includes("标题用了“禁用词”") && sent.user.includes("推荐理由用了“禁用词”"), "each use named");
    assert.ok(!requests.some((q) => q.step === "wording" && q.marker !== "WORDY"), "the other items' copy uses none");
  } finally {
    (READER_WORDING as Array<readonly [RegExp, string]>).pop();
  }
});

test("the first copy stands when the provider refuses the mend, the mend changes a number or leaves as many such words", async () => {
  (READER_WORDING as Array<readonly [RegExp, string]>).push([/禁用词/u, "换一个说法"]);
  try {
    for (const marker of ["REFUSAL", "RENUMBER", "UNMENDED"]) {
      const id = await article(marker);
      await analyzeArticle(id);
      const r = await row(id);
      assert.deepEqual([r.title_zh, r.reason_zh], [`标题里有禁用词 ${marker}`, `理由里有禁用词 ${marker}`], `${marker}: the first copy is stored`);
      assert.equal(calls(marker).filter((s) => s === "wording").length, 1, `${marker}: mended once`);
      const [receipt] = await sql<{ status: string }[]>`SELECT status FROM receipts WHERE purpose = 'mend_wording' AND subject LIKE ${`article:${id}@%`}`;
      assert.equal(receipt!.status, marker === "REFUSAL" ? "failed" : "completed", `${marker}: the mend's receipt`);
    }
  } finally {
    (READER_WORDING as Array<readonly [RegExp, string]>).pop();
  }
});

test("structure retains grounded conditions, rejects invented or unseen quotes, and does not infer missing scope", async () => {
  const input = (await loadAnalyzeInput(await article("CONDITIONS", {
    bodyText: "Preview is free for Pro users until October 10.\n" + "x".repeat(11000) + "\nThis late detail was not sent. " + "x".repeat(MAX_BODY_CHARS) + "\nOnly available in the US.",
  })))!;
  input.translationZh = "仅中文译文中出现的限制";
  const frame = { title: "预览上线", evidence: "Preview is free for Pro users until October 10.", conditions: [
    { text: "仅Pro用户，免费至10月10日", quote: "Preview is free for Pro users until October 10." },
    { text: "仅限美国", quote: "Only available in the US." },
    { text: "无限免费", quote: "Unlimited free access for everyone." },
    { text: "不在模型输入里的句子", quote: "This late detail was not sent." },
  ] };
  const base = { category: "regulation", tags: [], subjects: [], fact: frame };
  const out = normalizeStructure(StructureSchema.parse(base), input);
  assert.ok(buildMaterial(input).includes("Only available in the US."), "a condition after the old 7000-character cutoff reaches the model");
  assert.ok(buildMaterial(input).includes("此处省略中段"));
  assert.equal(out.scope, "unknown", "an older result with a fact is not proof of single scope");
  assert.deepEqual(out.fact?.conditions, frame.conditions.slice(0, 2));
  assert.equal(out.fact?.evidence, frame.evidence);
  const partial = normalizeStructure(StructureSchema.parse({ ...base, fact: { ...frame, conditions: [
    { quote: "x".repeat(401) },
    { quote: "Preview is free... until October 10." },
    { quote: "Only available in the US." },
  ] } }), input);
  assert.deepEqual(partial.fact?.conditions, [{ text: "Only available in the US.", quote: "Only available in the US." }],
    "an invalid sibling cannot discard a valid original condition; spliced quotes remain rejected");
  const invented = normalizeStructure(StructureSchema.parse({ ...base, fact: { ...frame, evidence: input.source.name, conditions: [{ text: "翻译限制", quote: input.translationZh }] } }), input);
  assert.equal(invented.fact?.evidence, null, "source metadata is not original evidence");
  assert.deepEqual(invented.fact?.conditions, [], "a translation does not count as an original quote");
  assert.equal(normalizeStructure(StructureSchema.parse({ ...base, scope: "composite" }), input).fact, null, "composite output cannot also claim one fact");
  const titleOnly = normalizeStructure(StructureSchema.parse({ ...base, scope: "single" }), { ...input, bodyText: null, excerpt: null });
  assert.equal(titleOnly.scope, "unknown", "a confident model cannot supply the missing original material");
  assert.equal(titleOnly.fact, null);
});

test("a near-selected item is written with a summary; below the floor it is translated", async () => {
  const near = await analyzeArticle(await article("RESCUE"));
  // The combined structure/summarize step writes the near-selected item's copy; it carries no separate reason.
  assert.deepEqual([near!.output!.selected, near!.output!.reasonZh], [false, null], `${FLOOR + 1} + ${FLOOR} > 2 × ${FLOOR}`);
  const lowId = await article("LOW");
  const low = await analyzeArticle(lowId);
  assert.deepEqual([low!.output!.selected, low!.output!.titleZh, low!.output!.reasonZh], [false, "翻译标题 LOW", null]);
  assert.deepEqual(calls("LOW").sort(), ["prefilter", "score", "score", "structure_summarize"]);
  assert.deepEqual((await row(lowId)).tags, ["法规动态", "功能安全", "工信部"], "structure tags");
});

test("the prefilter's BLOCK stops everything; UNKNOWN with material goes on like PASS", async () => {
  const off = await analyzeArticle(await article("OFFTOPIC"));
  assert.deepEqual([off!.output!.relevance, off!.output!.selected], ["block", false]);
  assert.deepEqual(calls("OFFTOPIC"), ["prefilter"]);
  // An UNKNOWN with material is judged and written like a PASS, up to 精选 (T1 + T1 + 2 ≥ 2 × T1).
  const vagueId = await article("VAGUE");
  const vague = await analyzeArticle(vagueId);
  assert.deepEqual([vague!.output!.relevance, vague!.output!.selected, vague!.output!.titleZh], ["pass", true, "理解标题 VAGUE"]);
  assert.equal((await row(vagueId)).output.prefilter.label, "UNKNOWN", "the prefilter's own answer stays on record");
  // Nothing but a title and no page to fetch: it waits for material without a model call.
  const bare = await analyzeArticle(await article("BARE", { bodyText: null, excerpt: null, bodyStatus: "none" }));
  assert.deepEqual([bare!.output!.relevance, bare!.output!.selected, bare!.output!.score], ["unknown", false, null]);
  assert.deepEqual(calls("BARE"), []);
});

test("a feed summary alone: the article page is fetched first, then the whole article is judged", async () => {
  const id = await article("THIN", { bodyText: null, bodyStatus: "pending", excerpt: `THIN: a short feed summary (${T}).` });
  // The queue sends it to extraction although its source does not ask for full text (the sweep does
  // the same after a failed fetch, so extraction failures add up to "unconfirmed" and end).
  await queueProcessing(id);
  const [job] = await sql<{ name: string }[]>`SELECT name FROM pgboss.job WHERE data->>'articleId' = ${id}`;
  assert.equal(job?.name, QUEUES.extractBody);
  const first = await analyzeArticle(id);
  assert.deepEqual([first!.needsBody, first!.output], [true, null]);
  assert.deepEqual(calls("THIN"), [], "no model call before the page");
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${id}`).length, 0, "nothing committed");
  // What extraction does: the body lands as a new revision.
  await sql`UPDATE articles SET body_text = ${`THIN: ${LONG} (${T}) full page`}, body_status = 'ok', revision = revision + 1 WHERE id = ${id}`;
  const second = await analyzeArticle(id);
  assert.deepEqual([second!.needsBody ?? false, second!.output!.selected], [false, true]);
});

test("a short post in Chinese is its own copy; a content-filter refusal is translated instead", async () => {
  // The tag rides as a hashtag, which the language check strips. 推文 is the marker the stub answers for.
  const text = `推文：本周的巡检记录已经归档，值班表也更新好了。#t${T}`;
  const { articleId } = await upsertMaterial({
    sourceId: X_SOURCE, url: `https://x.com/test/status/1${String(9_000_000 + Math.floor(performance.now()))}`, title: text, via: "fetch", publishedAt: new Date(Date.now() - 60_000),
    xPost: { tweetId: `1${String(9_000_000 + Math.floor(performance.now()))}`, authorName: "测试", handle: "test", text },
  });
  const post = await analyzeArticle(articleId);
  assert.deepEqual([post!.output!.titleZh, post!.output!.summaryZh], [text, text]);
  assert.ok(!calls("推文").includes("summarize"), "no translation call");
  const sensitive = await analyzeArticle(await article("SENSITIVE"));
  assert.deepEqual([sensitive!.output!.selected, sensitive!.output!.titleZh], [true, "翻译标题 SENSITIVE"]);
  assert.deepEqual(calls("SENSITIVE").filter((s) => s === "understand" || s === "summarize"), ["understand", "summarize"]);
});

test("guards: a company the input does not name is not written in; long summaries are cut at sentences", () => {
  const input = { title: "某供应商发布新传感器", text: "某供应商发布了一款新传感器，探测距离和售价都有说明。", sourceKind: "rss" };
  const guarded = enforceIdentity(input, { titleZh: "华为发布新传感器", summaryZh: "某供应商发布新传感器。" });
  assert.deepEqual([guarded.titleZh, guarded.summaryZh, guarded.identityGuard.outcome], ["某供应商发布新传感器", "某供应商发布新传感器。", "fallback"]);
  // The identity lexicon: a Chinese rendering of a company the input names in English is no invention.
  const nvidia = { title: "NVIDIA ships a new driver-assistance chip", text: "NVIDIA released a chip with detection range and pricing details.", sourceKind: "rss" };
  assert.equal(enforceIdentity(nvidia, { titleZh: "英伟达发布辅助驾驶芯片", summaryZh: "英伟达发布了芯片并公布价格。" }).identityGuard.outcome, "pass");
  const long = "第一句交代了谁做了什么以及关键结果，这一句本身已经足够说明核心事件的来龙去脉。".repeat(3) + "第二句补充数字。".repeat(20);
  assert.ok(compactAnswerFirstSummary(long).length <= 190);
  // A short first sentence and a long second one: the card once ended "…可连接 Google Ads 和 Meta 账号在 Google。".
  const lovable = "Lovable 推出增长工具，在原有建应用聊天窗口中提供增长计划、广告投放和 SEO 能力。用户设定目标后，Lovable 依据应用上下文生成可执行计划；可连接 Google Ads 和 Meta 账号在 Google、YouTube、Facebook、Instagram 投放广告，广告上线前需用户审批，计费直接走 Google Ads 和 Meta 账号，Lovable 不加收服务费；SEO 方面覆盖索引基础、内置 Semrush 关键词机会分析和站外社区推广建议。功能现已在 Free、Pro 和 Business 计划可用。";
  assert.equal(compactAnswerFirstSummary(lovable), "Lovable 推出增长工具，在原有建应用聊天窗口中提供增长计划、广告投放和 SEO 能力。", "whole sentences, never half of one");
  // Only a first sentence longer than the limit is cut, at a clause, never inside an enumeration.
  const runOn = "某实验室发布新模型，支持" + "甲乙丙、".repeat(39) + "甲乙丙，" + "补充说明".repeat(20) + "。";
  const head = compactAnswerFirstSummary(runOn).slice(0, -1);
  assert.ok(runOn.startsWith(head) && "，；".includes(runOn[head.length]!), head);
  assert.deepEqual(parseTranslateOutput("title_zh: 标题\nsummary_zh: 第一句。\n第二句。"), { titleZh: "标题", summaryZh: "第一句。\n第二句。", bodyZh: "" });
  assert.equal(parseTranslateOutput("title_zh: 标题\nbody_zh: 我们懂你。\n\n来源：X：Loxfield (@LoxfieldI)").bodyZh, "我们懂你。", "a repeated prompt line is dropped");
});

test("a source class raises its tier's threshold to the class floor and never lowers one", () => {
  assert.equal(selectionThreshold({ tier: "T1", selectionClass: null }), T1);
  assert.equal(selectionThreshold({ tier: "T1", selectionClass: "not-a-class" }), T1, "a class the pack does not list changes nothing");
  assert.equal(selectionThreshold({ tier: "EXCLUDE_MP", selectionClass: null }), null, "a tier without a threshold stays out of 精选");
  // A pack that names classes has each one raise the tier threshold to its floor and never lower it.
  for (const [key, c] of Object.entries(SELECTION.classes)) {
    assert.equal(selectionThreshold({ tier: "T1", selectionClass: key }), Math.max(T1, c.threshold), key);
    assert.equal(selectionThreshold({ tier: "T2", selectionClass: key }), Math.max(T2, c.threshold), key);
  }
});

test("after the admin gives a source a class, analysing again holds the paid scores against the class floor",
  { skip: CLASS === undefined && "this site's pack names no source classes" }, async () => {
  // Scores that select from an ordinary official source and stay under the class floor.
  const id = await article("ECOSYS", { sourceId: CLASSED_SOURCE });
  const first = await analyzeArticle(id);
  assert.deepEqual([first!.output!.selected, (await row(id)).output.threshold], [true, T1]);
  const version = async () => (await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${CLASSED_SOURCE}`)[0]!.updated_at.toISOString();
  await assert.rejects(updateSource(CLASSED_SOURCE, { patch: { selection_class: "not-a-class" }, version: await version() }, "test"), "only the pack's classes");
  await updateSource(CLASSED_SOURCE, { patch: { selection_class: CLASS }, version: await version(), reason: "test" }, "test");
  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "the same paid answers: the class is not part of any model input");
  assert.deepEqual([again!.output!.selected, again!.output!.score, (await row(id)).output.threshold], [false, CLASS_FLOOR - 1, CLASS_FLOOR]);
  const created = await createSource({ id: `test-classed-new-${T}`, name: "Created with a class", kind: "rss", config: { feedUrl: `https://example.com/feed-${T}.xml` }, tier: "T1", selection_class: CLASS }, "test");
  assert.equal(created.created && created.source.selection_class, CLASS, "a new source can start with a class");
});

test("analysing the same revision again reuses every paid answer", async () => {
  scoreAnswers.CLEAR = [T1 + 2, T1];
  const id = await article("CLEAR", { url: `https://example.com/CLEAR-again-${T}`, title: `CLEAR model release again ${T}` });
  const first = await analyzeArticle(id);
  assert.equal(first!.reused, false);
  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "no new requests");
  assert.deepEqual([again!.reused, again!.receiptIds], [true, first!.receiptIds]);
});

const FUNDING = "The company struggles to close a $20 billion round, down from an original target of $30 billion. ".repeat(8);

test("an amount that does not match the original goes back once to its writer, with the original", async () => {
  const id = await article("SLIPPED", { bodyText: `SLIPPED: ${FUNDING} (${T})` });
  await analyzeArticle(id);
  const r = await row(id);
  assert.deepEqual([r.title_zh, r.reason_zh, r.output.figureProblems], ["200 亿美元融资受阻 SLIPPED", "理由 SLIPPED", undefined], "the mended copy is stored");
  const sent = requests.find((q) => q.marker === "SLIPPED" && q.step === "figures")!;
  assert.match(sent.user, /标题里的“2000 亿”.*原文写的是“20 billion”，即 200 亿/);
  assert.ok(sent.user.includes("struggles to close a $20 billion round"), "the original goes with it");
  assert.ok(!sent.user.includes("“300 亿”"), "an amount the original has is not named");
  const receipts = await sql<{ purpose: string; model: string }[]>`SELECT purpose, model FROM receipts WHERE subject = ${`article:${id}@1`} AND purpose IN ('understand_article', 'mend_figures')`;
  assert.deepEqual([receipts.length, new Set(receipts.map((x) => x.model)).size], [2, 1], "the model that wrote it mends it");
  await analyzeArticle(id);
  assert.equal(calls("SLIPPED").filter((s) => s === "figures").length, 1, "analysing again does not pay for it again");
});

test("a mend that changes another number leaves the first copy, listed for a day until someone corrects it", async () => {
  const id = await article("UNFIXED", { bodyText: `UNFIXED: ${FUNDING} (${T})` });
  await analyzeArticle(id);
  const r = await row(id);
  assert.equal(r.title_zh, "2000 亿美元融资受阻 UNFIXED");
  assert.equal(r.output.figureProblems.length, 1);
  assert.equal(calls("UNFIXED").filter((s) => s === "figures").length, 1, "one mend, not more");
  await getBoss(); // collectFindings reads the job tables
  await publishArticle(id);
  const listed = async (now = Date.now()) => (await collectFindings(now)).find((f) => f.key === "copy.figures" && f.detail!.includes(id));
  const finding = (await listed())!;
  assert.deepEqual([finding.level, finding.agentOnly], ["later", true]);
  assert.match(finding.detail!, /标题里的“2000 亿”/);
  assert.equal(await listed(Date.now() + 25 * 3600_000), undefined, "gone with the day");
  await overrideFields(id, { fields: { category: "regulation" }, reason: "分类不对", version: 0 }, "test");
  assert.ok(await listed(), "a correction of something else leaves it listed");
  await overrideFields(id, { fields: { title: "200 亿美元融资受阻" }, reason: "数字写错", version: 1 }, "test");
  assert.equal(await listed(), undefined, "gone once corrected");
});

test("a number written twice in a row is mended in an unselected item's title too", async () => {
  const id = await article("DOUBLED");
  await analyzeArticle(id);
  const r = await row(id);
  assert.deepEqual([r.selected, r.title_zh], [false, "速度快 17 倍 DOUBLED"]);
  assert.equal(calls("DOUBLED").filter((s) => s === "figures").length, 1, "its 17 is not held against the original, only the repetition");
});

test("an unconfirmed fetch with nothing to fall back on still waits for the page; with an excerpt it is judged on that", async () => {
  // No body and no excerpt: a judgement would run on the title alone and strand the article unjudged.
  const empty = await article("UNCONFIRMED_EMPTY", { bodyText: null, excerpt: null, bodyStatus: "unconfirmed" });
  const first = await analyzeArticle(empty);
  assert.deepEqual([first!.needsBody, first!.output], [true, null], "waits for the page again");
  assert.deepEqual(calls("UNCONFIRMED_EMPTY"), [], "no model call on an empty basis");
  // The excerpt is the floor the degradation needs: the article is judged on it.
  const judged = await article("UNCONFIRMED_SUMMARY", { bodyText: null, bodyStatus: "unconfirmed", excerpt: `UNCONFIRMED_SUMMARY: a feed summary to judge on (${T}).` });
  const second = await analyzeArticle(judged);
  assert.equal(second!.output!.relevance, "pass");
  assert.equal(second!.output!.selected, false);
  assert.deepEqual(calls("UNCONFIRMED_SUMMARY").sort(), ["prefilter", "score", "structure_summarize"]);
});

// Failure cases: a small edit's new scores take a published selection down over a point or two; the allowance
// admits an article readers never had in 精选, or brings back one that already left.
test("a published selection leaves only at 6 points or more under the threshold; any other article needs the threshold", async () => {
  const revise = async (name: string, revision: number, scores: number[]) => {
    scoreAnswers.CLEAR = [...scores];
    const id = await article("CLEAR", { url: `https://example.com/standing-${name}-${T}`, title: `CLEAR ${name} ${T} edit ${revision}`, bodyText: `CLEAR ${name} edit ${revision}: ${LONG} (${T})` });
    await processArticle(id);
    assert.equal(scoreAnswers.CLEAR.length, 0, `${name}@${revision}: every vote that can change the outcome is asked for`);
    return id;
  };
  // Grouping settles; the publication then follows the judgement.
  const settle = async (id: string) => {
    await sql`UPDATE articles SET grouping_status = 'complete', grouped_at = now(), selection_adds_value = true WHERE id = ${id}`;
    await publishArticle(id);
    return (await sql<{ selected: boolean; reason: string | null }[]>`SELECT selected, reason FROM publications WHERE article_id = ${id}`)[0]!;
  };

  const id = await revise("published", 1, [T1, T1]);
  assert.equal((await settle(id)).selected, true);
  await revise("published", 2, [T1 - 14, T1 + 3]);
  assert.deepEqual({ ...(await settle(id)) }, { selected: true, reason: "理由 CLEAR" }, "5.5 under stays, written as a selected article, though the first vote alone is far below");
  assert.equal((await analyzeArticle(id))!.output!.selected, true, "a repeated job reaches the same verdict");
  await revise("published", 3, [T1, T1 - 12]);
  assert.equal((await settle(id)).selected, false, "6 under leaves");
  await revise("published", 4, [T1 - 1, T1 - 1]);
  assert.equal((await settle(id)).selected, false, "once out, it needs the threshold again");

  const unpublished = await revise("unpublished", 1, [T1, T1]);
  await revise("unpublished", 2, [T1 - 1, T1 - 1]);
  assert.equal((await row(unpublished)).selected, false, "a selection readers never saw gets no allowance");
});
