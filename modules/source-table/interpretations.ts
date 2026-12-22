// 飞书解读文档（docx / wiki）→ 站内快照：抓取块、转成语义 HTML、图片存白名单资产表。
// 只有信源表同步（sync.ts）在表行提交后调用这里；页面读取只读 source_table_docs / doc_assets，不请求飞书。
import { createHash } from "node:crypto";
import { sql } from "@aihot/backend/db";
import { sanitizeBody } from "@aihot/backend/content/sanitize";
import { FEISHU_API, tenantToken } from "./feishu.ts";

const MAX_PAGES = 20;
const MAX_BLOCKS = 5000;
const MAX_IMAGES = 30;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const REQUEST_GAP_MS = 200;
const REQUEST_TIMEOUT_MS = 15_000;

export interface FeishuDocRef {
  kind: "docx" | "wiki";
  token: string;
}

export interface DocSyncOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** 测试或调用方已有 token 时直接使用，不再换取 tenant token。 */
  token?: string;
  requestGapMs?: number;
}

export interface FeishuBlock {
  block_id?: string;
  parent_id?: string;
  block_type?: number;
  children?: string[];
  [key: string]: unknown;
}

interface TextBody {
  elements?: unknown[];
  style?: Record<string, unknown>;
}

/** /docx/<token> 与 /wiki/<token> 才同步；其他域名或其他文档类型（docs/sheets/base…）不支持。 */
export function parseFeishuDocUrl(raw: string): FeishuDocRef | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  const feishu = host === "feishu.cn" || host.endsWith(".feishu.cn") || host === "larksuite.com" || host.endsWith(".larksuite.com");
  if (!feishu) return null;
  const match = /^\/(docx|wiki)\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(parsed.pathname);
  if (!match) return null;
  return { kind: match[1] as FeishuDocRef["kind"], token: match[2]! };
}

/** 当前所有行的两个解读链接列去重后的合法 http/https 地址。 */
export function collectDocUrls(rows: Array<{ regulationInterpretationUrl?: string | null; businessInterpretationUrl?: string | null }>): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const candidate of [row.regulationInterpretationUrl, row.businessInterpretationUrl]) {
      if (!candidate) continue;
      const trimmed = candidate.trim();
      if (!/^https?:\/\//i.test(trimmed) || seen.has(trimmed)) continue;
      try {
        const url = new URL(trimmed);
        if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      } catch {
        continue;
      }
      seen.add(trimmed);
      urls.push(trimmed);
    }
  }
  return urls;
}

class FeishuClient {
  private last = 0;
  private readonly token: string;
  private readonly doFetch: typeof fetch;
  private readonly gapMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(token: string, doFetch: typeof fetch, gapMs: number, sleep: (ms: number) => Promise<void>) {
    this.token = token;
    this.doFetch = doFetch;
    this.gapMs = gapMs;
    this.sleep = sleep;
  }

