import { useEffect, useRef, useState } from "react";
import { Link, useLoaderData, useNavigate, useNavigation, useSearchParams } from "react-router";
import {
  IconCheck, IconChevronDown, IconChevronLeft, IconChevronRight, IconClose, IconFilter, IconInfo, IconSearch,
} from "../../../apps/web/app/components/icons";
import type { Screen } from "../../../apps/web/app/components/shell/screens";
import { Select } from "../../../apps/web/app/components/ui/Controls";
import { EmptyState } from "../../../apps/web/app/components/ui/Page";
import { PillTabs } from "../../../apps/web/app/components/ui/Tabs";
import { cachedPage, loadOr404, pageHeaders } from "../../../apps/web/app/lib/api.server";
import { pageMeta } from "../../../apps/web/app/lib/seo";
import { GROUP_KEYS, GROUP_LABELS, type SourceGroupKey } from "../groups.ts";
import type { Facets, ListResult } from "../read.ts";
import { InterpretationStatusIcon, LifecycleBadge, SyncBand, TagList, itemTitleHref } from "./parts.tsx";

export const handle: Screen = { tab: "featured", name: "法规信源" };
export { pageHeaders as headers };

const ADVANCED_FILTERS: Array<{ key: string; label: string; facet: keyof Facets }> = [
  { key: "lifecycle", label: "生命周期", facet: "lifecycle" },
  { key: "cert", label: "认证类型", facet: "certType" },
  { key: "business", label: "业务分类", facet: "businessCategory" },
  { key: "archived", label: "原文入库", facet: "archived" },
];

const SORTS: Array<{ key: string; label: string }> = [
  { key: "updated", label: "最近更新" },
  { key: "published", label: "发布日期" },
  { key: "effective", label: "实施日期（近的在前）" },
  { key: "effectiveAsc", label: "实施日期（远的在前）" },
];

const SIZES = [15, 30, 50];
// The server's default (read.ts DEFAULT_PAGE_SIZE): leaving it out of the URL keeps links short.
const DEFAULT_SIZE = 30;
const DEFAULT_GROUP: SourceGroupKey = "incabin";
const DEFAULT_VEHICLE = "乘用车";
const DEFAULT_MARKET = "cn";
const DEFAULT_VEHICLES = [DEFAULT_VEHICLE];
const DEFAULT_MARKETS = [DEFAULT_MARKET];
const ALL_VALUE = "all";

const VEHICLE_OPTIONS = [
  { value: "乘用车", label: "乘用车" },
  { value: "商用车", label: "商用车" },
];
const MARKET_OPTIONS = [
  { value: "cn", label: "中国" },
  { value: "overseas", label: "海外" },
];
const VEHICLE_VALUES = VEHICLE_OPTIONS.map((option) => option.value);
const MARKET_VALUES = MARKET_OPTIONS.map((option) => option.value);
const MARKET_LABELS: Record<string, string> = { cn: "中国", overseas: "海外" };
// 「暂未解读」不再作为页面选项；接口仍接受 interpretation=none，旧地址在页面层归一为「全部」。
const INTERPRETATION_OPTIONS = [
  { value: "", label: "全部" },
  { value: "ai", label: "AI解读" },
  { value: "human", label: "人工解读" },
];
const INTERPRETATION_LABELS: Record<string, string> = { ai: "AI解读", human: "人工解读" };

// Filter chips are compact (28px on desktop, 44px on touch) so all three groups share one line.
const CHIP = "inline-flex h-7 shrink-0 select-none items-center gap-1 whitespace-nowrap rounded-full border pl-1.5 pr-2.5 text-ui-caption-lg font-medium transition-colors press touch:h-11";
const CHIP_ON = "border-accent/35 bg-accent-soft text-accent";
const CHIP_OFF = "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink";
const FOCUS_RING = "peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2";

// Table cells share one surface and one hover fill; the header stays opaque while rows scroll under it.
const TD = "border-b border-line-soft bg-surface px-3 py-2 align-middle transition-colors group-hover:bg-bg-sunk";
const TH = "sticky top-0 z-20 border-b border-line bg-surface px-3 py-2.5 text-left text-ui-caption font-medium text-ink-3";

interface EffectiveFilters {
  group: SourceGroupKey;
  vehicle: string[];
  market: string[];
  interpretation: string;
}

