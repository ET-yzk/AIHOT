// 法规信源后台管理台的共用小件：状态徽章、时间/进度/摘要文案、勾选框、分段筛选、提示条与分页。
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import type {
  AdminSourceTableDoc,
  AdminSourceTableRow,
  AdminSourceTableRun,
  AdminSourceTableRunScope,
  AdminSourceTableRunStatus,
  AdminSourceTableRunTrigger,
} from "@aihot/contracts/admin";
import { Badge, Input } from "../ui";
import { ToggleChip, buttonClass } from "../../../components/ui/Controls";
import { IconChevronLeft, IconChevronRight, IconInfo, IconSearch } from "../../../components/icons";
import { duration } from "../format";

export type BadgeTone = "ok" | "warn" | "bad" | "muted" | "accent" | "info";

const INTERPRETATION_TONE: Record<string, BadgeTone> = {
  AI解读: "warn",
  人工审核: "ok",
  人工解读: "accent",
};

export function interpretationLabel(state: string | null): string {
  return state && state.trim() !== "" ? state : "未解读";
}

export function interpretationTone(state: string | null): BadgeTone {
  if (state) {
    const mapped = INTERPRETATION_TONE[state.trim()];
    if (mapped) return mapped;
  }
  return "muted";
}

export function InterpretationBadge({ state }: { state: string | null }) {
  return <Badge tone={interpretationTone(state)}>{interpretationLabel(state)}</Badge>;
}

export function regulationInterpreted(row: AdminSourceTableRow): boolean {
  return Boolean((row.regulation_interpretation_state && row.regulation_interpretation_state !== "未解读") || row.regulation_interpretation_url);
}

export function businessInterpreted(row: AdminSourceTableRow): boolean {
  return Boolean((row.business_interpretation_state && row.business_interpretation_state !== "未解读") || row.business_interpretation_url);
}

const LIFECYCLE_TONE: Record<string, BadgeTone> = {
  正式发布: "ok",
  征求意见稿: "warn",
  报批稿: "warn",
  已修订: "accent",
  已废止: "bad",
  起草中: "muted",
};

export function LifecycleBadge({ lifecycle }: { lifecycle: string | null }) {
  if (!lifecycle) return null;
  return <Badge tone={LIFECYCLE_TONE[lifecycle] ?? "muted"}>{lifecycle}</Badge>;
}

export type DocStatus = "ready" | "failed" | "pending";

export function docStatus(doc: AdminSourceTableDoc): DocStatus {
  if (doc.error) return "failed";
  if (doc.has_body) return "ready";
  return "pending";
}

const DOC_STATUS_META: Record<DocStatus, { label: string; tone: BadgeTone }> = {
  ready: { label: "就绪", tone: "ok" },
  failed: { label: "失败", tone: "bad" },
  pending: { label: "待抓取", tone: "muted" },
};

