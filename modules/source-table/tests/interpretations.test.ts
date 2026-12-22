// 解读文档快照：块转 HTML、清洗、图片缓存与限额、权限失败保留旧快照，以及表同步触发它。
// 全部用假的飞书响应，不访问外部网络。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { importSnapshot, syncSourceTable } from "../sync.ts";
import {
  collectDocUrls,
  convertBlocksToHtml,
  parseFeishuDocUrl,
  syncInterpretationDocs,
  type FeishuBlock,
} from "../interpretations.ts";

function assertCounts(result: { processed: number; failed: number }, processed: number, failed: number) {
  assert.equal(result.processed, processed);
  assert.equal(result.failed, failed);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface FakeDoc {
  revision: () => string;
  title?: string;
  blockPages?: () => unknown[][];
  metaError?: { code: number; msg: string } | null;
  blocksError?: { code: number; msg: string } | null;
}
interface FakeImage {
  contentType?: string;
  body?: Buffer;
  status?: number;
}

function fakeFeishu(
  docs: Record<string, FakeDoc>,
  wiki: Record<string, { obj_type: string; obj_token: string; title?: string }> = {},
  images: Record<string, FakeImage | (() => FakeImage)> = {},
  comments: Record<string, Array<Record<string, unknown>>> = {},
) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, _init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(raw);
    const url = new URL(raw);
    const pathname = url.pathname;
    if (pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      return jsonResponse({ code: 0, tenant_access_token: "fake-token", expire: 7200 });
    }
    if (pathname === "/open-apis/wiki/v2/spaces/get_node") {
      const node = wiki[url.searchParams.get("token") ?? ""];
      return node ? jsonResponse({ code: 0, data: { node } }) : jsonResponse({ code: 131006, msg: "node not found" });
    }
    const metaMatch = /^\/open-apis\/docx\/v1\/documents\/([^/]+)$/.exec(pathname);
    if (metaMatch) {
      const doc = docs[decodeURIComponent(metaMatch[1]!)];
      if (!doc) return jsonResponse({ code: 1770002, msg: "doc not found" });
      if (doc.metaError) return jsonResponse(doc.metaError);
      return jsonResponse({ code: 0, data: { document: { revision_id: doc.revision(), ...(doc.title !== undefined ? { title: doc.title } : {}) } } });
    }
    const blocksMatch = /^\/open-apis\/docx\/v1\/documents\/([^/]+)\/blocks$/.exec(pathname);
    if (blocksMatch) {
      const doc = docs[decodeURIComponent(blocksMatch[1]!)];
      if (!doc) return jsonResponse({ code: 1770002, msg: "doc not found" });
      if (doc.blocksError) return jsonResponse(doc.blocksError);
      const pages = doc.blockPages ? doc.blockPages() : [[]];
      const page = Number.parseInt(url.searchParams.get("page_token") ?? "0", 10) || 0;
      const more = page + 1 < pages.length;
      return jsonResponse({
        code: 0,
        data: { items: pages[page] ?? [], has_more: more, ...(more ? { page_token: String(page + 1) } : {}) },
      });
    }
    const commentsMatch = /^\/open-apis\/drive\/v1\/files\/([^/]+)\/comments$/.exec(pathname);
    if (commentsMatch) {
      const documentId = decodeURIComponent(commentsMatch[1]!);
      if (documentId === "COMMENTS_FAIL") return jsonResponse({ code: 1770032, msg: "forBidden" }, 403);
      const whole = url.searchParams.get("is_whole") === "true";
      const items = (comments[documentId] ?? []).filter((item) => Boolean(item.is_whole) === whole);
      return jsonResponse({ code: 0, data: { items, has_more: false } });
    }
    const mediaMatch = /^\/open-apis\/drive\/v1\/medias\/([^/]+)\/download$/.exec(pathname);
    if (mediaMatch) {
      const rawImage = images[decodeURIComponent(mediaMatch[1]!)];
      const image = typeof rawImage === "function" ? rawImage() : rawImage;
      if (!image) return new Response("not found", { status: 404 });
      if ((image.status ?? 200) !== 200) return new Response("error", { status: image.status });
      return new Response(new Uint8Array(image.body ?? Buffer.alloc(0)), {
        status: 200,
        headers: { "content-type": image.contentType ?? "image/png" },
      });
    }
    return jsonResponse({ code: 404, msg: `unexpected ${raw}` }, 404);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function blockPage(children: string[]): FeishuBlock {
  return { block_id: "page", block_type: 1, children };
}

function paraBlock(id: string, content: string, children?: string[]): FeishuBlock {
  return {
    block_id: id,
    block_type: 2,
    text: { elements: [{ text_run: { content } }] },
    ...(children ? { children } : {}),
  };
}

const pngBytes = (extra: number[] = []) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...extra]);