  async request(path: string): Promise<Response> {
    if (this.gapMs > 0) {
      const wait = this.gapMs - (Date.now() - this.last);
      if (wait > 0) await this.sleep(wait);
    }
    this.last = Date.now();
    return this.doFetch(`${FEISHU_API}${path}`, {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async json<T>(path: string): Promise<T> {
    const res = await this.request(path);
    const json = (await res.json().catch(() => null)) as { code?: number; msg?: string; data?: T } | null;
    if (!res.ok || !json || json.code !== 0) throw new Error(`飞书接口失败：${json?.msg ?? `HTTP ${res.status}`}`);
    return (json.data ?? {}) as T;
  }
}

function docTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

async function resolveDocument(client: FeishuClient, ref: FeishuDocRef): Promise<{ documentId: string; revisionId: string; title: string | null }> {
  let documentId = ref.token;
  let wikiTitle: string | null = null;
  if (ref.kind === "wiki") {
    const data = await client.json<{ node?: { obj_type?: string; obj_token?: string; title?: unknown } }>(
      `/wiki/v2/spaces/get_node?token=${encodeURIComponent(ref.token)}`,
    );
    const node = data.node;
    if (!node || node.obj_type !== "docx" || !node.obj_token) throw new Error(`不支持的飞书文档类型：${node?.obj_type ?? "未知"}`);
    documentId = node.obj_token;
    wikiTitle = docTitle(node.title);
  }
  const meta = await client.json<{ document?: { revision_id?: unknown; title?: unknown } }>(`/docx/v1/documents/${encodeURIComponent(documentId)}`);
  const revision = meta.document?.revision_id;
  if (revision === undefined || revision === null) throw new Error("飞书文档缺少 revision_id");
  return { documentId, revisionId: String(revision), title: docTitle(meta.document?.title) ?? wikiTitle };
}

async function fetchBlocks(client: FeishuClient, documentId: string, revisionId: string): Promise<FeishuBlock[]> {
  const blocks: FeishuBlock[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ page_size: "500", document_revision_id: revisionId });
    if (pageToken) query.set("page_token", pageToken);
    const data = await client.json<{ items?: FeishuBlock[]; has_more?: boolean; page_token?: string }>(
      `/docx/v1/documents/${encodeURIComponent(documentId)}/blocks?${query}`,
    );
    blocks.push(...(data.items ?? []));
    if (blocks.length > MAX_BLOCKS) throw new Error(`文档块数超过上限 ${MAX_BLOCKS}`);
    if (!data.has_more || !data.page_token) return blocks;
    if (seenTokens.has(data.page_token)) throw new Error("飞书文档分页 token 重复");
    seenTokens.add(data.page_token);
    pageToken = data.page_token;
  }
  throw new Error(`文档分页超过上限 ${MAX_PAGES}`);
}

// --- 图片 -------------------------------------------------------------------------------------------

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6) {
    const gif = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!, bytes[4]!, bytes[5]!);
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (bytes.length >= 12 && String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) === "RIFF" && String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!) === "WEBP") return "image/webp";
  return null;
}

async function fetchImage(client: FeishuClient, fileToken: string, maxBytes: number): Promise<{ bytes: Buffer; contentType: string } | null> {
  const res = await client.request(`/drive/v1/medias/${encodeURIComponent(fileToken)}/download`);
  if (!res.ok) return null;
  const header = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (header && !IMAGE_TYPES.has(header)) return null;
  const length = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > maxBytes) return null;
  let bytes: Buffer;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    bytes = Buffer.concat(chunks);
  } else {
    const raw = Buffer.from(await res.arrayBuffer());
    if (raw.byteLength > maxBytes) return null;
    bytes = raw;
  }
  const sniffed = sniffImageType(bytes);
  if (!sniffed) return null;
  if (header && header !== sniffed) return null;
  return { bytes, contentType: sniffed };
}

function imageTokenOf(block: FeishuBlock): string | null {
  const image = block.image;
  if (!image || typeof image !== "object") return null;
  const record = image as { token?: unknown; file_token?: unknown };
  const token = typeof record.token === "string" ? record.token : typeof record.file_token === "string" ? record.file_token : "";
  return token.trim() || null;
}

/** 按文档树顺序取图片块，保证 30 张 / 20MB 的限额先到先得；不在树上的孤立图片块排在后面。 */
export function imageBlocksInOrder(blocks: FeishuBlock[]): FeishuBlock[] {
  const byId = new Map<string, FeishuBlock>();
  for (const block of blocks) if (block.block_id) byId.set(block.block_id, block);
  const seen = new Set<string>();
  const out: FeishuBlock[] = [];
  const visit = (block: FeishuBlock) => {
    if (block.block_id) {
      if (seen.has(block.block_id)) return;
      seen.add(block.block_id);
    }
    if (block.block_type === 27) out.push(block);
    for (const id of block.children ?? []) {
      const child = byId.get(id);
      if (child) visit(child);
    }
  };
  const page = blocks.find((block) => block.block_type === 1);
  if (page) visit(page);
  for (const block of blocks) visit(block);
  return out;
}

