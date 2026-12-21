import { useEffect, useRef, useState } from "react";
import { Link, redirect, useLoaderData } from "react-router";
import { IconDoc, IconExternal } from "../../../apps/web/app/components/icons";
import type { Screen } from "../../../apps/web/app/components/shell/screens";
import { EmptyState } from "../../../apps/web/app/components/ui/Page";
import { ArticleBody } from "../../../apps/web/app/features/item/ArticleBody";
import { cachedPage, loadOr404, pageHeaders } from "../../../apps/web/app/lib/api.server";
import { pageMeta } from "../../../apps/web/app/lib/seo";
import type { InterpretationContent, SourceTableDetail, SourceTableField } from "../read.ts";
import { DetailHeader } from "./header.tsx";
import { DocOutline, buildOutline, type OutlineItem } from "./outline.tsx";
import {
  FieldRow,
  InterpretationBadge,
  LifecycleBadge,
  SyncBand,
  TagList,
  dateText,
  fmtInstant,
  interpretationHref,
  ownersText,
} from "./parts.tsx";

export const handle: Screen = { tab: "featured", name: "法规信源" };
export { pageHeaders as headers };

type DetailTab = "basic" | "regulation" | "business";

interface DetailLoaderData {
  data: SourceTableDetail;
  tab: DetailTab;
  interpretation: InterpretationContent | null;
  outline: OutlineItem[];
}

export async function loader({ params, request }: { params: { slug?: string }; request: Request }) {
  const url = new URL(request.url);
  const slug = params.slug ?? "";
  const data = await loadOr404<SourceTableDetail>(`/api/site/source-table/${encodeURIComponent(slug)}`, { signal: request.signal });
  if (data.slug !== slug) {
    const search = url.searchParams.toString();
    throw redirect(`/sources/${encodeURIComponent(data.slug)}${search ? `?${search}` : ""}`);
  }
  const tabParam = url.searchParams.get("tab");
  const tab: DetailTab = tabParam === "regulation" || tabParam === "business" ? tabParam : "basic";
  let interpretation: InterpretationContent | null = null;
  let outline: OutlineItem[] = [];
  if (tab !== "basic") {
    interpretation = await loadOr404<InterpretationContent>(
      `/api/site/source-table/${encodeURIComponent(data.slug)}/interpretation/${tab}`,
      { signal: request.signal },
    );
    if (interpretation.state === "ready" && interpretation.html) {
      const built = buildOutline(interpretation.html);
      interpretation = { ...interpretation, html: built.html };
      outline = built.outline;
    }
  }
  return cachedPage(60, { data, tab, interpretation, outline });
}

export function meta({ loaderData }: { loaderData?: DetailLoaderData }) {
  const row = loaderData?.data;
  const summary = row?.fields.find((field) => field.label === "核心摘要")?.value;
  return pageMeta({
    locale: "zh",
    title: row ? (row.code ? `${row.code} ${row.title}` : row.title) : "法规条目",
    description: (Array.isArray(summary) ? summary.join(" ") : summary)?.slice(0, 120) ?? "车载法规与测评规程台账",
    path: `/sources/${row?.slug ?? ""}`,
    noindex: true,
  });
}

const DATED = new Set(["实施日期", "发布日期", "征求意见截止", "报批稿截止", "修订日期"]);
const GROUP_ORDER: Array<{ group: SourceTableField["group"]; title: string }> = [
  { group: "内容", title: "摘要与影响" },
  { group: "日期", title: "关键日期" },
  { group: "范围", title: "适用范围" },
  { group: "分类", title: "分类与功能" },
  { group: "原文", title: "原文" },
];

function value(field: SourceTableField) {
  if (Array.isArray(field.value)) return field.value.length === 0 ? <span className="text-ink-4">—</span> : <TagList values={field.value} />;
  if (!field.value) return <span className="text-ink-4">—</span>;
  if (field.group === "原文") {
    return (
      <a href={field.value} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
        打开原文
        <IconExternal size={12} className="shrink-0" />
      </a>
    );
  }
  return <span className="whitespace-pre-line">{field.value}</span>;
}

function InterpretationLinks({ url, title }: { url: string | null; title: string | null }) {
  if (!url) return <span className="text-ink-4">—</span>;
  const label = title && title.trim() !== "" ? title.trim() : "打开飞书文档";
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`${label}（打开飞书原文）`}
      className="inline-flex max-w-full items-start gap-1 text-accent hover:underline"
    >
      <span className="min-w-0 break-words">{label}</span>
      <IconExternal size={12} className="mt-1 shrink-0" />
    </a>
  );
}