before(async () => {
  await sql`DELETE FROM source_table_rows`;
  await sql`DELETE FROM source_table_slug_aliases`;
  await sql`DELETE FROM source_table_docs`;
  await sql`DELETE FROM source_table_doc_assets`;
  await sql`DELETE FROM source_table_doc_comments`;
});

after(async () => {
  await closeDb();
});

test("链接解析只认飞书 docx / wiki", () => {
  assert.deepEqual(parseFeishuDocUrl("https://demo.feishu.cn/docx/AbC_1?from=share"), { kind: "docx", token: "AbC_1" });
  assert.deepEqual(parseFeishuDocUrl("https://demo.larksuite.com/wiki/Wk123"), { kind: "wiki", token: "Wk123" });
  assert.equal(parseFeishuDocUrl("https://demo.feishu.cn/sheets/S1"), null);
  assert.equal(parseFeishuDocUrl("https://demo.feishu.cn/docs/legacy"), null);
  assert.equal(parseFeishuDocUrl("https://example.com/docx/abc"), null);
  assert.equal(parseFeishuDocUrl("ftp://demo.feishu.cn/docx/abc"), null);
  assert.deepEqual(
    collectDocUrls([
      { regulationInterpretationUrl: " https://demo.feishu.cn/docx/A ", businessInterpretationUrl: "https://demo.feishu.cn/docx/A" },
      { regulationInterpretationUrl: "https://demo.feishu.cn/docx/B", businessInterpretationUrl: "not-a-url" },
      { regulationInterpretationUrl: null, businessInterpretationUrl: null },
    ]),
    ["https://demo.feishu.cn/docx/A", "https://demo.feishu.cn/docx/B"],
  );
});