async function downloadImages(client: FeishuClient, blocks: FeishuBlock[]): Promise<Map<string, string | null>> {
  const urls = new Map<string, string | null>();
  const byFileToken = new Map<string, string | null>();
  let attempted = 0;
  let totalBytes = 0;
  for (const block of imageBlocksInOrder(blocks)) {
    const blockId = block.block_id ?? "";
    const fileToken = imageTokenOf(block);
    if (!blockId) continue;
    if (!fileToken) {
      urls.set(blockId, null);
      continue;
    }
    if (byFileToken.has(fileToken)) {
      urls.set(blockId, byFileToken.get(fileToken)!);
      continue;
    }
    if (attempted >= MAX_IMAGES || totalBytes >= MAX_TOTAL_IMAGE_BYTES) {
      byFileToken.set(fileToken, null);
      urls.set(blockId, null);
      continue;
    }
    attempted++;
    let downloaded: { bytes: Buffer; contentType: string } | null = null;
    try {
      downloaded = await fetchImage(client, fileToken, MAX_IMAGE_BYTES);
    } catch {
      downloaded = null;
    }
    if (!downloaded || totalBytes + downloaded.bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) {
      byFileToken.set(fileToken, null);
      urls.set(blockId, null);
      continue;
    }
    totalBytes += downloaded.bytes.byteLength;
    const token = createHash("sha256").update(downloaded.bytes).digest("hex");
    await sql`
      INSERT INTO source_table_doc_assets (token, content_type, body, fetched_at)
      VALUES (${token}, ${downloaded.contentType}, ${downloaded.bytes}, now())
      ON CONFLICT (token) DO UPDATE SET fetched_at = EXCLUDED.fetched_at`;
    const mediaUrl = `/api/site/source-table/media/${token}`;
    byFileToken.set(fileToken, mediaUrl);
    urls.set(blockId, mediaUrl);
  }
  return urls;
}

// --- 块 → HTML --------------------------------------------------------------------------------------

const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function safeHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function renderTextRun(run: Record<string, unknown>): string {
  const content = typeof run.content === "string" ? run.content : "";
  const style = (run.text_element_style && typeof run.text_element_style === "object" ? run.text_element_style : {}) as Record<string, unknown>;
  let out = style.inline_code ? `<code>${esc(content)}</code>` : esc(content).replace(/\r?\n/g, "<br>");
  if (style.bold) out = `<strong>${out}</strong>`;
  if (style.italic) out = `<em>${out}</em>`;
  if (style.underline) out = `<u>${out}</u>`;
  if (style.strikethrough) out = `<s>${out}</s>`;
  const link = style.link && typeof style.link === "object" ? (style.link as { url?: unknown }).url : null;
  const href = safeHref(link);
  if (href) out = `<a href="${esc(href)}">${out}</a>`;
  return out;
}

function renderElement(element: unknown): string {
  if (typeof element === "string") return esc(element).replace(/\r?\n/g, "<br>");
  if (!element || typeof element !== "object") return "";
  const record = element as Record<string, unknown>;
  if (record.text_run && typeof record.text_run === "object") return renderTextRun(record.text_run as Record<string, unknown>);
  if (record.equation && typeof record.equation === "object") {
    const content = (record.equation as { content?: unknown }).content;
    return typeof content === "string" ? `<code>${esc(content)}</code>` : "";
  }
  if (record.mention_doc && typeof record.mention_doc === "object") {
    const doc = record.mention_doc as { title?: unknown; url?: unknown };
    const title = typeof doc.title === "string" ? doc.title : "";
    const href = safeHref(doc.url);
    return href ? `<a href="${esc(href)}">${esc(title || href)}</a>` : esc(title);
  }
  if (record.mention_user && typeof record.mention_user === "object") {
    const user = record.mention_user as { name?: unknown; user_name?: unknown };
    const name = typeof user.name === "string" ? user.name : typeof user.user_name === "string" ? user.user_name : "";
    return name ? `@${esc(name)}` : "";
  }
  for (const key of ["content", "text", "title"]) {
    if (typeof record[key] === "string") return esc(record[key] as string).replace(/\r?\n/g, "<br>");
  }
  return "";
}

function renderElements(elements: unknown): string {
  return Array.isArray(elements) ? elements.map(renderElement).join("") : "";
}

