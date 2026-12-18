// Small pieces both pages draw: the footer's sync band, lifecycle badges, and field values.
// Presentation only — data comes from the page's loader.
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { IconBot, IconSearchCheck, IconUserRoundPen } from "../../../apps/web/app/components/icons";
import type { SourceTableItem, SourceTableSync } from "../read.ts";
import { Tooltip } from "./tooltip.tsx";

const LIFE: Record<string, string> = {
  正式发布: "bg-ok-soft text-ok-ink",
  征求意见稿: "bg-amber-soft text-amber-ink",
  报批稿: "bg-amber-soft text-amber-ink",
  已修订: "bg-accent-soft text-accent-ink",
  已废止: "bg-hot-soft text-hot",
  起草中: "bg-bg-muted text-ink-3",
};

export function LifecycleBadge({ value, size = "sm" }: { value: string | null; size?: "sm" | "lg" }) {
  if (!value) return <span className="text-ink-4">—</span>;
  const tone = LIFE[value] ?? "bg-bg-muted text-ink-3";
  const box = size === "lg" ? "h-[22px] px-2.5 text-ui-label" : "h-[18px] px-2 text-ui-caption-sm";
  return <span className={`inline-flex ${box} items-center whitespace-nowrap rounded-full font-semibold ${tone}`}>{value}</span>;
}

const INTERPRETATION_BADGE: Record<string, { label: string; className: string }> = {
  AI解读: { label: "AI 解读 · 待审核", className: "bg-amber-soft text-amber-ink" },
  人工审核: { label: "AI 解读 · 已审核", className: "bg-ok-soft text-ok-ink" },
  人工解读: { label: "人工解读", className: "bg-accent-soft text-accent-ink" },
};

/**
 * 解读状态映射的唯一出口：列表、基本信息、阅读页信息条共用。
 * 未解读 / 空在列表不显示徽章；其他未知值原样以中性灰展示，避免新枚举被吞掉。
 */
export function interpretationBadge(state: string | null): { label: string; className: string } | null {
  if (state == null || state.trim() === "" || state === "未解读") return null;
  return INTERPRETATION_BADGE[state] ?? { label: state, className: "bg-bg-muted text-ink-3" };
}

export function InterpretationBadge({ state, showEmpty = false }: { state: string | null; showEmpty?: boolean }) {
  const badge = interpretationBadge(state);
  if (!badge) return showEmpty ? <span className="text-ui-caption-lg text-ink-4">未解读</span> : null;
  return (
    <span className={`inline-flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-full px-2 text-ui-caption-sm font-semibold ${badge.className}`}>
      {badge.label}
    </span>
  );
}

type StatusIcon = typeof IconBot;
const INTERPRETATION_STATUS: Record<string, { Icon: StatusIcon; tone: string; tooltip: string }> = {
  AI解读: { Icon: IconBot, tone: "text-amber", tooltip: "AI解读，暂未人工审核" },
  人工审核: { Icon: IconSearchCheck, tone: "text-ok", tooltip: "AI解读，人工审核通过" },
  人工解读: { Icon: IconUserRoundPen, tone: "text-accent", tooltip: "人工解读" },
};

/** 列表解读列的状态图标：只有三种已定义状态有图标，未解读/空/未知值不显示，避免猜测状态。 */
export function InterpretationStatusIcon({ state }: { state: string | null }) {
  const meta = state ? INTERPRETATION_STATUS[state.trim()] : undefined;
  if (!meta) return null;
  const { Icon, tone, tooltip } = meta;
  return (
    <Tooltip
      label={tooltip}
      buttonClassName={`size-5 transition-opacity hover:opacity-75 touch:size-7 ${tone}`}
    >
      <Icon size={14} />
    </Tooltip>
  );
}

export function ownersText(owners: string[]): string {
  return owners.length > 0 ? owners.join("、") : "暂无";
}

export function interpretationHref(slug: string, kind: "regulation" | "business"): string {
  return `/sources/${encodeURIComponent(slug)}?tab=${kind}`;
}

export function NeutralBadge({ value, size = "sm" }: { value: string | null; size?: "sm" | "lg" }) {
  if (!value) return <span className="text-ink-4">—</span>;
  const box = size === "lg" ? "h-[22px] px-2.5 text-ui-label" : "h-[18px] px-2 text-ui-caption-sm";
  return <span className={`inline-flex ${box} items-center whitespace-nowrap rounded-full bg-bg-muted font-semibold text-ink-3`}>{value}</span>;
}

