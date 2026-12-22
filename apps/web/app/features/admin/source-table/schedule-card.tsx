// 定时同步卡片：启用/暂停、频率预设 + 自定义 cron、最小间隔校验、下次运行预览与必填理由弹窗。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AdminSourceTableResponse, AdminSourceTableRun, AdminSourceTableSchedule } from "@aihot/contracts/admin";
import { Badge, Card, Field, Input, KV, Select } from "../ui";
import { bj } from "../format";
import { toast } from "../toast";
import { useAdminAction } from "../action";
import { SCHEDULE_PRESETS, everyLabel, nextRunTimes, presetForCron, validateCron } from "./cron";
import { SiteReasonDialog } from "./dialogs";
import { SiteButton, RunStatusBadge, actorLabel, elapsedMs, formatElapsed, phaseLabel, phaseProgressText, progressPercent, scopeLabel } from "./parts";

export function SyncCard({
  state,
  nextRuns,
  activeRun,
  nowMs,
  onRefreshTable,
}: {
  state: AdminSourceTableResponse;
  nextRuns: string[];
  activeRun: AdminSourceTableRun | null;
  nowMs: number;
  onRefreshTable: () => void;
}) {
  const saved = state.schedule;
  const action = useAdminAction();
  const [enabled, setEnabled] = useState(saved.enabled);
  const [cron, setCron] = useState(saved.cron);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const savedKey = `${saved.enabled}|${saved.cron}|${saved.updated_at ?? ""}|${saved.updated_by ?? ""}`;
  // 保存成功或外部日程变更时把草稿同步回已保存值；活跃任务轮询导致的同值刷新不会重置正在编辑的草稿。
  useEffect(() => {
    setEnabled(saved.enabled);
    setCron(saved.cron);
    setError(null);
    setDialogError(null);
    setDialogOpen(false);
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const validation = useMemo(() => validateCron(cron), [cron]);
  const preset = presetForCron(cron);
  const blocked = !state.configured
    ? "未配置飞书，无法保存日程"
    : !state.deploy_enabled
      ? "部署级开关已关闭，后台无法启用自动同步"
      : null;
  const dirty = enabled !== saved.enabled || cron.trim() !== saved.cron;

  const statusBadge = !state.deploy_enabled ? (
    <Badge tone="bad">部署级禁用</Badge>
  ) : !saved.enabled ? (
    <Badge tone="warn">已暂停</Badge>
  ) : (
    <Badge tone="ok">启用</Badge>
  );

  const sourceText = saved.updated_by ? `后台设置 · ${saved.updated_by} 更新于 ${bj(saved.updated_at, true)}` : "部署默认";
  const savedValidation = useMemo(() => validateCron(saved.cron), [saved.cron]);

  let nextText: ReactNode;
  if (!state.deploy_enabled) {
    nextText = <span className="text-ink-3">部署级禁用：自动同步不会运行</span>;
  } else if (!saved.enabled) {
    nextText = <span className="text-amber-ink">已暂停，不会自动运行</span>;
  } else if (nextRuns.length > 0) {
    nextText = (
      <span suppressHydrationWarning>
        接下来 3 次运行：{nextRuns.map((at) => bj(at, true)).join(" · ")}
      </span>
    );
  } else if (savedValidation.ok) {
    nextText = <span className="text-amber-ink">按当前 cron，未来一年内没有匹配的运行时间</span>;
  } else {
    nextText = <span className="text-hot">当前 cron 表达式无效</span>;
  }

  const afterPreview = useMemo(() => {
    if (!dialogOpen || !enabled || !validation.ok) return [];
    return nextRunTimes(validation.cron, 3);
  }, [dialogOpen, enabled, validation]);

  function editCron(value: string) {
    setCron(value);
    setDialogError(null);
    if (error) {
      const nextValidation = validateCron(value);
      setError(nextValidation.ok ? null : nextValidation.error);
    }
  }

  function handleOpenSave() {
    if (blocked) {
      toast(blocked, "error");
      return;
    }
    if (!dirty) {
      toast("日程没有变化", "info");
      return;
    }
    setDialogError(null);
    setDialogOpen(true);
  }

  async function handleSave(reason: string): Promise<boolean> {
    if (blocked) {
      setDialogError(blocked);
      return false;
    }
    const result = validateCron(cron);
    if (!result.ok) {
      setError(result.error);
      setDialogError(result.error);
      return false;
    }
    if (reason.trim().length > 200) {
      setDialogError("理由不能超过 200 字");
      return false;
    }
    if (!dirty) {
      setDialogError("日程没有变化");
      return false;
    }
    setError(null);
    setDialogError(null);
    const savedResult = await action.run<AdminSourceTableSchedule>(
      "PUT",
      "/api/admin/source-table/schedule",
      { enabled, cron: result.cron, reason: reason.trim() },
      { label: "source-table.schedule", onError: setDialogError },
    );
    if (!savedResult) return false;
    toast("日程已保存，约 1 分钟内生效", "ok");
    return true;
  }

  const afterCron = cron.trim();
  const failedLast = state.overview.last_sync.status === "failed";
  const manualBlocked = !state.configured
    ? "未配置飞书，无法刷新"
    : !state.deploy_enabled
      ? "部署级开关已关闭，无法刷新"
      : activeRun
        ? `已有刷新任务进行中（${scopeLabel(activeRun)} · 开始于 ${bj(activeRun.started_at ?? activeRun.created_at, true)}）`
        : null;

  return (
    <div data-testid="schedule-card">
      <Card title="定时同步" right={statusBadge}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[150px_210px_minmax(200px,260px)_auto] xl:items-start">
          <Field label="日程状态">
            <Select
              value={enabled ? "on" : "off"}
              disabled={Boolean(blocked)}
              onChange={(event) => {
                setEnabled(event.target.value === "on");
                setDialogError(null);
              }}
              aria-label="日程状态"
            >
              <option value="on">启用</option>
              <option value="off">暂停</option>
            </Select>
          </Field>
          <Field label="频率预设">
            <Select
              value={preset ? preset.cron : "custom"}
              disabled={Boolean(blocked)}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "custom") {
                  setDialogError(null);
                  return;
                }
                editCron(value);
              }}
              aria-label="频率预设"
            >
              {SCHEDULE_PRESETS.map((item) => (
                <option key={item.cron} value={item.cron}>
                  {item.label}
                </option>
              ))}
              <option value="custom">自定义 cron</option>
            </Select>
          </Field>
          <div>
            <label htmlFor="source-table-schedule-cron" className="mb-1 block text-ui-caption-lg font-medium text-ink-2">
              cron 表达式
            </label>
            <Input
              id="source-table-schedule-cron"
              value={cron}
              onChange={(event) => editCron(event.target.value)}
              disabled={Boolean(blocked)}
              aria-label="cron 表达式"
              aria-invalid={Boolean(error)}
              spellCheck={false}
              autoComplete="off"
              placeholder="分 时 日 月 周"
              className="!font-mono"
            />
            {error ? (
              <p className="mt-1 text-ui-caption leading-snug text-hot" role="alert" data-testid="cron-error">
                {error}
              </p>
            ) : (
              <p className="mt-1 text-ui-caption leading-snug text-ink-4">
                {validation.ok ? `按此表达式：${everyLabel(validation.cron)}` : "5 段 cron，例如 0 */6 * * *"}
              </p>
            )}
          </div>
          <div className="sm:pt-[22px]">
            <SiteButton
              tone="primary"
              onClick={handleOpenSave}
              disabled={Boolean(blocked)}
              title={blocked ?? (dirty ? "填写理由并保存日程" : "当前没有未保存的改动")}
              className="w-full sm:w-auto"
            >
              保存日程
            </SiteButton>
          </div>
        </div>
        <div className="mt-3 space-y-1 text-ui-caption leading-relaxed text-ink-4">
          <p>Asia/Shanghai · 标准 5 段 cron（分 时 日 月 周）· 最小间隔 15 分钟</p>
          <p>
            生效来源：<span className="text-ink-3">{sourceText}</span>
          </p>
          <p data-testid="next-runs" className="text-ui-label text-ink-2">
            {nextText}
          </p>
        </div>

        <div className="mt-4 border-t border-line-soft pt-4" data-testid="manual-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-ui-body-sm font-semibold text-ink">手动刷新</h3>
                <span className="text-ui-caption text-ink-4">整表 · 所选行 · 所选文档（行 / 文档在各自标签页操作）</span>
              </div>
              <p className="mt-1 text-ui-label leading-relaxed text-ink-3">
                重新读取全部信源行并按差异更新本地镜像；同时检查全部解读链接（revision 未变不重抓正文）。
              </p>
            </div>
            <SiteButton
              tone="primary"
              onClick={onRefreshTable}
              disabled={Boolean(manualBlocked)}
              title={manualBlocked ?? "重新读取全部信源行并按差异更新"}
            >
              {failedLast ? "刷新整表重试" : "刷新整表"}
            </SiteButton>
          </div>
          {manualBlocked && <p className="mt-2 text-ui-caption leading-relaxed text-amber-ink">{manualBlocked}</p>}
          {activeRun && (
            <div className="mt-3 rounded-tile bg-well/50 p-3 ring-1 ring-line-soft" data-testid="active-run">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <RunStatusBadge status={activeRun.status} />
                  <span className="text-ui-label font-medium text-ink">{scopeLabel(activeRun)}</span>
                  <span className="text-ui-label text-ink-3">{phaseProgressText(activeRun)}</span>
                </div>
                <span className="num text-ui-label text-ink-2" suppressHydrationWarning>
                  已用 {formatElapsed(elapsedMs(activeRun, nowMs))}
                </span>
              </div>
              <div
                className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-muted"
                role="progressbar"
                aria-label="当前刷新任务进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent(activeRun)}
              >
                <div className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out" style={{ width: `${progressPercent(activeRun)}%` }} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-caption text-ink-3">
                <span>阶段：{phaseLabel(activeRun.summary?.phase)}</span>
                <span>目标：{activeRun.target_count} 条</span>
                <span>操作者：{actorLabel(activeRun)}</span>
                {activeRun.summary?.processed != null && activeRun.summary.total != null && activeRun.summary.total > 0 && (
                  <span className="num">
                    进度：{activeRun.summary.processed}/{activeRun.summary.total}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>
      <SiteReasonDialog
        open={dialogOpen}
        title="保存同步日程"
        description="保存后约 1 分钟内生效，无需重启 worker；理由会写入审计记录。"
        confirmLabel="保存日程"
        busy={action.pending !== null}
        onClose={() => {
          setDialogOpen(false);
          setDialogError(null);
        }}
        onSubmit={handleSave}
      >
        <div className="rounded-tile bg-well/50 p-3 ring-1 ring-line-soft">
          <div className="mb-2 text-ui-caption font-medium text-ink-3">变更摘要</div>
          <KV
            items={[
              ["启用状态", `${saved.enabled ? "启用" : "暂停"} → ${enabled ? "启用" : "暂停"}`],
              [
                "cron 表达式",
                <span key="cron" className="break-all font-mono text-ui-caption-lg text-ink">
                  {saved.cron} → {afterCron || "（空）"}
                </span>,
              ],
              ["频率", `${everyLabel(saved.cron)} → ${enabled ? (validation.ok ? everyLabel(validation.cron) : "表达式无效") : "已暂停"}`],
              ["生效规则", "保存后 ≤ 1 个调度 tick（约 1 分钟）生效"],
            ]}
          />
        </div>
        <div className="rounded-tile bg-well/40 px-3 py-2 text-ui-caption leading-relaxed text-ink-3">
          {enabled ? (
            validation.ok ? (
              afterPreview.length > 0 ? (
                <span suppressHydrationWarning>保存后接下来 3 次运行：{afterPreview.map((at) => bj(at, true)).join(" · ")}</span>
              ) : (
                "保存后未来一年内没有匹配的运行时间"
              )
            ) : (
              "请先修正 cron 表达式"
            )
          ) : (
            "保存后自动同步暂停，不会自动运行"
          )}
        </div>
        {dialogError && (
          <p className="rounded-tile bg-hot-soft px-3 py-2 text-ui-label text-hot ring-1 ring-hot/25" role="alert">
            {dialogError}
          </p>
        )}
      </SiteReasonDialog>
    </div>
  );
}