function plainText(elements: unknown): string {
  if (!Array.isArray(elements)) return "";
  return elements
    .map((element) => {
      if (typeof element === "string") return element;
      if (!element || typeof element !== "object") return "";
      const record = element as Record<string, unknown>;
      if (record.text_run && typeof record.text_run === "object") {
        const content = (record.text_run as { content?: unknown }).content;
        return typeof content === "string" ? content : "";
      }
      for (const key of ["content", "text"]) if (typeof record[key] === "string") return record[key] as string;
      return "";
    })
    .join("");
}

function bodyOf(block: FeishuBlock): TextBody | undefined {
  const type = block.block_type ?? 0;
  const pick = (key: string) => (block[key] && typeof block[key] === "object" ? (block[key] as TextBody) : undefined);
  if (type === 1) return pick("page");
  if (type === 2) return pick("text");
  if (type >= 3 && type <= 11) return pick(`heading${type - 2}`);
  if (type === 12) return pick("bullet");
  if (type === 13) return pick("ordered");
  if (type === 14) return pick("code");
  if (type === 15) return pick("quote");
  if (type === 17) return pick("todo");
  return undefined;
}

function genericBody(block: FeishuBlock): TextBody | undefined {
  for (const [key, value] of Object.entries(block)) {
    if (["block_id", "parent_id", "block_type", "children"].includes(key)) continue;
    if (value && typeof value === "object" && Array.isArray((value as TextBody).elements)) return value as TextBody;
  }
  return undefined;
}

const EMBED_FALLBACK_TYPES = new Set([18, 21, 23, 26, 29, 30, 40, 41, 42, 43]);

function listKindOf(block: FeishuBlock): "ul" | "ol" | null {
  if (block.block_type === 12 || block.block_type === 17) return "ul";
  if (block.block_type === 13) return "ol";
  return null;
}

/**
 * 按块的父子关系生成语义 HTML。图片块从 imageUrls 取站内地址；没有地址的图片块与附件/嵌入块
 * 改为一行指向飞书原文的文字链接。未知块尽量展开子块文本，不阻断整篇。
 */