/** 标签列表；outline 用于详情字段，soft 用于列表表格与卡片，减少边框噪声。 */
export function TagList({ values, extra = 0, tone = "outline" }: { values: string[]; extra?: number; tone?: "outline" | "soft" }) {
  if (values.length === 0 && extra === 0) return <span className="text-ink-4">—</span>;
  const pill = tone === "soft" ? "bg-well text-ink-3" : "border border-line text-ink-2";
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {values.map((v) => (
        <span key={v} className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-ui-caption ${pill}`}>
          {v}
        </span>
      ))}
      {extra > 0 && <span className="num whitespace-nowrap text-ui-caption-md text-ink-4">+{extra}</span>}
    </span>
  );
}

/** YYYY-MM-DD stays as it is; the reader scans one date with no locale formatting to parse. */
export function dateText(value: string | null): string {
  return value ?? "—";
}

/** MM-DD HH:mm in Beijing time, through the one module allowed to convert it. */
export function fmtInstant(iso: string | null): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return `${beijingDate(at).slice(5)} ${beijingTime(at)}`;
}

const STATUS_TEXT: Record<string, string> = {
  ok: "信源同步于",
  failed: "本次同步失败 · 上次成功",
  never: "还没同步过",
  disabled: "同步未开启",
  unconfigured: "未配置同步",
};

/**
 * The band under the page: status on the left, the Feishu table on the right. A failure is shown here
 * and nowhere else (no banner): the dot turns red and the line says when it last worked.
 */
export function SyncBand({ sync, updatedAt }: { sync: SourceTableSync; updatedAt?: string | null }) {
  const ok = sync.status === "ok";
  const stamp = sync.status === "failed" ? sync.lastOkAt : sync.lastOkAt ?? sync.at;
  const head = STATUS_TEXT[sync.status] ?? "信源同步于";
  const shown = sync.status === "failed" ? fmtInstant(sync.lastOkAt) : fmtInstant(stamp);
  const dot = ok ? "bg-ok" : sync.status === "failed" ? "bg-hot" : "bg-ink-4";
  return (
    <div className={`mt-2 flex flex-wrap items-center justify-between gap-x-5 gap-y-1 border-t border-line pt-2 text-ui-caption-md leading-snug ${sync.status === "failed" ? "text-hot" : "text-ink-4"}`}>
      <span className="flex min-w-0 items-center gap-2">
        <span className="group relative inline-flex items-center">
          <span className="relative flex h-[7px] w-[7px] shrink-0">
            {ok && <span className="absolute inset-0 rounded-full bg-ok opacity-50 motion-safe:animate-ping motion-reduce:hidden" style={{ animationDuration: "2.8s" }} />}
            <span className={`relative h-[7px] w-[7px] rounded-full ${dot}`} />
          </span>
          <span
            tabIndex={0}
            className="absolute bottom-4 left-0 z-20 hidden w-[228px] rounded-tile border border-line bg-surface p-2.5 text-left text-ui-caption-md text-ink-2 shadow-lg group-focus-within:block group-hover:block"
          >
            <span className="mb-1 block font-semibold text-ink">最近 5 次同步</span>
            {sync.runs.length === 0 && <span className="block text-ink-4">还没有记录</span>}
            {sync.runs.map((run) => (
              <span key={run.at} className="flex items-center justify-between gap-2 py-0.5">
                <span className="num text-ink-3">{fmtInstant(run.at)}</span>
                <span className={run.ok ? "text-ok-ink" : "text-hot"}>{run.ok ? `成功 · ${run.rows} 条` : "失败"}</span>
              </span>
            ))}
            <span className="mt-1 flex items-center justify-between gap-2 border-t border-line-soft pt-1">
              <span className="text-ink-4">频率</span>
              <span>{sync.every}</span>
            </span>
          </span>
        </span>
        <span className="truncate">
          {head} {shown}
          {updatedAt ? ` · 法规信息更新于 ${updatedAt}` : ""}
        </span>
      </span>
      <span className="text-ink-3">
        数据源{" "}
        {sync.webUrl ? (
          <a href={sync.webUrl} target="_blank" rel="noreferrer" className="hover:text-accent">
            飞书「{sync.tableName}」
          </a>
        ) : (
          <span>飞书「{sync.tableName}」</span>
        )}
      </span>
    </div>
  );
}

/** One row of the detail page's body or its 元数据 block. */
export function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[92px_1fr] gap-3 border-b border-line-soft py-2 last:border-0 sm:grid-cols-[128px_1fr]">
      <dt className="text-ui-caption-lg text-ink-4">{label}</dt>
      <dd className="min-w-0 text-ui-label-lg text-ink-2">{children}</dd>
    </div>
  );
}

export function itemTitleHref(item: SourceTableItem): string {
  return `/sources/${encodeURIComponent(item.slug)}`;
}