test("块转语义 HTML：标题、段落、列表、表格、引用、代码、图片与未知块", () => {
  const blocks: FeishuBlock[] = [
    blockPage(["h", "p", "b1", "b2", "o1", "o2", "q", "code", "hr", "callout", "table", "img", "img-fail", "unknown"]),
    { block_id: "h", block_type: 3, heading1: { elements: [{ text_run: { content: "第一章" } }] } },
    {
      block_id: "p",
      block_type: 2,
      text: {
        elements: [
          { text_run: { content: "粗体", text_element_style: { bold: true } } },
          { text_run: { content: "斜体", text_element_style: { italic: true, underline: true, strikethrough: true } } },
          { text_run: { content: "行内代码", text_element_style: { inline_code: true } } },
          { text_run: { content: "链接", text_element_style: { link: { url: "https://example.test/doc-link" } } } },
          { text_run: { content: "坏链接", text_element_style: { link: { url: "javascript:alert(1)" } } } },
          { text_run: { content: "换行\n第二行" } },
        ],
      },
    },
    { block_id: "b1", block_type: 12, bullet: { elements: [{ text_run: { content: "条目一" } }] } },
    { block_id: "b2", block_type: 12, bullet: { elements: [{ text_run: { content: "条目二" } }] }, children: ["todo1"] },
    { block_id: "todo1", block_type: 17, parent_id: "b2", todo: { elements: [{ text_run: { content: "待办" } }], style: { done: true } } },
    { block_id: "o1", block_type: 13, ordered: { elements: [{ text_run: { content: "第一" } }] } },
    { block_id: "o2", block_type: 13, ordered: { elements: [{ text_run: { content: "第二" } }] } },
    { block_id: "q", block_type: 15, quote: { elements: [{ text_run: { content: "引用内容" } }] } },
    { block_id: "code", block_type: 14, code: { elements: [{ text_run: { content: "const a = 1 < 2;" } }] } },
    { block_id: "hr", block_type: 22, divider: {} },
    { block_id: "callout", block_type: 19, callout: {}, children: ["callout-p"] },
    paraBlock("callout-p", "提示内容"),
    { block_id: "table", block_type: 31, children: ["c1", "c2", "c3", "c4"], table: { property: { row_size: 2, column_size: 2, header_row: true } } },
    { block_id: "c1", block_type: 32, table_cell: {}, children: ["c1p"] },
    { block_id: "c2", block_type: 32, table_cell: {}, children: ["c2p"] },
    { block_id: "c3", block_type: 32, table_cell: {}, children: ["c3p"] },
    { block_id: "c4", block_type: 32, table_cell: {}, children: ["c4p"] },
    paraBlock("c1p", "表头一"),
    paraBlock("c2p", "表头二"),
    paraBlock("c3p", "单元格一"),
    paraBlock("c4p", "单元格二"),
    { block_id: "img", block_type: 27, image: { token: "t1", width: 100, height: 80 } },
    { block_id: "img-fail", block_type: 27, image: { token: "t2" } },
    { block_id: "unknown", block_type: 99, children: ["unknown-p"] },
    paraBlock("unknown-p", "未知块里的文字"),
  ];
  const html = convertBlocksToHtml(
    blocks,
    new Map<string, string | null>([["img", "/api/site/source-table/media/abc"], ["img-fail", null]]),
    "https://demo.feishu.cn/docx/D0",
  );
  assert.ok(html.includes("<h2>第一章</h2>"));
  assert.ok(html.includes("<strong>粗体</strong>"));
  assert.ok(html.includes("<em>斜体</em>"));
  assert.ok(html.includes("<code>行内代码</code>"));
  assert.ok(html.includes('<a href="https://example.test/doc-link">链接</a>'));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes("<br>"));
  assert.ok(html.includes("<ul><li>条目一</li>"));
  assert.ok(html.includes("☑"));
  assert.ok(html.includes("<ol><li>第一</li><li>第二</li></ol>"));
  assert.ok(html.includes("<blockquote><p>引用内容</p></blockquote>"));
  assert.ok(html.includes("<pre><code>const a = 1 &lt; 2;</code></pre>"));
  assert.ok(html.includes("<hr>"));
  assert.ok(html.includes("<blockquote><p>提示内容</p></blockquote>"));
  assert.ok(html.includes("<table><tbody><tr><th><p>表头一</p></th><th><p>表头二</p></th></tr>"));
  assert.ok(html.includes("<td><p>单元格一</p></td>"));
  assert.ok(html.includes('<figure><img src="/api/site/source-table/media/abc" alt=""></figure>'));
  assert.ok(html.includes("图片未在站内展示"));
  assert.ok(html.includes('href="https://demo.feishu.cn/docx/D0"'));
  assert.ok(html.includes("未知块里的文字"));
});