export function convertBlocksToHtml(blocks: FeishuBlock[], imageUrls: Map<string, string | null>, sourceUrl: string): string {
  const byId = new Map<string, FeishuBlock>();
  for (const block of blocks) if (block.block_id) byId.set(block.block_id, block);
  const visiting = new Set<string>();
  const external = `<a href="${esc(sourceUrl)}">前往飞书查看</a>`;

  const renderChildren = (ids: string[] | undefined): string => {
    if (!ids || ids.length === 0) return "";
    let html = "";
    let index = 0;
    while (index < ids.length) {
      const id = ids[index]!;
      const block = byId.get(id);
      if (!block) {
        index++;
        continue;
      }
      const kind = listKindOf(block);
      if (kind) {
        let end = index;
        while (end < ids.length) {
          const next = byId.get(ids[end]!);
          if (!next || listKindOf(next) !== kind) break;
          end++;
        }
        const items = ids.slice(index, end).map((itemId) => renderListItem(byId.get(itemId)!)).join("");
        html += kind === "ol" ? `<ol>${items}</ol>` : `<ul>${items}</ul>`;
        index = end;
        continue;
      }
      html += renderNode(block);
      index++;
    }
    return html;
  };

  const renderListItem = (block: FeishuBlock): string => {
    const body = bodyOf(block);
    let marker = "";
    if (block.block_type === 17) {
      const done = Boolean((block.todo as { style?: { done?: unknown } } | undefined)?.style?.done);
      marker = `<span>${done ? "☑" : "☐"}</span> `;
    }
    const inline = `${marker}${renderElements(body?.elements)}`;
    const nested = renderChildren(block.children);
    return `<li>${inline}${nested}</li>`;
  };

  const renderTable = (block: FeishuBlock): string => {
    const cells = (block.children ?? []).map((id) => byId.get(id)).filter((cell): cell is FeishuBlock => Boolean(cell));
    if (cells.length === 0) return "";
    const property = (block.table as { property?: { column_size?: unknown; header_row?: unknown } } | undefined)?.property;
    const columnCount = typeof property?.column_size === "number" && property.column_size > 0 ? property.column_size : cells.length;
    const headerRow = property?.header_row === true;
    let rows = "";
    for (let i = 0; i < cells.length; i += columnCount) {
      const row = cells.slice(i, i + columnCount);
      const tag = headerRow && i === 0 ? "th" : "td";
      rows += `<tr>${row.map((cell) => `<${tag}>${cell.block_type === 32 ? renderChildren(cell.children) : renderNode(cell)}</${tag}>`).join("")}</tr>`;
    }
    return `<table><tbody>${rows}</tbody></table>`;
  };

  const renderBlock = (block: FeishuBlock): string => {
    const type = block.block_type ?? 0;
    const body = bodyOf(block);
    if (type === 1) return renderChildren(block.children);
    if (type === 2) {
      const inline = renderElements(body?.elements);
      return `${inline ? `<p>${inline}</p>` : ""}${renderChildren(block.children)}`;
    }
    if (type >= 3 && type <= 11) {
      const tag = `h${Math.min(type - 1, 5)}`;
      const inline = renderElements(body?.elements);
      return `${inline ? `<${tag}>${inline}</${tag}>` : ""}${renderChildren(block.children)}`;
    }
    if (type === 12 || type === 13 || type === 17) {
      const kind = listKindOf(block) ?? "ul";
      return kind === "ol" ? `<ol>${renderListItem(block)}</ol>` : `<ul>${renderListItem(block)}</ul>`;
    }
    if (type === 14) {
      const code = plainText(body?.elements);
      return code ? `<pre><code>${esc(code)}</code></pre>` : "";
    }
    if (type === 15) {
      const inline = renderElements(body?.elements);
      return `${inline ? `<blockquote><p>${inline}</p></blockquote>` : ""}${renderChildren(block.children)}`;
    }
    if (type === 19 || type === 34) {
      const inner = renderChildren(block.children) || renderElements(genericBody(block)?.elements);
      return inner ? `<blockquote>${inner}</blockquote>` : "";
    }
    if (type === 31) return renderTable(block);
    if (type === 24 || type === 25 || type === 32) return renderChildren(block.children);
    if (type === 22) return "<hr>";
    if (type === 27) {
      const url = block.block_id ? imageUrls.get(block.block_id) : null;
      if (url) {
        const image = block.image as { alt?: unknown; width?: unknown; height?: unknown } | undefined;
        const alt = image && typeof image.alt === "string" ? image.alt : "";
        return `<figure><img src="${esc(url)}" alt="${esc(alt)}"></figure>`;
      }
      return `<p>（图片未在站内展示，${external}）</p>`;
    }
    if (type === 23 || type === 26 || EMBED_FALLBACK_TYPES.has(type)) {
      const inline = renderElements(body?.elements) || renderElements(genericBody(block)?.elements);
      return `${inline ? `<p>${inline}</p>` : ""}<p>（此内容未在站内展示，${external}）</p>${renderChildren(block.children)}`;
    }
    const generic = renderElements(genericBody(block)?.elements);
    const children = renderChildren(block.children);
    return `${generic ? `<p>${generic}</p>` : ""}${children}`;
  };

  function renderNode(block: FeishuBlock): string {
    const id = block.block_id ?? "";
    if (id) {
      if (visiting.has(id)) return "";
      visiting.add(id);
      const html = renderBlock(block);
      visiting.delete(id);
      return html;
    }
    return renderBlock(block);
  }

  const page = blocks.find((block) => block.block_type === 1);
  if (page) return renderChildren(page.children);
  const childrenOfOthers = new Set<string>();
  for (const block of blocks) for (const id of block.children ?? []) childrenOfOthers.add(id);
  return blocks
    .filter((block) => !block.block_id || !childrenOfOthers.has(block.block_id))
    .map((block) => renderNode(block))
    .join("");
}

function sanitizeDocHtml(html: string): string {
  const cleaned = sanitizeBody(html);
  if (!cleaned) return "";
  return cleaned.replace(/<a(\s|>)/gi, '<a target="_blank" rel="noopener noreferrer"$1');
}