export function DocStatusBadge({ doc }: { doc: AdminSourceTableDoc }) {
  const meta = DOC_STATUS_META[docStatus(doc)];
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

const RUN_STATUS_META: Record<AdminSourceTableRunStatus, { label: string; tone: BadgeTone }> = {
  queued: { label: "排队中", tone: "info" },
  running: { label: "进行中", tone: "accent" },
  ok: { label: "成功", tone: "ok" },
  partial: { label: "部分失败", tone: "warn" },
  failed: { label: "失败", tone: "bad" },
  skipped: { label: "已跳过", tone: "muted" },
};

export function runStatusLabel(status: AdminSourceTableRunStatus): string {
  return RUN_STATUS_META[status].label;
}

export function RunStatusBadge({ status }: { status: AdminSourceTableRunStatus }) {
  const meta = RUN_STATUS_META[status];
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

export function triggerLabel(trigger: AdminSourceTableRunTrigger): string {
  return trigger === "schedule" ? "定时" : "手动";
}

export function scopeLabel(run: Pick<AdminSourceTableRun, "scope" | "target_count">): string {
  if (run.scope === "table") return "整表";
  if (run.scope === "rows") return `行 × ${run.target_count}`;
  return `文档 × ${run.target_count}`;
}

export function scopeNoun(scope: AdminSourceTableRunScope, targetCount: number): string {
  if (scope === "table") return "刷新整表";
  if (scope === "rows") return `刷新 ${targetCount} 行`;
  return `刷新 ${targetCount} 篇文档`;
}

export function actorLabel(run: Pick<AdminSourceTableRun, "trigger_kind" | "actor">): string {
  return run.trigger_kind === "schedule" || run.actor === "worker" ? "定时任务" : run.actor;
}

export function phaseLabel(phase: string | undefined): string {
  if (phase === "fetch-rows") return "读取飞书表格";
  if (phase === "write-rows") return "写入本地镜像";
  if (phase === "sync-docs") return "检查解读文档";
  return "等待执行";
}

export function progressPercent(run: AdminSourceTableRun): number {
  if (run.status === "ok") return 100;
  if (run.status === "queued") return 0;
  const summary = run.summary;
  if (summary?.processed != null && summary.total != null && summary.total > 0) {
    return Math.max(0, Math.min(100, Math.round((summary.processed / summary.total) * 100)));
  }
  if (summary?.phase === "fetch-rows") return 12;
  if (summary?.phase === "write-rows") return 30;
  if (summary?.phase === "sync-docs") return 40;
  return run.status === "running" ? 10 : 0;
}

export function phaseProgressText(run: AdminSourceTableRun): string {
  const summary = run.summary;
  if (run.status === "queued") return "排队中，等待 worker 领取";
  if (summary?.phase === "sync-docs" && summary.total != null) {
    return `检查解读文档 ${summary.processed ?? 0}/${summary.total}`;
  }
  if (run.status === "running" && !summary?.phase) return "执行中";
  return phaseLabel(summary?.phase);
}

export function elapsedMs(run: Pick<AdminSourceTableRun, "started_at" | "created_at" | "finished_at">, nowMs: number): number {
  const start = Date.parse(run.started_at ?? run.created_at);
  if (!Number.isFinite(start)) return 0;
  const end = run.finished_at ? Date.parse(run.finished_at) : nowMs;
  return Math.max(0, end - start);
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function runDurationText(run: AdminSourceTableRun, nowMs: number): string {
  if (run.status === "running") return formatElapsed(elapsedMs(run, nowMs));
  return duration(run.started_at, run.finished_at);
}

export function summaryText(run: AdminSourceTableRun): string {
  if (run.status === "skipped") return run.summary?.reason ?? "已有刷新任务进行中";
  if (run.status === "queued") return "等待执行";
  if (run.status === "running") return phaseProgressText(run);
  const summary = run.summary;
  if (!summary) return run.error ?? "—";
  const parts: string[] = [];
  if (summary.rows) parts.push(`+${summary.rows.created} 新增 · ${summary.rows.updated} 更新 · ${summary.rows.removed} 移除`);
  if (summary.docs && summary.docs.total > 0) {
    parts.push(run.scope === "docs" ? `成功 ${summary.docs.processed} · 失败 ${summary.docs.failed}` : `文档 ${summary.docs.processed}/${summary.docs.total}`);
  }
  if (parts.length === 0) return run.error ?? "—";
  return parts.join(" · ");
}

export function Checkbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.checked)}
      className="size-4 shrink-0 cursor-pointer align-middle accent-accent disabled:cursor-not-allowed disabled:opacity-45"
    />
  );
}

/** 全站统一的胶囊按钮：主按钮用 accent（酒红），次按钮描边，配色与公开站点一致。 */
export function SiteButton({
  tone = "secondary",
  size = "md",
  busy,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "secondary" | "ghost"; size?: "sm" | "md"; busy?: boolean }) {
  const sizeClass = size === "sm" ? "h-11 px-3.5 text-ui-caption-lg lg:h-8 touch:h-11" : "h-11 px-4 text-ui-label-lg lg:h-9 touch:h-11";
  const cls =
    tone === "ghost"
      ? `inline-flex items-center justify-center gap-1.5 rounded-full font-medium press disabled:pointer-events-none disabled:opacity-45 text-ink-3 hover:bg-bg-sunk hover:text-ink ${sizeClass}`
      : `${buttonClass(tone, size)} disabled:pointer-events-none`;
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} className={`${cls} ${className}`}>
      {busy && <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-r-transparent" />}
      {children}
    </button>
  );
}

export function Alert({ tone = "warn", children, testId }: { tone?: "warn" | "bad"; children: ReactNode; testId?: string }) {
  const style = tone === "bad" ? "bg-hot-soft text-hot ring-hot/25" : "bg-amber-soft text-amber-ink ring-amber/25";
  return (
    <div role="status" data-testid={testId} className={`flex items-start gap-2 rounded-panel px-4 py-3 text-ui-label leading-relaxed ring-1 ${style}`}>
      <IconInfo size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Segmented({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: string;
  options: Array<{ value: string; label: string; count?: number }>;
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <ToggleChip key={option.value} on={active} onToggle={() => onChange(option.value)}>
            {option.label}
            {option.count !== undefined && (
              <span className={`num text-ui-caption-md ${active ? "text-accent/70" : "text-ink-4"}`}>{option.count}</span>
            )}
          </ToggleChip>
        );
      })}
    </div>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  label,
  className = "",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <IconSearch size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4" />
      <Input type="text" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={label} className="!pl-8" />
    </div>
  );
}

export function PagerBar({
  left,
  page,
  pageCount,
  onPageChange,
}: {
  left: ReactNode;
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2.5">
      <span className="num text-ui-caption-lg text-ink-3">{left}</span>
      <div className="flex items-center gap-1.5">
        <SiteButton size="sm" tone="secondary" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <IconChevronLeft size={14} />
          上一页
        </SiteButton>
        <span className="num px-1 text-ui-label text-ink-3">
          第 {page} / {pageCount} 页
        </span>
        <SiteButton size="sm" tone="secondary" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
          下一页
          <IconChevronRight size={14} />
        </SiteButton>
      </div>
    </div>
  );
}

export const SECONDARY_LINK_CLASS = buttonClass("secondary", "md");