function ReadingInfoBar({
  state,
  owners,
  content,
  showLink,
}: {
  state: string | null;
  owners: string[];
  content: InterpretationContent | null;
  showLink: boolean;
}) {
  const ready = content?.state === "ready";
  return (
    <div className="rounded-tile border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-caption-lg text-ink-3">
          <InterpretationBadge state={state} showEmpty />
          <span>负责人：{ownersText(owners)}</span>
          {ready && content?.syncedAt ? <span className="num">内容同步于 {fmtInstant(content.syncedAt)}</span> : null}
        </div>
        {showLink && content?.sourceUrl ? (
          <a
            href={content.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 items-center rounded-control bg-accent px-3.5 text-ui-label text-accent-contrast transition-colors hover:bg-accent-ink"
          >
            打开飞书原文 ↗
          </a>
        ) : null}
      </div>
      {ready && content?.stale && content.syncedAt ? (
        <p className="mt-2 rounded-tile bg-amber-soft px-2.5 py-1.5 text-ui-caption-lg text-amber-ink">
          当前为 {fmtInstant(content.syncedAt)} 同步的版本，最新修订暂未同步。
        </p>
      ) : null}
    </div>
  );
}

export default function SourceTableDetailPage() {
  const { data, tab, interpretation, outline } = useLoaderData<DetailLoaderData>();
  const contentScroll = useRef<HTMLDivElement>(null);
  const reading = tab !== "basic";
  const [activeSection, setActiveSection] = useState(outline[0]?.id ?? "");

  useEffect(() => {
    setActiveSection(outline[0]?.id ?? "");
  }, [outline]);

  useEffect(() => {
    contentScroll.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [tab, data.slug]);

  // 滚动阅读区时同步左侧目录当前章节（头部收缩由 DetailHeader 监听同一个滚动容器）。
  useEffect(() => {
    if (!reading) return;
    const scroller = contentScroll.current;
    if (!scroller) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      if (outline.length === 0) return;
      const top = scroller.scrollTop;
      const line = top + 120;
      const base = scroller.getBoundingClientRect().top;
      let current = outline[0]!.id;
      for (const item of outline) {
        const el = scroller.querySelector<HTMLElement>(`#${item.id}`);
        if (!el) continue;
        const at = el.getBoundingClientRect().top - base + top;
        if (at <= line) current = item.id;
        else break;
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [reading, outline, tab, data.slug]);

  const jumpTo = (id: string) => {
    const scroller = contentScroll.current;
    const target = document.getElementById(id);
    if (!scroller || !target) return;
    const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 20;
    scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };

  const body = GROUP_ORDER.map(({ group, title }) => ({ title, fields: data.fields.filter((f) => f.group === group && !f.meta) })).filter((s) => s.fields.length > 0);
  const summary = data.fields.find((f) => f.label === "核心摘要");
  const impact = data.fields.find((f) => f.label === "影响评估");
  const dates = data.fields.filter((f) => DATED.has(f.label));
  const lifecycle = data.fields.find((f) => f.label === "生命周期阶段");
  const meta = data.fields.filter((f) => f.meta);
  const origin = data.fields.find((f) => f.label === "原文链接");
  const base = `/sources/${encodeURIComponent(data.slug)}`;
  const tabs = [
    { key: "basic", label: "基本信息", to: base },
    { key: "regulation", label: "法规解读", to: `${base}?tab=regulation` },
    { key: "business", label: "业务解读", to: `${base}?tab=business` },
  ];
  const otherKind = tab === "regulation" ? "business" : "regulation";
  const otherLabel = otherKind === "regulation" ? "法规解读" : "业务解读";
  const originUrl = typeof origin?.value === "string" ? origin.value : null;

  return (
    <article className="pb-2 lg:-mb-[4rem] lg:pb-0 lg:flex lg:h-[calc(100dvh-2rem)] lg:flex-col">
      <DetailHeader
        code={data.code}
        title={data.title}
        lifecycle={data.lifecycle}
        certType={data.certType}
        region={data.region}
        originUrl={originUrl}
        tabs={tabs}
        activeTab={tab}
        scrollRef={contentScroll}
        resetKey={`${data.slug}:${tab}`}
      />

      {tab === "basic" ? (
        <div ref={contentScroll} className="min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-4">
          <div className="pb-2">
          <section className="mt-6">
            <h2 className="text-ui-label font-semibold tracking-[0.04em] text-ink-4">摘要与影响</h2>
            <p className="mt-3 text-ui-body leading-[1.8] text-ink-2">{summary?.value ?? <span className="text-ink-4">—</span>}</p>
            {impact?.value ? (
              <div className="mt-4 border-l-2 border-accent pl-3">
                <p className="text-ui-caption tracking-[0.04em] text-ink-4">对我们意味着什么</p>
                <p className="mt-1 text-ui-body-sm leading-[1.75] text-ink-2">{impact.value}</p>
              </div>
            ) : null}
          </section>

          <section className="mt-7">
            <h2 className="text-ui-label font-semibold tracking-[0.04em] text-ink-4">关键日期</h2>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {dates.map((field) => (
                <div key={field.label} className="rounded-tile border border-line bg-surface px-3 py-2">
                  <dt className="text-ui-caption-md text-ink-4">{field.label}</dt>
                  <dd className="num mt-1 text-ui-label text-ink-2">{dateText(Array.isArray(field.value) ? null : field.value)}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-3 flex items-center gap-2 text-ui-caption-lg text-ink-3">
              <span className="text-ink-4">生命周期阶段</span>
              <LifecycleBadge value={lifecycle?.value as string | null} />
            </div>
          </section>

          {body
            .filter((section) => section.title !== "摘要与影响" && section.title !== "关键日期")
            .map((section) => (
              <section key={section.title} className="mt-7">
                <h2 className="text-ui-label font-semibold tracking-[0.04em] text-ink-4">{section.title}</h2>
                <dl className="mt-2">
                  {section.fields.map((field) => (
                    <FieldRow key={field.label} label={field.label}>{value(field)}</FieldRow>
                  ))}
                </dl>
              </section>
            ))}

          <section className="mt-7">
            <h2 className="text-ui-label font-semibold tracking-[0.04em] text-ink-4">法规解读</h2>
            <dl className="mt-2">
              <FieldRow label="法规解读状态"><InterpretationBadge state={data.regulationInterpretationState} showEmpty /></FieldRow>
              <FieldRow label="业务解读状态"><InterpretationBadge state={data.businessInterpretationState} showEmpty /></FieldRow>
              <FieldRow label="负责人">{ownersText(data.owners)}</FieldRow>
              <FieldRow label="法规解读">
                <InterpretationLinks url={data.regulationInterpretationUrl} title={data.interpretations.regulation.title} />
              </FieldRow>
              <FieldRow label="业务解读">
                <InterpretationLinks url={data.businessInterpretationUrl} title={data.interpretations.business.title} />
              </FieldRow>
            </dl>
          </section>

          <details className="mt-7 rounded-card border border-line bg-surface px-3 py-2">
            <summary className="cursor-pointer text-ui-caption-lg text-ink-3 marker:text-ink-4">元数据 · 信源与维护信息</summary>
            <div className="mt-2">
              {(["信源与印证", "维护记录"] as const).map((group) => {
                const rows = meta.filter((f) => f.metaGroup === group);
                if (rows.length === 0) return null;
                return (
                  <div key={group} className="mt-3 first:mt-1">
                    <h3 className="text-ui-caption text-ink-4">{group}</h3>
                    <dl className="mt-1">
                      {rows.map((field) => (
                        <FieldRow key={field.label} label={field.label}>{value(field)}</FieldRow>
                      ))}
                    </dl>
                  </div>
                );
              })}
              {data.extra.length > 0 && (
                <div className="mt-3">
                  <h3 className="text-ui-caption text-ink-4">其他字段</h3>
                  <dl className="mt-1">
                    {data.extra.map((field) => (
                      <FieldRow key={field.label} label={field.label}>{field.value}</FieldRow>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          </details>

          <SyncBand sync={data.sync} updatedAt={data.updatedOn} />
          </div>
        </div>
      ) : (
        <>
          <div ref={contentScroll} className="min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-4">
              <div className={`mx-auto grid w-full max-w-[var(--page-max-reading)] gap-6 pt-5 pb-3 lg:min-h-full side:grid-cols-[minmax(0,1fr)_280px] side:gap-10 ${outline.length > 0 ? "2xl:grid-cols-[200px_minmax(0,1fr)_280px]" : ""}`}>
                {outline.length > 0 && (
                  <DocOutline items={outline} title={interpretation?.title ?? data.title} activeId={activeSection} onJump={jumpTo} />
                )}
                <div className="flex min-w-0 flex-col">
                  <ReadingInfoBar state={tab === "regulation" ? data.regulationInterpretationState : data.businessInterpretationState} owners={data.owners} content={interpretation} showLink />
                  {interpretation?.state === "ready" && interpretation.html ? (
                    <div className="mt-6 w-full">
                      <div className="mx-auto w-full max-w-[760px]">
                        <ArticleBody html={interpretation.html} bodyKey={`${data.slug}:${tab}:${interpretation.syncedAt ?? ""}`} />
                      </div>
                    </div>
                  ) : interpretation?.state === "unavailable" || interpretation === null ? (
                    <div className="mt-6 card flex min-h-[260px] flex-1 items-center justify-center">
                      <EmptyState
                        icon={<IconDoc size={22} />}
                        title="暂时无法在站内打开这份文档"
                        action={interpretation?.sourceUrl ? (
                          <a
                            href={interpretation.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-9 items-center gap-1.5 rounded-control bg-accent px-3.5 text-ui-label text-accent-contrast transition-colors hover:bg-accent-ink"
                          >
                            打开飞书原文
                            <IconExternal size={13} />
                          </a>
                        ) : undefined}
                      >
                        这份文档暂时没有可用的站内快照，可以前往飞书查看原文。
                      </EmptyState>
                    </div>
                  ) : (
                    <div className="mt-6 card flex min-h-[260px] flex-1 items-center justify-center">
                      <EmptyState icon={<IconDoc size={22} />} title={tab === "regulation" ? "暂无法规解读" : "暂无业务解读"}>
                        {tab === "regulation" ? "这条法规还没有提供法规解读链接。" : "这条法规还没有提供业务解读链接。"}
                      </EmptyState>
                    </div>
                  )}
                </div>

                <aside className="min-w-0 space-y-4 side:sticky side:top-6 side:self-start">
                  <section className="rounded-card border border-line bg-surface p-4">
                    <h2 className="text-ui-label font-semibold text-ink">当前法规</h2>
                    <dl className="mt-3 space-y-2.5 text-ui-caption-lg">
                      <div>
                        <dt className="text-ink-4">法规编号</dt>
                        <dd className="num mt-0.5 text-ink-2">{data.code ?? "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-4">生命周期</dt>
                        <dd className="mt-0.5"><LifecycleBadge value={data.lifecycle} /></dd>
                      </div>
                      <div>
                        <dt className="text-ink-4">地区</dt>
                        <dd className="mt-0.5 text-ink-2">{data.region ?? "—"}</dd>
                      </div>
                      <div>
                        <dt className="text-ink-4">实施日期</dt>
                        <dd className="num mt-0.5 text-ink-2">{dateText(data.effectiveOn)}</dd>
                      </div>
                    </dl>
                  </section>

                  <section className="rounded-card border border-line bg-surface p-4">
                    <h2 className="text-ui-label font-semibold text-ink">另一份解读</h2>
                    <Link to={interpretationHref(data.slug, otherKind)} className="mt-2 inline-flex min-h-9 items-center text-ui-caption-lg text-accent hover:underline">
                      查看{otherLabel} →
                    </Link>
                  </section>

                  {interpretation && interpretation.comments.length > 0 && (
                    <section className="rounded-card border border-line bg-surface p-4">
                      <h2 className="text-ui-label font-semibold text-ink">
                        文档评论 <span className="num font-normal text-ink-4">{interpretation.comments.length}</span>
                      </h2>
                      <ul className="mt-3 max-h-[320px] space-y-3 overflow-y-auto pr-1">
                        {interpretation.comments.map((comment) => (
                          <li key={comment.id} className="border-b border-line-soft pb-2.5 text-ui-caption-lg last:border-b-0 last:pb-0">
                            {comment.quote ? (
                              <blockquote className="line-clamp-2 border-l-2 border-line-strong pl-1.5 text-ink-4">{comment.quote}</blockquote>
                            ) : null}
                            <p className="mt-1.5 whitespace-pre-line text-ink-2">{comment.content}</p>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </aside>
              </div>
            </div>
          <div className="mx-auto w-full max-w-[var(--page-max-reading)] shrink-0">
            <SyncBand sync={data.sync} updatedAt={data.updatedOn} />
          </div>
        </>
      )}
    </article>
  );
}