function hasMeaningfulContent(html: string): boolean {
  if (/<(?:img|table|hr)\b/i.test(html)) return true;
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim() !== "";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function recordDocFailure(url: string, error: string): Promise<void> {
  const brief = error.slice(0, 500);
  await sql`
    INSERT INTO source_table_docs (url, attempted_at, error)
    VALUES (${url}, now(), ${brief})
    ON CONFLICT (url) DO UPDATE SET attempted_at = EXCLUDED.attempted_at, error = EXCLUDED.error`;
}

interface FeishuCommentElement {
  text_run?: { text?: unknown };
  docs_link?: { url?: unknown };
  person?: { name?: unknown };
}

interface FeishuComment {
  comment_id?: unknown;
  quote?: unknown;
  is_solved?: unknown;
  create_time?: unknown;
  reply_list?: { replies?: Array<{ content?: { elements?: FeishuCommentElement[] } }> };
}

function commentBody(comment: FeishuComment): string {
  const replies = comment.reply_list?.replies ?? [];
  return replies
    .map((reply) =>
      (reply.content?.elements ?? [])
        .map((element) => element.text_run?.text ?? element.docs_link?.url ?? element.person?.name ?? "")
        .map((part) => (typeof part === "string" ? part : ""))
        .join("")
        .trim(),
    )
    .filter(Boolean)
    .join("\n")
    .trim();
}

async function fetchComments(client: FeishuClient, documentId: string, isWhole: boolean): Promise<FeishuComment[]> {
  const out: FeishuComment[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ file_type: "docx", is_whole: String(isWhole), page_size: "50" });
    if (pageToken) query.set("page_token", pageToken);
    const data = await client.json<{ items?: FeishuComment[]; has_more?: boolean; page_token?: string }>(
      `/drive/v1/files/${encodeURIComponent(documentId)}/comments?${query}`,
    );
    out.push(...(data.items ?? []));
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }
  return out;
}

/** 拉取文档的局部评论与全文评论并整体替换到库；失败时保留旧评论。 */
async function syncDocComments(client: FeishuClient, url: string, documentId: string): Promise<void> {
  const local = await fetchComments(client, documentId, false);
  const whole = await fetchComments(client, documentId, true);
  const byId = new Map<string, FeishuComment>();
  for (const item of [...local, ...whole]) {
    if (typeof item.comment_id === "string" && item.comment_id.trim() !== "") byId.set(item.comment_id, item);
  }
  const rows: Array<{ id: string; quote: string | null; content: string; solved: boolean; createdAt: string | null }> = [];
  for (const [id, item] of byId) {
    const content = commentBody(item);
    if (!content) continue;
    const quote = typeof item.quote === "string" ? docTitle(item.quote) : null;
    const createTime = typeof item.create_time === "number" && Number.isFinite(item.create_time) ? item.create_time : null;
    rows.push({
      id,
      quote,
      content,
      solved: Boolean(item.is_solved),
      createdAt: createTime === null ? null : new Date(createTime * 1000).toISOString(),
    });
  }
  await sql.begin(async (tx) => {
    await tx`DELETE FROM source_table_doc_comments WHERE url = ${url}`;
    for (const row of rows) {
      await tx`
        INSERT INTO source_table_doc_comments (url, comment_id, quote, content, is_solved, created_at, synced_at)
        VALUES (${url}, ${row.id}, ${row.quote}, ${row.content}, ${row.solved}, ${row.createdAt}, now())`;
    }
  });
}