/** 多选筛选：缺省取默认；all 或空值表示不限；其余按选项顺序过滤非法值，全非法回退默认。 */
function parseMultiFilter(
  searchParams: URLSearchParams,
  key: string,
  allowedValues: readonly string[],
  fallback: readonly string[],
): string[] {
  if (!searchParams.has(key)) return [...fallback];
  const raw = searchParams.getAll(key);
  if (raw.some((value) => value === ALL_VALUE || value === "")) return [];
  const selected = allowedValues.filter((value) => raw.includes(value));
  return selected.length > 0 ? selected : [...fallback];
}

function sameValues(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function effectiveFilters(searchParams: URLSearchParams): EffectiveFilters {
  const group = searchParams.get("group");
  const interpretation = searchParams.get("interpretation");
  return {
    group: group && (GROUP_KEYS as string[]).includes(group) ? (group as SourceGroupKey) : DEFAULT_GROUP,
    vehicle: parseMultiFilter(searchParams, "vehicle", VEHICLE_VALUES, DEFAULT_VEHICLES),
    market: parseMultiFilter(searchParams, "market", MARKET_VALUES, DEFAULT_MARKETS),
    interpretation: interpretation === "ai" || interpretation === "human" ? interpretation : "",
  };
}

/** URL 可省略默认值；发给 API 的查询显式带上默认的 InCabin / 乘用车 / 中国与保留的高级筛选。 */
function apiQueryString(searchParams: URLSearchParams): string {
  const filters = effectiveFilters(searchParams);
  const qs = new URLSearchParams();
  qs.set("group", filters.group);
  for (const value of filters.vehicle) qs.append("vehicle", value);
  for (const value of filters.market) qs.append("market", value);
  if (filters.interpretation) qs.set("interpretation", filters.interpretation);
  const q = searchParams.get("q");
  if (q) qs.set("q", q);
  for (const { key } of ADVANCED_FILTERS) for (const value of searchParams.getAll(key)) qs.append(key, value);
  for (const key of ["sort", "page", "size"]) {
    const value = searchParams.get(key);
    if (value) qs.set(key, value);
  }
  return "?" + qs.toString();
}

export async function loader({ request }: { request: Request }) {
  const searchParams = new URL(request.url).searchParams;
  const data = await loadOr404<ListResult>(`/api/site/source-table${apiQueryString(searchParams)}`, { signal: request.signal });
  return cachedPage(60, { data });
}

export function meta() {
  return pageMeta({
    locale: "zh",
    title: "法规信源",
    description: "车载法规与测评规程台账：按业务分组、车型分类、地区与解读状态查全部法规，含实施日期、影响评估与官方原文。",
    path: "/sources",
  });
}

/**
 * Six columns without sideways scrolling at 1280. The three metadata columns stay fixed (342px);
 * the remaining width is split 36/32/32 between 法规 and the two 解读 columns (browser scales the
 * percentage weights against what is left after the fixed columns), so extra width on wide screens
 * goes to the document names instead of piling up as blank space in the 法规 column.
 */
function Columns() {
  return (
    <colgroup>
      <col className="w-[28.7%]" />
      <col className="w-[25.5%]" />
      <col className="w-[25.5%]" />
      <col className="w-[88px]" />
      <col className="w-[104px]" />
      <col className="w-[150px]" />
    </colgroup>
  );
}

/** Closes a popover when the pointer lands outside it or Escape is pressed. */
function useDismiss(ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  });
}

/** A quiet page link: the current one is ink with a wine underline, never a filled dark circle. */
function PageLink({
  to, children, current, label,
}: {
  to: string;
  children: React.ReactNode;
  current?: boolean;
  label?: string;
}) {
  return (
    <Link
      to={to}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      className={`inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-ui-caption transition-colors touch:h-11 touch:min-w-11 ${
        current
          ? "font-semibold text-ink underline decoration-accent decoration-2 underline-offset-[4px]"
          : "text-ink-3 hover:bg-bg-sunk hover:text-ink"
      }`}
    >
      {children}
    </Link>
  );
}

const PAGE_ARROW = "inline-flex h-7 items-center gap-0.5 rounded-full px-2 text-ui-caption text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink touch:h-11";