test("同步文档快照：清洗危险 HTML、缓存白名单图片、跳过相同 revision、失败保留旧快照", async () => {
  let revision = "1";
  const blocks = (): FeishuBlock[] => [
    blockPage(["h", "p", "img", "badimg"]),
    { block_id: "h", block_type: 3, heading1: { elements: [{ text_run: { content: "法规解读标题" } }] } },
    {
      block_id: "p",
      block_type: 2,
      text: {
        elements: [
          { text_run: { content: "<script>alert(1)</script>", text_element_style: { bold: true } } },
          { text_run: { content: "链接", text_element_style: { link: { url: "https://example.test/ok" } } } },
          { text_run: { content: "恶意", text_element_style: { link: { url: "javascript:alert(1)" } } } },
        ],
      },
    },
    { block_id: "img", block_type: 27, image: { token: "img-ok" } },
    { block_id: "badimg", block_type: 27, image: { token: "img-svg" } },
  ];
  const doc: FakeDoc = { revision: () => revision, title: "DMS 法规解读文档", blockPages: () => { const all = blocks(); return [all.slice(0, 3), all.slice(3)]; }, metaError: null };
  const png = pngBytes([1, 2, 3]);
  const { fetchImpl, calls } = fakeFeishu(
    { D1: doc },
    {},
    {
      "img-ok": { contentType: "image/png", body: png },
      "img-svg": { contentType: "image/svg+xml", body: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>") },
    },
  );
  const url = "https://demo.feishu.cn/docx/D1";
  const first = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(first, 1, 0);
  assert.deepEqual(first.results, [{ url, ok: true }]);
  const [row] = await sql<{ title: string | null; revision_id: string; content_html: string; synced_at: Date | string; error: string | null }[]>`
    SELECT title, revision_id, content_html, synced_at, error FROM source_table_docs WHERE url = ${url}`;
  assert.ok(row);
  assert.equal(row!.title, "DMS 法规解读文档");
  assert.equal(row!.revision_id, "1");
  assert.equal(row!.error, null);
  assert.ok(row!.synced_at);
  const html = row!.content_html;
  assert.ok(html.includes("<h2>法规解读标题</h2>"));
  assert.ok(!html.includes("<script"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes('target="_blank"'));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  const digest = createHash("sha256").update(png).digest("hex");
  assert.ok(html.includes(`/api/site/source-table/media/${digest}`));
  assert.ok(html.includes("图片未在站内展示"));
  const assets = await sql<{ token: string; content_type: string; body: Buffer }[]>`
    SELECT token, content_type, body FROM source_table_doc_assets WHERE token = ${digest}`;
  assert.equal(assets.length, 1);
  assert.equal(assets[0]!.content_type, "image/png");
  assert.deepEqual(Buffer.from(assets[0]!.body), png);
  assert.equal((await sql`SELECT 1 FROM source_table_doc_assets WHERE content_type = 'image/svg+xml'`).length, 0);

  const blockRequests = () => calls.filter((call) => call.includes("/blocks")).length;
  const before = blockRequests();
  assert.ok(before >= 2, "分页读取了全部块");
  const again = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(again, 1, 0);
  assert.deepEqual(again.results, [{ url, ok: true, skippedBody: true }]);
  assert.equal(blockRequests(), before, "revision 未变不再抓块");

  revision = "2";
  doc.metaError = { code: 99991663, msg: "permission denied" };
  const failed = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(failed, 0, 1);
  assert.equal(failed.results[0]!.ok, false);
  assert.match(failed.results[0]!.error ?? "", /permission denied/);
  const [kept] = await sql<{ title: string | null; revision_id: string; content_html: string; synced_at: Date | string; error: string | null }[]>`
    SELECT title, revision_id, content_html, synced_at, error FROM source_table_docs WHERE url = ${url}`;
  assert.equal(kept!.title, "DMS 法规解读文档");
  assert.equal(kept!.revision_id, "1");
  assert.equal(kept!.content_html, html);
  assert.equal(String(kept!.synced_at), String(row!.synced_at));
  assert.match(kept!.error ?? "", /permission denied/);
});

test("同步文档评论：局部与全文评论合并、重复同步整体替换、评论失败不影响文档快照", async () => {
  const docComments: Record<string, Array<Record<string, unknown>>> = {
    DC: [
      {
        comment_id: "c-local", is_whole: false, is_solved: false, create_time: 1789456663, quote: " M、N 类车辆",
        reply_list: { replies: [{ content: { elements: [{ text_run: { text: "载客及载货车辆" } }] } }] },
      },
      {
        comment_id: "c-whole", is_whole: true, is_solved: true, create_time: 1789456700, quote: null,
        reply_list: { replies: [{ content: { elements: [{ text_run: { text: "全文评论" } }] } }] },
      },
    ],
  };
  const { fetchImpl } = fakeFeishu(
    {
      DC: { revision: () => "1", title: "评论测试文档", blockPages: () => [[blockPage(["p"]), paraBlock("p", "正文内容")]] },
      COMMENTS_FAIL: { revision: () => "1", title: "评论失败文档", blockPages: () => [[blockPage(["p"]), paraBlock("p", "仍可同步正文")]] },
    },
    {},
    {},
    docComments,
  );
  const url = "https://demo.feishu.cn/docx/DC";
  const first = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(first, 1, 0);
  const rows = await sql<{ comment_id: string; quote: string | null; content: string; is_solved: boolean; created_at: Date | string | null }[]>`
    SELECT comment_id, quote, content, is_solved, created_at FROM source_table_doc_comments WHERE url = ${url} ORDER BY comment_id`;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => [row.comment_id, row.quote, row.content, row.is_solved]), [
    ["c-local", "M、N 类车辆", "载客及载货车辆", false],
    ["c-whole", null, "全文评论", true],
  ]);
  assert.ok(rows[0]!.created_at);

  docComments.DC = [];
  const again = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(again, 1, 0);
  assert.equal((await sql`SELECT 1 FROM source_table_doc_comments WHERE url = ${url}`).length, 0, "再次同步会整体替换评论");

  const failUrl = "https://demo.feishu.cn/docx/COMMENTS_FAIL";
  const failedComments = await syncInterpretationDocs([failUrl], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(failedComments, 1, 0);
  assert.equal(failedComments.results[0]?.ok, true, "评论失败不把文档记为失败");
  const [docRow] = await sql<{ title: string | null; content_html: string | null; error: string | null }[]>`
    SELECT title, content_html, error FROM source_table_docs WHERE url = ${failUrl}`;
  assert.equal(docRow!.title, "评论失败文档");
  assert.ok(docRow!.content_html?.includes("仍可同步正文"));
  assert.equal(docRow!.error, null);
});

test("不支持链接不发请求；wiki 解析 docx；空文档记为不可用", async () => {
  const { fetchImpl, calls } = fakeFeishu(
    {
      D3: { revision: () => "1", title: "Wiki 里的解读文档", blockPages: () => [[blockPage(["p"]), paraBlock("p", "wiki 里的解读")]] },
      D4: { revision: () => "1", blockPages: () => [[blockPage([])]] },
      D5: { revision: () => "1", title: "抓块失败也留标题", blocksError: { code: 1770032, msg: "forbidden" } },
    },
    { W1: { obj_type: "docx", obj_token: "D3", title: "Wiki 节点标题" }, W2: { obj_type: "sheet", obj_token: "S2" } },
  );
  const unsupportedUrls = ["https://demo.feishu.cn/sheets/S1", "https://example.com/docx/x"];
  const unsupported = await syncInterpretationDocs(unsupportedUrls, { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(unsupported, 0, 2);
  assert.equal(unsupported.results.every((item) => !item.ok && /不支持/.test(item.error ?? "")), true);
  assert.equal(calls.length, 0);
  for (const url of unsupportedUrls) {
    const [row] = await sql<{ content_html: string | null; error: string | null }[]>`
      SELECT content_html, error FROM source_table_docs WHERE url = ${url}`;
    assert.equal(row!.content_html, null);
    assert.match(row!.error ?? "", /不支持/);
  }

  const wikiUrl = "https://demo.feishu.cn/wiki/W1";
  const wiki = await syncInterpretationDocs([wikiUrl], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(wiki, 1, 0);
  const [wikiRow] = await sql<{ title: string | null; content_html: string | null }[]>`SELECT title, content_html FROM source_table_docs WHERE url = ${wikiUrl}`;
  assert.equal(wikiRow!.title, "Wiki 里的解读文档", "docx meta 的文档名优先于 wiki 节点名");
  assert.ok(wikiRow!.content_html?.includes("wiki 里的解读"));

  const wrongWikiUrl = "https://demo.feishu.cn/wiki/W2";
  const wrongWiki = await syncInterpretationDocs([wrongWikiUrl], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(wrongWiki, 0, 1);
  const [wrongRow] = await sql<{ error: string | null }[]>`SELECT error FROM source_table_docs WHERE url = ${wrongWikiUrl}`;
  assert.match(wrongRow!.error ?? "", /不支持的飞书文档类型/);

  const emptyUrl = "https://demo.feishu.cn/docx/D4";
  const empty = await syncInterpretationDocs([emptyUrl], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(empty, 0, 1);
  const [emptyRow] = await sql<{ content_html: string | null; error: string | null }[]>`
    SELECT content_html, error FROM source_table_docs WHERE url = ${emptyUrl}`;
  assert.equal(emptyRow!.content_html, null);
  assert.match(emptyRow!.error ?? "", /文档内容为空/);

  const failedBlocksUrl = "https://demo.feishu.cn/docx/D5";
  const failedBlocks = await syncInterpretationDocs([failedBlocksUrl], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(failedBlocks, 0, 1);
  const [failedBlocksRow] = await sql<{ title: string | null; content_html: string | null; error: string | null }[]>`
    SELECT title, content_html, error FROM source_table_docs WHERE url = ${failedBlocksUrl}`;
  assert.equal(failedBlocksRow!.title, "抓块失败也留标题");
  assert.equal(failedBlocksRow!.content_html, null);
  assert.match(failedBlocksRow!.error ?? "", /forbidden/);
});

test("图片限额：单图 5MB、单文档 30 张与 20MB 总量，超限改外链提示", async () => {
  const manyTokens = Array.from({ length: 31 }, (_, i) => `many-${i}`);
  const blocks: FeishuBlock[] = [
    blockPage(manyTokens.map((_, i) => `img-${i}`)),
    ...manyTokens.map((_, i) => ({ block_id: `img-${i}`, block_type: 27, image: { token: manyTokens[i]! } })),
  ];
  const images: Record<string, FakeImage> = {};
  for (let i = 0; i < 31; i++) images[`many-${i}`] = { contentType: "image/png", body: pngBytes([i]) };
  images.big = { contentType: "image/png", body: Buffer.concat([pngBytes(), Buffer.alloc(5 * 1024 * 1024)]) };
  for (let i = 0; i < 5; i++) {
    images[`total-${i}`] = {
      contentType: "image/png",
      body: Buffer.concat([pngBytes([i]), Buffer.alloc(Math.floor(4.2 * 1024 * 1024))]),
    };
  }
  const { fetchImpl } = fakeFeishu(
    {
      MANY: { revision: () => "1", blockPages: () => [blocks] },
      BIG: { revision: () => "1", blockPages: () => [[blockPage(["img"]), { block_id: "img", block_type: 27, image: { token: "big" } }]] },
      TOTAL: {
        revision: () => "1",
        blockPages: () => [[
          blockPage(["t0", "t1", "t2", "t3", "t4"]),
          ...Array.from({ length: 5 }, (_, i) => ({ block_id: `t${i}`, block_type: 27, image: { token: `total-${i}` } })),
        ]],
      },
    },
    {},
    images,
  );
  const result = await syncInterpretationDocs(
    ["https://demo.feishu.cn/docx/MANY", "https://demo.feishu.cn/docx/BIG", "https://demo.feishu.cn/docx/TOTAL"],
    { token: "test", fetch: fetchImpl, requestGapMs: 0 },
  );
  assertCounts(result, 3, 0);
  const [many] = await sql<{ content_html: string }[]>`SELECT content_html FROM source_table_docs WHERE url = ${"https://demo.feishu.cn/docx/MANY"}`;
  assert.equal((many!.content_html.match(/<img /g) ?? []).length, 30);
  assert.equal((many!.content_html.match(/图片未在站内展示/g) ?? []).length, 1);
  const [big] = await sql<{ content_html: string }[]>`SELECT content_html FROM source_table_docs WHERE url = ${"https://demo.feishu.cn/docx/BIG"}`;
  assert.equal((big!.content_html.match(/<img /g) ?? []).length, 0);
  assert.match(big!.content_html, /图片未在站内展示/);
  const [total] = await sql<{ content_html: string }[]>`SELECT content_html FROM source_table_docs WHERE url = ${"https://demo.feishu.cn/docx/TOTAL"}`;
  assert.equal((total!.content_html.match(/<img /g) ?? []).length, 4);
  assert.equal((total!.content_html.match(/图片未在站内展示/g) ?? []).length, 1);
});

test("表同步成功后触发文档快照，文档失败不回滚表同步；importSnapshot 不发网络请求", async () => {
  const originalFetch = globalThis.fetch;
  const envNames = ["FEISHU_APP_ID", "FEISHU_APP_SECRET", "FEISHU_SOURCE_TABLE_APP_TOKEN", "FEISHU_SOURCE_TABLE_TABLE_ID"] as const;
  const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const docUrl = "https://demo.feishu.cn/docx/TABLE_DOC";
  const tableRecord = {
    record_id: "t-row-1",
    fields: {
      法规编号: "TB-1",
      法规全称: [{ text: "表同步法规" }],
      法规解读链接: [{ link: docUrl, text: "解读", type: "url" }],
    },
  };
  const makeStub = (docFake: { fetchImpl: typeof fetch }) =>
    (async (input: string | URL | Request, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (raw.includes("/auth/v3/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "table-token", expire: 7200 });
      }
      if (raw.includes("/bitable/v1/apps/")) {
        return jsonResponse({ code: 0, data: { items: [tableRecord], has_more: false } });
      }
      return docFake.fetchImpl(input, init);
    }) as typeof fetch;
  process.env.FEISHU_APP_ID = "cli_test";
  process.env.FEISHU_APP_SECRET = "secret";
  process.env.FEISHU_SOURCE_TABLE_APP_TOKEN = "app_test";
  process.env.FEISHU_SOURCE_TABLE_TABLE_ID = "tbl_test";
  try {
    const successDoc = fakeFeishu({
      TABLE_DOC: {
        revision: () => "1",
        title: "信源表法规解读",
        blockPages: () => [[blockPage(["p"]), paraBlock("p", "表同步的解读正文")]],
      },
    });
    globalThis.fetch = makeStub(successDoc);
    const first = await syncSourceTable();
    assert.equal(first.status, "ok");
    assert.equal(first.rows, 1);
    const [docRow] = await sql<{ title: string | null; content_html: string | null; error: string | null }[]>`
      SELECT title, content_html, error FROM source_table_docs WHERE url = ${docUrl}`;
    assert.equal(docRow!.title, "信源表法规解读");
    assert.ok(docRow!.content_html?.includes("表同步的解读正文"));
    assert.equal(docRow!.error, null);

    const failingDoc = fakeFeishu({
      TABLE_DOC: { revision: () => "2", metaError: { code: 99991663, msg: "permission denied" } },
    });
    globalThis.fetch = makeStub(failingDoc);
    const second = await syncSourceTable();
    assert.equal(second.status, "ok");
    assert.equal(second.rows, 1);
    const [kept] = await sql<{ title: string | null; content_html: string | null; error: string | null }[]>`
      SELECT title, content_html, error FROM source_table_docs WHERE url = ${docUrl}`;
    assert.equal(kept!.title, "信源表法规解读");
    assert.ok(kept!.content_html?.includes("表同步的解读正文"));
    assert.match(kept!.error ?? "", /permission denied/);

    let network = 0;
    globalThis.fetch = (async () => {
      network++;
      throw new Error("network should not be called");
    }) as typeof fetch;
    await importSnapshot([
      {
        record_id: "t-imp",
        fields: {
          法规编号: "IMP-1",
          法规全称: [{ text: "快照导入" }],
          法规解读链接: [{ link: "https://demo.feishu.cn/docx/IMP", text: "解读", type: "url" }],
        },
      },
    ]);
    assert.equal(network, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of envNames) {
      const value = originalEnv[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("文档同步：失败后同 revision 自愈重试、成功同 revision 跳过正文并标记 skippedBody、force 强制重抓、进度每篇一次", async () => {
  const doc: FakeDoc = {
    revision: () => "1",
    title: "自愈测试文档",
    blockPages: () => [[blockPage(["p"]), paraBlock("p", "重试后的正文")]],
    metaError: null,
    blocksError: { code: 1770032, msg: "temporary forbidden" },
  };
  const { fetchImpl, calls } = fakeFeishu({ RETRY: doc });
  const url = "https://demo.feishu.cn/docx/RETRY";
  const blockRequests = () => calls.filter((call) => call.includes("/blocks")).length;

  const first = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(first, 0, 1);
  assert.equal(first.results[0]!.ok, false);
  assert.match(first.results[0]!.error ?? "", /temporary forbidden/);
  const [failedRow] = await sql<{ content_html: string | null; error: string | null }[]>`SELECT content_html, error FROM source_table_docs WHERE url = ${url}`;
  assert.equal(failedRow!.content_html, null);
  assert.match(failedRow!.error ?? "", /temporary forbidden/);

  doc.blocksError = null;
  const beforeRetry = blockRequests();
  const retried = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(retried, 1, 0);
  assert.equal(blockRequests(), beforeRetry + 1, "上次失败后即使 revision 相同也会重试正文");
  const [healed] = await sql<{ content_html: string | null; error: string | null }[]>`SELECT content_html, error FROM source_table_docs WHERE url = ${url}`;
  assert.match(healed!.content_html ?? "", /重试后的正文/);
  assert.equal(healed!.error, null);

  const beforeSkip = blockRequests();
  const skipped = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(skipped, 1, 0);
  assert.equal(skipped.results[0]!.skippedBody, true);
  assert.equal(blockRequests(), beforeSkip, "成功且 revision 未变时跳过正文抓取");

  const forced = await syncInterpretationDocs([url], { token: "test", fetch: fetchImpl, requestGapMs: 0, force: true });
  assertCounts(forced, 1, 0);
  assert.equal(forced.results[0]!.skippedBody, undefined);
  assert.equal(blockRequests(), beforeSkip + 1, "force 忽略 revision 缓存重抓正文");

  const progress: Array<[number, number]> = [];
  const batch = await syncInterpretationDocs([url, "https://demo.feishu.cn/sheets/UNSUPPORTED"], {
    token: "test",
    fetch: fetchImpl,
    requestGapMs: 0,
    onProgress: (done, total) => {
      progress.push([done, total]);
    },
  });
  assertCounts(batch, 1, 1);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.deepEqual(batch.results.map((item) => item.ok), [true, false]);
  assert.equal(batch.results[0]!.skippedBody, true);

  const badScheme = await syncInterpretationDocs(["ftp://demo.feishu.cn/docx/X"], { token: "test", fetch: fetchImpl, requestGapMs: 0 });
  assertCounts(badScheme, 0, 1);
  assert.match(badScheme.results[0]!.error ?? "", /不支持/);
});