async function syncOneDoc(client: FeishuClient, url: string, ref: FeishuDocRef, force = false): Promise<{ skippedBody: boolean }> {
  const [cached] = await sql<{ revision_id: string | null; content_html: string | null; error: string | null }[]>`
    SELECT revision_id, content_html, error FROM source_table_docs WHERE url = ${url}`;
  const { documentId, revisionId, title } = await resolveDocument(client, ref);
  // 标题拿到就先落库：后面抓块失败也能在列表显示文档名，且不用空值覆盖已有标题。
  await sql`
    INSERT INTO source_table_docs (url, title, attempted_at)
    VALUES (${url}, ${title}, now())
    ON CONFLICT (url) DO UPDATE SET title = COALESCE(EXCLUDED.title, source_table_docs.title)`;
  // 评论与正文解耦：revision 未变也刷新评论；评论接口失败不影响文档快照状态。
  try {
    await syncDocComments(client, url, documentId);
  } catch {
    // 评论只是阅读页的补充信息，失败保留上一轮结果。
  }
  // 未强制重抓且 revision 未变、上次也没有 error 时跳过正文；上次失败即使 revision 相同也重试正文（自愈）。
  if (!force && !cached?.error && cached?.content_html && cached.revision_id === revisionId) {
    await sql`UPDATE source_table_docs SET attempted_at = now(), error = NULL WHERE url = ${url}`;
    return { skippedBody: true };
  }
  const blocks = await fetchBlocks(client, documentId, revisionId);
  const imageUrls = await downloadImages(client, blocks);
  const rawHtml = convertBlocksToHtml(blocks, imageUrls, url);
  const html = sanitizeDocHtml(rawHtml);
  if (!html || !hasMeaningfulContent(html)) throw new Error("文档内容为空或无法转换");
  if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) throw new Error("文档正文超过大小上限");
  await sql`
    INSERT INTO source_table_docs (url, title, revision_id, content_html, synced_at, attempted_at, error)
    VALUES (${url}, ${title}, ${revisionId}, ${html}, now(), now(), NULL)
    ON CONFLICT (url) DO UPDATE SET title = COALESCE(EXCLUDED.title, source_table_docs.title),
      revision_id = EXCLUDED.revision_id, content_html = EXCLUDED.content_html,
      synced_at = EXCLUDED.synced_at, attempted_at = EXCLUDED.attempted_at, error = NULL`;
  return { skippedBody: false };
}

export interface DocSyncResult {
  url: string;
  ok: boolean;
  skippedBody?: boolean;
  error?: string;
}

export interface DocBatchSyncOptions extends DocSyncOptions {
  /** 忽略 revision 缓存，重新抓取正文与图片。 */
  force?: boolean;
  /** 每处理完一篇（成功或失败）调用一次，done 从 1 到 total。 */
  onProgress?: (done: number, total: number) => void | Promise<void>;
}

/**
 * 同步一批解读文档链接。逐个串行，任一份失败只写入 source_table_docs.error，旧快照保留；
 * 不支持的链接不发请求，直接记为失败结果。只处理传入的 URLs，去重并保持顺序。
 */
export async function syncInterpretationDocs(
  urls: string[],
  options: DocBatchSyncOptions = {},
): Promise<{ processed: number; failed: number; results: DocSyncResult[] }> {
  const unique = [...new Set(urls.map((url) => url.trim()).filter((url) => url !== ""))];
  const results: DocSyncResult[] = [];
  if (unique.length === 0) return { processed: 0, failed: 0, results };
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const gapMs = options.requestGapMs ?? REQUEST_GAP_MS;
  const force = options.force === true;
  let token: string | null = options.token ?? null;
  let client: FeishuClient | null = null;
  let processed = 0;
  let failed = 0;
  let done = 0;
  const total = unique.length;
  const reportProgress = async () => {
    done++;
    if (!options.onProgress) return;
    try {
      await options.onProgress(done, total);
    } catch {
      // 进度上报是尽力而为，不影响文档同步结果。
    }
  };
  for (const url of unique) {
    try {
      const ref = parseFeishuDocUrl(url);
      if (!ref) {
        const error = "不支持的链接：只同步飞书 docx / wiki 文档";
        await recordDocFailure(url, error);
        failed++;
        results.push({ url, ok: false, error });
        await reportProgress();
        continue;
      }
      if (!token) token = await tenantToken({ fetch: doFetch });
      client ??= new FeishuClient(token, doFetch, gapMs, sleep);
      const outcome = await syncOneDoc(client, url, ref, force);
      processed++;
      results.push({ url, ok: true, ...(outcome.skippedBody ? { skippedBody: true } : {}) });
    } catch (error) {
      const text = message(error);
      failed++;
      await recordDocFailure(url, text).catch(() => {});
      results.push({ url, ok: false, error: text.slice(0, 500) });
    }
    await reportProgress();
  }
  return { processed, failed, results };
}
