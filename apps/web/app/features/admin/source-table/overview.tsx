// 概览区：异常提示条 + 5 个统计卡。手动刷新已合并到「定时同步」卡片内。
import type { ReactNode } from "react";
import type { AdminSourceTableResponse, AdminSourceTableRun } from "@aihot/contracts/admin";
import { Stat, Time } from "../ui";
import { bj, num } from "../format";
import { everyLabel } from "./cron";
import { Alert, actorLabel, elapsedMs, formatElapsed, progressPercent } from "./parts";

export function Alerts({ state }: { state: AdminSourceTableResponse }) {
  const alerts: ReactNode[] = [];
  if (!state.configured) {
    alerts.push(
      <Alert key="unconfigured" tone="warn" testId="alert-unconfigured">
        未配置飞书同步：缺少环境变量{" "}
        {state.missing_env.map((name, index) => (
          <span key={name}>
            {index > 0 ? "、" : ""}
            <code className="rounded-mark bg-surface/70 px-1.5 py-0.5 font-mono text-ui-caption-lg">{name}</code>
          </span>
        ))}
        。配置并重启 worker 与 api 后才会同步；当前仍可查看本地已有数据。
      </Alert>,
    );
  }
  if (!state.deploy_enabled) {
    alerts.push(
      <Alert key="deploy" tone="warn" testId="alert-deploy-disabled">
        部署级开关已关闭（<code className="rounded-mark bg-surface/70 px-1.5 py-0.5 font-mono text-ui-caption-lg">SOURCE_TABLE_SYNC_ENABLED=false</code>
        ）：后台无法启用自动同步，手动刷新也不可用。
      </Alert>,
    );
  }
  if (state.overview.last_sync.status === "failed" && state.overview.last_sync.error) {
    alerts.push(
      <Alert key="failed" tone="bad" testId="alert-sync-failed">
        上次整表同步失败：{state.overview.last_sync.error}。本地镜像保留上次成功的数据；可在「同步设置」标签页重试。
      </Alert>,
    );
  }
  if (alerts.length === 0) return null;
  return (
    <div className="mb-5 space-y-2" data-testid="alerts">
      {alerts}
    </div>
  );
}

function taskScopeLabel(run: AdminSourceTableRun): string {
  if (run.scope === "table") return "刷新整表";
  if (run.scope === "rows") return `刷新 ${run.target_count} 行`;
  return `刷新 ${run.target_count} 篇文档`;
}

export function OverviewStats({
  state,
  activeRun,
  nextRuns,
  nowMs,
}: {
  state: AdminSourceTableResponse;
  activeRun: AdminSourceTableRun | null;
  nextRuns: string[];
  nowMs: number;
}) {
  const overview = state.overview;
  const lastSync = overview.last_sync;
  const ready = overview.docs_ready;
  const failed = overview.docs_failed;
  const pending = Math.max(0, overview.docs - ready - failed);
  const docHint = pending > 0 ? `${ready} 就绪 · ${failed} 失败 · ${pending} 待抓取` : `${ready} 就绪 · ${failed} 失败`;

  const every = everyLabel(state.schedule.cron);
  const scheduleValue = !state.deploy_enabled ? "部署级禁用" : !state.schedule.enabled ? "已暂停" : "启用";
  const scheduleTone = !state.deploy_enabled ? "bad" : !state.schedule.enabled ? "warn" : undefined;
  const scheduleHint = !state.deploy_enabled
    ? `${state.schedule.cron} · 部署级关闭`
    : !state.schedule.enabled
      ? `${state.schedule.cron} · 已暂停`
      : state.schedule.cron;

  const lastSyncHint = !state.deploy_enabled
    ? "部署级禁用 · 自动同步不会运行"
    : !state.schedule.enabled
      ? "已暂停 · 不会自动运行"
      : nextRuns[0]
        ? `${every} · 下次 ${bj(nextRuns[0])}`
        : `${every} · 未来一年无匹配时间`;

  const taskValue = activeRun
    ? activeRun.status === "queued"
      ? `${taskScopeLabel(activeRun)} · 排队中`
      : `${taskScopeLabel(activeRun)} · ${progressPercent(activeRun)}%`
    : "空闲";
  const taskHint = activeRun
    ? `${activeRun.status === "running" ? "进行中" : "排队中"} · 已用 ${formatElapsed(elapsedMs(activeRun, nowMs))} · ${actorLabel(activeRun)}`
    : "没有正在执行的刷新";

  const priceHint =
    lastSync.last_ok_at === null ? "尚未同步" : `+${lastSync.created} 新增 · ${lastSync.updated} 更新 · ${lastSync.removed} 移除`;

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" data-testid="overview">
      <Stat label="信源行" value={num(overview.rows)} hint={<span suppressHydrationWarning>{priceHint}</span>} />
      <Stat label="解读文档" value={num(overview.docs)} hint={docHint} tone={failed > 0 ? "warn" : undefined} />
      <Stat
        label="上次成功同步"
        value={lastSync.last_ok_at ? <Time at={lastSync.last_ok_at} /> : "—"}
        hint={<span suppressHydrationWarning>{lastSyncHint}</span>}
      />
      <Stat label="当前日程" value={scheduleValue} hint={scheduleHint} tone={scheduleTone} />
      <Stat label="当前任务" value={taskValue} hint={<span suppressHydrationWarning>{taskHint}</span>} />
    </div>
  );
}