/** AI解读的补充说明：不占常驻文案，悬停/聚焦/点击打开，不误切单选；位于整个「解读状态」组之后。 */
function AiHelp() {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const id = "ai-interpretation-help";

  const show = () => {
    const rect = button.current?.getBoundingClientRect();
    if (rect) {
      const width = 280;
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + 6 });
    }
    setOpen(true);
  };
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onScrollOrResize = () => close();
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open]);

  return (
    <span ref={wrap} className="relative inline-flex shrink-0 items-center">
      <button
        ref={button}
        type="button"
        aria-label="AI解读说明"
        aria-expanded={open}
        aria-controls={id}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && document.activeElement !== button.current) close();
        }}
        onFocus={show}
        onBlur={(event) => {
          if (!wrap.current?.contains(event.relatedTarget as Node)) close();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          show();
        }}
        className="inline-flex size-7 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-well hover:text-ink touch:size-11"
      >
        <IconInfo size={15} />
      </button>
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        style={open && position ? { position: "fixed", left: position.left, top: position.top, width: 280 } : undefined}
        className="pointer-events-none z-50 rounded-tile border border-line bg-surface p-2.5 text-left text-ui-caption-lg leading-relaxed text-ink-2 shadow-lg"
      >
        法规与业务解读分别记录状态；筛选项命中任一侧处于该状态的记录。包含 AI 解读 · 待审核 与 AI 解读 · 已审核 两类记录，以行内角标区分。
      </span>
    </span>
  );
}

