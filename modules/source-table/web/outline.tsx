// 解读正文目录：从清洗后的 HTML 标题（h2–h6）生成目录项，并给标题补锚点 id，
// 供阅读页左侧目录跳转与滚动高亮；纯函数 + 无状态展示组件，SSR 与客户端共用。
export interface OutlineItem {
  id: string;
  level: number;
  text: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function buildOutline(html: string): { html: string; outline: OutlineItem[] } {
  const outline: OutlineItem[] = [];
  const out = html.replace(/<h([2-6])([^>]*)>([\s\S]*?)<\/h\1>/gi, (match, rawLevel: string, attrs: string, inner: string) => {
    const text = decodeEntities(inner.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (!text) return match;
    const id = `doc-section-${outline.length}`;
    outline.push({ id, level: Number(rawLevel), text });
    const cleaned = String(attrs).replace(/\s+id=("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    return `<h${rawLevel}${cleaned} id="${id}">${inner}</h${rawLevel}>`;
  });
  return { html: out, outline };
}

export function DocOutline({
  items,
  title,
  activeId,
  onJump,
}: {
  items: OutlineItem[];
  title: string;
  activeId: string;
  onJump: (id: string) => void;
}) {
  return (
    <aside aria-label="文档目录" className="hidden min-w-0 2xl:block 2xl:sticky 2xl:top-6 2xl:self-start">
      <div className="scrollbar-none max-h-[calc(100dvh-11rem)] overflow-y-auto pr-1">
        <p className="line-clamp-2 text-ui-label-lg font-semibold leading-snug text-accent" title={title}>{title}</p>
        <nav aria-label="章节目录" className="mt-3 border-l border-line-soft">
          {items.map((item) => {
            const depth = Math.max(0, Math.min(3, item.level - 3));
            const active = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onJump(item.id)}
                title={item.text}
                aria-current={active ? "location" : undefined}
                style={{ paddingLeft: 10 + depth * 12 }}
                className={`-ml-px block w-full truncate rounded-r-tile border-l-2 py-1 pr-2 text-left text-ui-caption-lg leading-snug transition-colors ${active ? "border-accent font-medium text-accent" : "border-transparent text-ink-3 hover:text-ink"}`}
              >
                {item.text}
              </button>
            );
          })}
        </nav>
      </div>
    </aside>
  );
}
