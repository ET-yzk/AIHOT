// 运行历史：每页 20 条、按时间倒序（数据由服务端分页），底部分页。
import { useEffect, useRef } from "react";
import type { AdminSourceTableRun } from "@aihot/contracts/admin";
import { Card, DataTable, Time } from "../ui";
import { PagerBar, RunStatusBadge, actorLabel, runDurationText, scopeLabel, summaryText, triggerLabel } from "./parts";

export function RunsCard({
  runs,
  total,
  page,
  pageSize,
  nowMs,
  onPageChange,
}: {
  runs: AdminSourceTableRun[];
  total: number;
  page: number;
  pageSize: number;
  nowMs: number;
  onPageChange: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const tableAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tableAreaRef.current?.querySelector<HTMLElement>(".overflow-auto")?.scrollTo({ top: 0 });
  }, [current]);
  return (
    <div data-testid="runs-card" className="flex min-h-0 flex-1 flex-col">
      <Card title="运行历史" right={`共 ${total} 条`} pad={false} scrollable fill>
        <div ref={tableAreaRef} className="flex min-h-0 flex-1 flex-col">
          <DataTable
            rows={runs}
            rowKey={(run) => run.id}
            empty="暂无运行记录"
            columns={[
              {
                key: "start",
                label: "开始时间",
                className: "whitespace-nowrap",
                render: (run) => <Time at={run.started_at ?? run.created_at} />,
              },
              { key: "trigger", label: "触发", className: "whitespace-nowrap", render: (run) => triggerLabel(run.trigger_kind) },
              { key: "scope", label: "范围", className: "whitespace-nowrap", render: (run) => scopeLabel(run) },
              { key: "status", label: "状态", className: "whitespace-nowrap", render: (run) => <RunStatusBadge status={run.status} /> },
              {
                key: "summary",
                label: "结果摘要",
                render: (run) => <span className="block max-w-[280px] text-ui-label leading-snug text-ink-2">{summaryText(run)}</span>,
              },
              {
                key: "duration",
                label: "耗时",
                align: "right",
                className: "whitespace-nowrap",
                render: (run) => (
                  <span className="text-ink-3" suppressHydrationWarning>
                    {runDurationText(run, nowMs)}
                  </span>
                ),
              },
              { key: "actor", label: "操作者", className: "whitespace-nowrap", render: (run) => actorLabel(run) },
              {
                key: "error",
                label: "错误",
                render: (run) =>
                  run.error ? (
                    <span className="block max-w-[200px] truncate text-ui-caption-lg text-hot" title={run.error}>
                      {run.error}
                    </span>
                  ) : (
                    <span className="text-ink-4">—</span>
                  ),
              },
            ]}
          />
        </div>
        <PagerBar left={`共 ${total} 条 · 每页 ${pageSize}`} page={current} pageCount={pageCount} onPageChange={onPageChange} />
      </Card>
    </div>
  );
}