/** The check circle shared by the radio chips and the advanced filter checkboxes. */
function ChipMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border transition-colors ${on ? "border-accent bg-accent text-accent-contrast" : "border-line-strong"}`}
    >
      {on && <IconCheck size={10} strokeWidth={3} className="anim-swap-in" />}
    </span>
  );
}

/** 组内单选：标签紧跟选项、组内可换行；原生 radio 承载语义，改变立即导航。 */
function RadioChipRow({
  label,
  name,
  checkedValue,
  options,
  onChange,
  withHelp = false,
}: {
  label: string;
  name: string;
  checkedValue: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  withHelp?: boolean;
}) {
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      <div role="radiogroup" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="shrink-0 whitespace-nowrap text-ui-caption text-ink-4">{label}</span>
        {options.map((option) => {
          const on = checkedValue === option.value;
          return (
            <label key={option.value} className="relative inline-flex shrink-0 cursor-pointer items-center">
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={on}
                onChange={() => onChange(option.value)}
                className="peer sr-only"
              />
              <span className={`${CHIP} ${FOCUS_RING} peer-focus-visible:ring-offset-bg ${on ? CHIP_ON : CHIP_OFF}`}>
                <ChipMark on={on} />
                {option.label}
              </span>
            </label>
          );
        })}
      </div>
      {withHelp && <AiHelp />}
    </div>
  );
}

/** 组内多选：原生 checkbox 承载语义，标签点击切换后立即导航。 */
function CheckChipRow({
  label,
  name,
  checkedValues,
  options,
  onToggle,
}: {
  label: string;
  name: string;
  checkedValues: string[];
  options: Array<{ value: string; label: string }>;
  onToggle: (value: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      <span className="shrink-0 whitespace-nowrap text-ui-caption text-ink-4">{label}</span>
      {options.map((option) => {
        const on = checkedValues.includes(option.value);
        return (
          <label key={option.value} className="relative inline-flex shrink-0 cursor-pointer items-center">
            <input
              type="checkbox"
              name={name}
              value={option.value}
              checked={on}
              onChange={() => onToggle(option.value)}
              className="peer sr-only"
            />
            <span className={`${CHIP} ${FOCUS_RING} peer-focus-visible:ring-offset-bg ${on ? CHIP_ON : CHIP_OFF}`}>
              <ChipMark on={on} />
              {option.label}
            </span>
          </label>
        );
      })}
    </div>
  );
}

/** 高级筛选里可多选的胶囊；面板关闭再打开时由外层的 key 重置为 URL 当前值。 */
function CheckChip({ name, value, defaultChecked, children }: { name: string; value: string; defaultChecked: boolean; children: React.ReactNode }) {
  const [on, setOn] = useState(defaultChecked);
  return (
    <label className="relative inline-flex shrink-0 cursor-pointer items-center">
      <input
        type="checkbox"
        name={name}
        value={value}
        checked={on}
        onChange={(event) => setOn(event.target.checked)}
        className="peer sr-only"
      />
      <span className={`${CHIP} ${FOCUS_RING} peer-focus-visible:ring-offset-surface ${on ? CHIP_ON : CHIP_OFF}`}>
        <ChipMark on={on} />
        {children}
      </span>
    </label>
  );
}

const INTERPRETATION_COLUMN = { regulation: "法规解读", business: "业务解读" } as const;
const DOC_TITLE_FALLBACK = "打开飞书文档";

interface InterpretationDoc {
  url: string;
  title: string;
}

/**
 * 解读列的值：显示飞书文档名并直接跳转飞书原文；状态由紧贴文档名末尾的小图标表示
 * （仅 AI解读 / 人工审核 / 人工解读 三种已定义状态，未解读/空/未知值不显示图标）。
 */
function interpretationDoc(item: ListResult["items"][number], kind: "regulation" | "business"): InterpretationDoc | null {
  const url = kind === "regulation" ? item.regulationInterpretationUrl : item.businessInterpretationUrl;
  if (!url) return null;
  const rawTitle = kind === "regulation" ? item.regulationInterpretationTitle : item.businessInterpretationTitle;
  const title = rawTitle && rawTitle.trim() !== "" ? rawTitle.trim() : DOC_TITLE_FALLBACK;
  return { url, title };
}

const DOC_LINK = "min-w-0 truncate rounded-tile transition-colors hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface";

/** 桌面表格的解读单元格：文档名链接与状态图标同一行，图标紧跟文字末尾；长名称截断不挤掉图标。 */
function InterpretationCell({ item, kind }: { item: ListResult["items"][number]; kind: "regulation" | "business" }) {
  const doc = interpretationDoc(item, kind);
  if (!doc) return <span className="text-ink-4">—</span>;
  const state = kind === "regulation" ? item.regulationInterpretationState : item.businessInterpretationState;
  const context = `${INTERPRETATION_COLUMN[kind]}：${doc.title}（打开飞书原文）`;
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-ui-label text-ink-2">
      <a href={doc.url} target="_blank" rel="noopener noreferrer" title={context} aria-label={context} className={DOC_LINK}>
        {doc.title}
      </a>
      <InterpretationStatusIcon state={state} />
    </div>
  );
}

/** 窄屏卡片里的解读入口：标签左置，文档名与状态图标同行靠右；无文档保持「—」。 */
function CardInterpretation({ item, kind, label }: { item: ListResult["items"][number]; kind: "regulation" | "business"; label: string }) {
  const doc = interpretationDoc(item, kind);
  const state = kind === "regulation" ? item.regulationInterpretationState : item.businessInterpretationState;
  return (
    <div className="flex min-h-10 items-center justify-between gap-3">
      <span className="shrink-0 text-ui-caption-lg text-ink-4">{label}</span>
      {doc ? (
        <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-ui-label text-ink-2">
          <a
            href={doc.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`${label}：${doc.title}（打开飞书原文）`}
            aria-label={`${label}：${doc.title}（打开飞书原文）`}
            className={DOC_LINK}
          >
            {doc.title}
          </a>
          <InterpretationStatusIcon state={state} />
        </span>
      ) : (
        <span className="text-ink-4">—</span>
      )}
    </div>
  );
}

export default function SourceTablePage() {
  const { data } = useLoaderData<{ data: ListResult }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const busy = navigation.state === "loading";
  const filters = effectiveFilters(searchParams);
  const advanced = useRef<HTMLDetailsElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [scrollState, setScrollState] = useState({ bottom: false, track: 0, thumbHeight: 0, thumbTop: 0 });
  useDismiss(advanced, () => {
    if (advanced.current?.open) advanced.current.open = false;
  });

  const q = searchParams.get("q") ?? "";
  const sort = searchParams.get("sort") ?? "updated";
  const activeAdvanced = ADVANCED_FILTERS.flatMap(({ key, label }) =>
    searchParams.getAll(key).map((value) => ({ key, label, value })),
  );
  const hasAdvanced = activeAdvanced.length > 0;
  const nonDefaultFilterCount =
    (!sameValues(filters.vehicle, DEFAULT_VEHICLES) ? 1 : 0) +
    (!sameValues(filters.market, DEFAULT_MARKETS) ? 1 : 0) +
    (filters.interpretation !== "" ? 1 : 0);
  const nonDefault =
    filters.group !== DEFAULT_GROUP ||
    nonDefaultFilterCount > 0 ||
    hasAdvanced ||
    q !== "";

  const hrefWith = (mutate: (sp: URLSearchParams) => void) => {
    const sp = new URLSearchParams(searchParams);
    mutate(sp);
    sp.delete("page");
    const interpretation = sp.get("interpretation");
    if (interpretation !== "ai" && interpretation !== "human") sp.delete("interpretation");
    const s = sp.toString();
    return s ? `/sources?${s}` : "/sources";
  };
  const navigateWith = (mutate: (sp: URLSearchParams) => void) => navigate(hrefWith(mutate));
  const toggleMulti = (key: "vehicle" | "market", current: string[], value: string, options: readonly string[], fallback: readonly string[]) => {
    const selected = new Set(current);
    if (selected.has(value)) selected.delete(value);
    else selected.add(value);
    const next = options.filter((option) => selected.has(option));
    navigateWith((sp) => {
      sp.delete(key);
      if (next.length === 0) sp.set(key, ALL_VALUE);
      else if (!sameValues(next, fallback)) for (const item of next) sp.append(key, item);
    });
  };
  const resetHref = (() => {
    const sp = new URLSearchParams();
    if (searchParams.get("sort")) sp.set("sort", searchParams.get("sort")!);
    if (searchParams.get("size")) sp.set("size", searchParams.get("size")!);
    const s = sp.toString();
    return s ? `/sources?${s}` : "/sources";
  })();
  const allHref = hrefWith((sp) => sp.set("group", "all"));
  const pageHref = (page: number) => {
    const sp = new URLSearchParams(searchParams);
    if (page <= 1) sp.delete("page");
    else sp.set("page", String(page));
    const interpretation = sp.get("interpretation");
    if (interpretation !== "ai" && interpretation !== "human") sp.delete("interpretation");
    const s = sp.toString();
    return s ? `/sources?${s}` : "/sources";
  };
  const pages = [...new Set([1, data.pageCount, data.page - 1, data.page, data.page + 1])]
    .filter((p) => p >= 1 && p <= data.pageCount)
    .sort((a, b) => a - b);

  // The results scroll in their own box: a new page or filter starts at its first row.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [searchParams]);
  // Track the overlay scrollbar thumb and the bottom fade without reserving a native gutter,
  // so row hairlines and the sticky header reach the card's right border with no gap.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const sync = () => {
      const max = Math.max(0, box.scrollHeight - box.clientHeight);
      const track = Math.max(0, box.clientHeight - 8);
      const thumbHeight = max > 4 ? Math.min(track, Math.max(24, Math.round((box.clientHeight / box.scrollHeight) * track))) : 0;
      const thumbTop = max > 4 && track > thumbHeight ? Math.round((box.scrollTop / max) * (track - thumbHeight)) : 0;
      setScrollState({ bottom: max - box.scrollTop > 4, track: max > 4 ? track : 0, thumbHeight, thumbTop });
    };
    sync();
    box.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => {
      box.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [data.items.length, data.page, data.pageSize, data.total]);

  const groupItems = GROUP_KEYS.map((key) => ({ key, label: GROUP_LABELS[key], to: hrefWith((sp) => {
    sp.delete("group");
    if (key !== DEFAULT_GROUP) sp.set("group", key);
  }) }));

  const scopeText = [
    filters.group === "all" ? "ALL" : GROUP_LABELS[filters.group],
    filters.vehicle.length > 0 ? filters.vehicle.join("、") : "车型：不限",
    filters.market.length > 0 ? filters.market.map((value) => MARKET_LABELS[value] ?? value).join("、") : "地区：不限",
    ...(filters.interpretation ? [INTERPRETATION_LABELS[filters.interpretation] ?? filters.interpretation] : []),
    ...(q ? [`搜索「${q}」`] : []),
    ...activeAdvanced.map((item) => `${item.label}：${item.value}`),
  ].join(" · ");
  const wholeTableEmpty = data.sync.rows === 0;

  return (
    <div className="pb-6 xl:-mb-[4rem] xl:flex xl:h-[calc(100dvh-2rem)] xl:flex-col xl:pb-0">
      <div className="shrink-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">法规信源</h1>
            <p className="mt-1 hidden text-ui-body-sm text-ink-4 sm:block">车载法规与测评规程台账：谁在管哪些法规、管到哪一步。</p>
          </div>
          <p className="num shrink-0 text-ui-caption-lg text-ink-4">
            符合 <span className="text-ink-2">{data.total}</span> 条 / 全表 {data.sync.rows} 条
          </p>
        </div>

        <div className="mt-4">
          <PillTabs items={groupItems} active={filters.group} layoutId="source-group" label="业务分组" size="md" />
        </div>

        <form method="get" action="/sources" className="mt-3">
          {filters.group !== DEFAULT_GROUP && <input type="hidden" name="group" value={filters.group} />}
          {filters.vehicle.length === 0 && <input type="hidden" name="vehicle" value={ALL_VALUE} />}
          {filters.market.length === 0 && <input type="hidden" name="market" value={ALL_VALUE} />}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4 transition-colors" />
                <input
                  key={q}
                  type="search"
                  name="q"
                  defaultValue={q}
                  placeholder="搜索法规编号、名称、发布机构…"
                  enterKeyHint="search"
                  autoComplete="off"
                  className="h-11 w-full rounded-full bg-well pl-9 pr-10 text-ui-body-lg text-ink outline-none ring-1 ring-inset ring-line-soft transition-[background-color,box-shadow] placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent lg:h-8 lg:pl-8 lg:pr-8 lg:text-ui-label touch:h-11 [&::-webkit-search-cancel-button]:hidden"
                />
                {q !== "" && (
                  <Link
                    to={hrefWith((sp) => sp.delete("q"))}
                    aria-label="清空搜索"
                    className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center text-ink-4 hover:text-ink lg:right-0.5 lg:size-7 touch:size-11"
                  >
                    <span className="grid size-6 place-items-center rounded-full transition-colors hover:bg-bg-sunk">
                      <IconClose size={13} />
                    </span>
                  </Link>
                )}
              </div>
              <button
                type="submit"
                className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-accent px-4 text-ui-label font-medium text-accent-contrast transition-colors hover:bg-accent-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:h-8 lg:px-3.5 touch:h-11"
              >
                <IconSearch size={15} />
                搜索
              </button>
            </div>
            <Select
              aria-label="排序"
              name="sort"
              value={sort}
              onChange={(event) => {
                const value = event.target.value;
                navigateWith((sp) => sp.set("sort", value));
              }}
              className="w-36 shrink-0 lg:w-48"
            >
              {SORTS.map((one) => <option key={one.key} value={one.key}>{one.label}</option>)}
            </Select>
            <button
              type="button"
              aria-expanded={filtersOpen}
              aria-controls="source-filters"
              onClick={() => setFiltersOpen((was) => !was)}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 text-ui-label font-medium text-ink-2 transition-colors hover:border-ink-4 xl:hidden"
            >
              <IconFilter size={15} />
              筛选{nonDefaultFilterCount > 0 ? ` · ${nonDefaultFilterCount}` : ""}
              <IconChevronDown size={13} className={`transition-transform duration-150 ${filtersOpen ? "rotate-180" : ""}`} />
            </button>
          </div>

          <div
            id="source-filters"
            className={`${filtersOpen ? "mt-3 flex" : "hidden"} flex-wrap items-center gap-x-5 gap-y-2 xl:mt-3 xl:flex`}
          >
            <CheckChipRow
              label="车型分类"
              name="vehicle"
              checkedValues={filters.vehicle}
              options={VEHICLE_OPTIONS}
              onToggle={(value) => toggleMulti("vehicle", filters.vehicle, value, VEHICLE_VALUES, DEFAULT_VEHICLES)}
            />
            <CheckChipRow
              label="地区"
              name="market"
              checkedValues={filters.market}
              options={MARKET_OPTIONS}
              onToggle={(value) => toggleMulti("market", filters.market, value, MARKET_VALUES, DEFAULT_MARKETS)}
            />
            <RadioChipRow
              label="解读状态"
              name="interpretation"
              checkedValue={filters.interpretation}
              options={INTERPRETATION_OPTIONS}
              withHelp
              onChange={(value) => navigateWith((sp) => {
                sp.delete("interpretation");
                if (value) sp.set("interpretation", value);
              })}
            />
            <details ref={advanced} className="relative shrink-0">
              <summary className="inline-flex h-7 cursor-pointer list-none select-none items-center gap-1 rounded-full px-2 text-ui-caption-lg font-medium text-ink-3 transition-colors hover:bg-well hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent touch:h-11 [&::-webkit-details-marker]:hidden">
                <IconFilter size={14} />
                高级筛选
                {hasAdvanced && <span className="num rounded-full bg-accent px-1.5 text-ui-caption-sm text-accent-contrast">{activeAdvanced.length}</span>}
              </summary>
              <div key={searchParams.toString()} className="absolute left-0 z-30 mt-2 max-h-[70vh] w-[320px] overflow-auto rounded-panel border border-line bg-surface p-3 shadow-xl xl:left-auto xl:right-0">
                {ADVANCED_FILTERS.map(({ key, label, facet }) => {
                  const options = data.facets[facet];
                  if (options.length === 0) return null;
                  return (
                    <fieldset key={key} className="mb-3 last:mb-0">
                      <legend className="mb-1.5 text-ui-caption text-ink-4">{label}</legend>
                      <div className="flex flex-wrap gap-1.5">
                        {options.map((option) => (
                          <CheckChip key={option.value} name={key} value={option.value} defaultChecked={searchParams.getAll(key).includes(option.value)}>
                            {option.value}
                          </CheckChip>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
                <div className="flex items-center justify-end gap-2 border-t border-line-soft pt-2.5">
                  <button type="submit" className="h-8 rounded-full bg-accent px-3.5 text-ui-caption-lg font-medium text-accent-contrast">查看结果</button>
                </div>
              </div>
            </details>
          </div>
          {searchParams.get("size") && <input type="hidden" name="size" value={searchParams.get("size") as string} />}
        </form>

        {nonDefault && data.total > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-caption">
            <span className="text-ink-4">已选</span>
            {q !== "" && (
              <Link
                to={hrefWith((sp) => sp.delete("q"))}
                className="inline-flex items-center gap-1 rounded-full bg-well px-2 py-0.5 text-ui-caption-lg text-ink-2 ring-1 ring-inset ring-line-soft transition-colors hover:text-accent hover:ring-accent"
              >
                搜索：{q}
                <span aria-hidden className="text-ink-4">×</span>
              </Link>
            )}
            {activeAdvanced.map((chip) => (
              <Link
                key={chip.key + chip.value}
                to={hrefWith((sp) => {
                  const rest = sp.getAll(chip.key).filter((v) => v !== chip.value);
                  sp.delete(chip.key);
                  for (const value of rest) sp.append(chip.key, value);
                })}
                className="inline-flex items-center gap-1 rounded-full bg-well px-2 py-0.5 text-ui-caption-lg text-ink-2 ring-1 ring-inset ring-line-soft transition-colors hover:text-accent hover:ring-accent"
              >
                {chip.value}
                <span aria-hidden className="text-ink-4">×</span>
              </Link>
            ))}
            <Link to={resetHref} className="text-ui-label text-accent hover:underline">重置筛选</Link>
          </div>
        )}
      </div>

      <div className="xl:flex xl:min-h-0 xl:flex-1 xl:flex-col">
        <div className="relative xl:flex xl:min-h-0 xl:flex-1 xl:flex-col">
          {data.total === 0 ? (
            <div className="mt-6 card">
              <EmptyState
                title={wholeTableEmpty ? "还没有同步到法规" : "当前条件下没有符合条件的法规"}
                action={
                  wholeTableEmpty ? undefined : (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {filters.group !== "all" && (
                        <Link
                          to={allHref}
                          className="inline-flex h-9 items-center rounded-full bg-accent px-3.5 text-ui-label text-accent-contrast transition-colors hover:bg-accent-ink"
                        >
                          在 ALL 中查看
                        </Link>
                      )}
                      <Link
                        to={resetHref}
                        className="inline-flex h-9 items-center rounded-full border border-line-strong px-3.5 text-ui-label text-ink-2 transition-colors hover:border-accent hover:text-accent"
                      >
                        重置筛选
                      </Link>
                    </div>
                  )
                }
              >
                {wholeTableEmpty
                  ? "数据从飞书「信源表_v2.0」同步过来，同步完成后这里会自动出现。"
                  : `当前范围：${scopeText}。`}
              </EmptyState>
            </div>
          ) : (
            <>
              <div className="card relative mt-4 hidden min-h-0 flex-1 overflow-hidden xl:flex xl:flex-col">
                <div
                  ref={scroller}
                  tabIndex={0}
                  role="region"
                  aria-label="法规信源列表，可纵向滚动"
                  aria-busy={busy}
                  className={`scrollbar-none min-h-0 flex-1 overflow-auto overscroll-contain transition-opacity duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${busy ? "opacity-60" : ""}`}
                >
                  <table className="w-full min-w-[940px] table-fixed border-separate border-spacing-0 text-left">
                    <Columns />
                    <thead>
                      <tr>
                        <th scope="col" className={TH}>法规</th>
                        <th scope="col" className={TH}>法规解读</th>
                        <th scope="col" className={TH}>业务解读</th>
                        <th scope="col" className={TH}>地区</th>
                        <th scope="col" className={TH}>生命周期</th>
                        <th scope="col" className={TH}>业务分类</th>
                      </tr>
                    </thead>
                    <tbody className="[&>tr:last-child>td]:border-b-0">
                      {data.items.map((item) => (
                        <tr key={item.slug} className="group">
                          <td className={TD}>
                            <Link to={itemTitleHref(item)} className="group/title block min-w-0">
                              <span className="num block text-ui-caption-md leading-none text-ink-4">{item.code ?? "—"}</span>
                              <span className="mt-1.5 line-clamp-2 block text-ui-body-sm font-medium leading-snug text-ink transition-colors group-hover/title:text-accent">
                                {item.title}
                              </span>
                            </Link>
                          </td>
                          <td className={TD}><InterpretationCell item={item} kind="regulation" /></td>
                          <td className={TD}><InterpretationCell item={item} kind="business" /></td>
                          <td className={TD}>
                            <span className="block truncate text-ui-label text-ink-2" title={item.region ?? ""}>{item.region ?? "—"}</span>
                          </td>
                          <td className={TD}><LifecycleBadge value={item.lifecycle} /></td>
                          <td className={TD}>
                            <TagList values={item.businessCategories.slice(0, 2)} extra={item.businessCategories.length - 2} tone="soft" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {scrollState.track > 0 && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute right-1 top-1 z-30 hidden w-1.5 rounded-full xl:block"
                    style={{ height: scrollState.track }}
                  >
                    <div
                      className="w-full rounded-full bg-line-strong/90"
                      style={{ height: scrollState.thumbHeight, transform: `translateY(${scrollState.thumbTop}px)` }}
                    />
                  </div>
                )}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 bottom-0 z-20 hidden h-5 bg-gradient-to-t from-surface to-transparent transition-opacity duration-200 xl:block"
                  style={{ opacity: scrollState.bottom ? 1 : 0 }}
                />
              </div>

              <ul className="mt-4 flex flex-col gap-2.5 xl:hidden">
                {data.items.map((item) => (
                  <li key={item.slug} className="card p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 text-ui-caption-md text-ink-4">
                          <span className="num">{item.code ?? "—"}</span>
                          {item.region && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-ink-3">{item.region}</span>
                            </>
                          )}
                        </div>
                        <Link to={itemTitleHref(item)} className="mt-0.5 block text-ui-body font-medium leading-snug text-ink hover:text-accent">
                          {item.title}
                        </Link>
                      </div>
                      <LifecycleBadge value={item.lifecycle} />
                    </div>
                    <div className="mt-2"><TagList values={item.businessCategories.slice(0, 3)} extra={item.businessCategories.length - 3} tone="soft" /></div>
                    <div className="mt-3 flex flex-col gap-2 border-t border-line-soft pt-2.5">
                      <CardInterpretation label="法规解读" item={item} kind="regulation" />
                      <CardInterpretation label="业务解读" item={item} kind="business" />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {data.total > 0 && (
          <div className="shrink-0">
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-ui-caption-md text-ink-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="num text-ui-caption">共 {data.total} 条</span>
                <span className="flex items-center gap-0.5">
                  <span className="mr-0.5">每页</span>
                  {SIZES.map((size) => (
                    <PageLink
                      key={size}
                      to={hrefWith((sp) => {
                        if (size === DEFAULT_SIZE) sp.delete("size");
                        else sp.set("size", String(size));
                      })}
                      current={data.pageSize === size}
                      label={`每页 ${size} 条`}
                    >
                      {size}
                    </PageLink>
                  ))}
                  <span className="ml-0.5">条</span>
                </span>
              </div>
              {data.pageCount > 1 && (
                <nav aria-label="分页" className="flex items-center gap-0.5">
                  {data.page > 1 && (
                    <Link to={pageHref(data.page - 1)} className={PAGE_ARROW}>
                      <IconChevronLeft size={14} />
                      上一页
                    </Link>
                  )}
                  <span className="num px-1 text-ui-caption text-ink-3 lg:hidden">{data.page} / {data.pageCount}</span>
                  <span className="hidden items-center gap-0.5 lg:flex">
                    {pages.map((p, i) => (
                      <span key={p} className="flex items-center gap-0.5">
                        {i > 0 && p - pages[i - 1]! > 1 && <span className="px-1 text-ink-4">…</span>}
                        <PageLink to={pageHref(p)} current={p === data.page} label={`第 ${p} 页`}>{p}</PageLink>
                      </span>
                    ))}
                  </span>
                  {data.page < data.pageCount && (
                    <Link to={pageHref(data.page + 1)} className={PAGE_ARROW}>
                      下一页
                      <IconChevronRight size={14} />
                    </Link>
                  )}
                </nav>
              )}
            </div>

            <SyncBand sync={data.sync} updatedAt={data.updatedOn} />
          </div>
        )}
      </div>
    </div>
  );
}
