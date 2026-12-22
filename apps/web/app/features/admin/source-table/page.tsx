// 法规信源后台管理台：同步设置（概览 / 定时同步 / 信源表配置）、解读文档、信源行、运行历史。
// 数据来自 /api/admin/source-table（loader）；日程保存与手动刷新走 /api/admin/source-table/*。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRevalidator, useSearchParams } from "react-router";
import type { AdminSourceTableResponse, AdminSourceTableRow, AdminSourceTableRun } from "@aihot/contracts/admin";
import { IconExternal } from "../../../components/icons";
import { PillTabs } from "../../../components/ui/Tabs";
import { useAdminAction } from "../action";
import { bj } from "../format";
import { toast } from "../toast";
import { ConfigCard } from "./config-card";
import { nextRunTimes } from "./cron";
import { RefreshDialog, type DialogRequest } from "./dialogs";
import { DocsCard, type DocFilter } from "./docs-card";
import { Alerts, OverviewStats } from "./overview";
import { SECONDARY_LINK_CLASS, phaseProgressText, progressPercent, scopeLabel, summaryText } from "./parts";
import { RowDrawer } from "./row-drawer";
import { RowsCard, type InterpretationFilter } from "./rows-card";
import { RunsCard } from "./runs-card";
import { SyncCard } from "./schedule-card";

const MAX_TARGETS = 50;
type AdminTab = "sync" | "docs" | "rows" | "runs";

function parseTab(value: string | null): AdminTab {
  return value === "docs" || value === "rows" || value === "runs" ? value : "sync";
}

export function SourceTableAdminView({ data }: { data: AdminSourceTableResponse }) {
  const [sp, setSp] = useSearchParams();
  const revalidator = useRevalidator();
  const revalidatorRef = useRef(revalidator);
  revalidatorRef.current = revalidator;
  const refreshAction = useAdminAction();

  const tab = parseTab(sp.get("tab"));
  const qParam = sp.get("q") ?? "";
  const regionFilter = sp.get("region") ?? "";
  const interpretationRaw = sp.get("interpretation");
  const interpretation: InterpretationFilter =
    interpretationRaw === "regulation" || interpretationRaw === "business" || interpretationRaw === "none" ? interpretationRaw : "";
  const docStatusRaw = sp.get("docStatus");
  const docFilter: DocFilter = docStatusRaw === "ready" || docStatusRaw === "failed" ? docStatusRaw : "all";
  const docQ = sp.get("docQ") ?? "";

  const activeRun = data.active_run;
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [selectedRows, setSelectedRows] = useState<Set<string>>(() => new Set());
  const [selectedDocs, setSelectedDocs] = useState<Set<string>>(() => new Set());
  const [rowLimitNotice, setRowLimitNotice] = useState<string | null>(null);
  const [drawerRowState, setDrawerRowState] = useState<AdminSourceTableRow | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialogRequest, setDialogRequest] = useState<DialogRequest | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [syncScroll, setSyncScroll] = useState({ top: false, bottom: false });
  const tabPanelRef = useRef<HTMLDivElement>(null);

  const updateParams = useCallback(
    (patch: Record<string, string | null>) => {
      setSp(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === "") next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true, preventScrollReset: true },
      );
    },
    [setSp],
  );

  // 行搜索输入做 300ms 防抖再写入 URL（触发 loader 重新查询）；外部 URL 变化（前进后退/重置）会回填草稿。
  const [qDraft, setQDraft] = useState(qParam);
  const pushedQ = useRef(qParam);
  useEffect(() => {
    if (qParam !== pushedQ.current) {
      pushedQ.current = qParam;
      setQDraft(qParam);
    }
  }, [qParam]);
  useEffect(() => {
    const normalized = qDraft.trim();
    if (normalized === qParam) return;
    const timer = window.setTimeout(() => {
      pushedQ.current = normalized;
      updateParams({ q: normalized || null, page: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [qDraft, qParam, updateParams]);

  const rowFilterKey = `${qParam}\u0000${regionFilter}\u0000${interpretation}`;
  useEffect(() => {
    setSelectedRows(new Set());
    setRowLimitNotice(null);
  }, [rowFilterKey]);

  const docFilterKey = `${docFilter}\u0000${docQ}`;
  useEffect(() => {
    setSelectedDocs(new Set());
  }, [docFilterKey]);

  const active = Boolean(activeRun);
  useEffect(() => {
    setNowTick(Date.now());
    const id = window.setInterval(() => setNowTick(Date.now()), activeRun ? 1000 : 30_000);
    return () => window.clearInterval(id);
  }, [activeRun?.id, active]);

  // 仅当存在活跃任务时每 2.5s 轮询一次 loader；页面隐藏时暂停，重新可见时立刻补一次。
  const activeRunId = activeRun?.id ?? null;
  useEffect(() => {
    if (activeRunId === null) return;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const r = revalidatorRef.current;
      if (r.state === "idle") r.revalidate();
    };
    const id = window.setInterval(tick, 2500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [activeRunId]);

  // 活跃任务从页面上消失后，从运行历史里找到它并提示结果。
  const prevActiveRef = useRef<AdminSourceTableRun | null>(activeRun);
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (prev && (!activeRun || activeRun.id !== prev.id)) {
      const finished = data.runs.items.find((run) => run.id === prev.id);
      if (finished && finished.status !== "queued" && finished.status !== "running") {
        if (finished.status === "ok") toast(`刷新完成：${summaryText(finished)}`, "ok");
        else if (finished.status === "partial") toast(`刷新完成，部分失败：${summaryText(finished)}`, "info");
        else if (finished.status === "skipped") toast(`刷新已跳过：${summaryText(finished)}`, "info");
        else toast(`刷新失败：${finished.error ?? summaryText(finished)}`, "error");
      } else if (!finished) {
        // 当前运行历史不在第 1 页时拿不到刚结束的记录，仍提示任务已结束。
        toast("刷新任务已结束", "info");
      }
    }
    prevActiveRef.current = activeRun;
  }, [activeRun, data.runs.items]);

  useEffect(() => {
    if (drawerOpen || !drawerRowState) return;
    const id = window.setTimeout(() => setDrawerRowState(null), 320);
    return () => window.clearTimeout(id);
  }, [drawerOpen, drawerRowState]);

  useEffect(() => {
    if (!drawerOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || dialogRequest) return;
      setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [drawerOpen, dialogRequest]);

  function updateSyncEdges(element: HTMLDivElement | null) {
    if (!element) {
      setSyncScroll((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
      return;
    }
    const top = element.scrollTop > 2;
    const bottom = element.scrollHeight - element.scrollTop - element.clientHeight > 2;
    setSyncScroll((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }

  useEffect(() => {
    tabPanelRef.current?.scrollTo({ top: 0 });
    if (tab === "sync") updateSyncEdges(tabPanelRef.current);
  }, [tab]);

  useEffect(() => {
    if (tab === "sync") updateSyncEdges(tabPanelRef.current);
  }, [data, tab]);

  const minuteBucket = Math.floor(nowTick / 60_000);
  const nextRuns = useMemo(() => {
    if (!data.deploy_enabled || !data.schedule.enabled) return [];
    const cron = data.schedule.effective_cron ?? data.schedule.cron;
    try {
      return nextRunTimes(cron, 3, minuteBucket * 60_000);
    } catch {
      return [];
    }
  }, [data.deploy_enabled, data.schedule.enabled, data.schedule.effective_cron, data.schedule.cron, minuteBucket]);

  const drawerRow = drawerRowState ? (data.rows.items.find((row) => row.record_id === drawerRowState.record_id) ?? drawerRowState) : null;

  const refreshBlocked = !data.configured
    ? "未配置飞书，无法刷新"
    : !data.deploy_enabled
      ? "部署级开关已关闭，无法刷新"
      : activeRun
        ? `已有刷新任务进行中（${scopeLabel(activeRun)} · 开始于 ${bj(activeRun.started_at ?? activeRun.created_at, true)}）`
        : null;

  function changeTab(key: string) {
    updateParams({ tab: key === "sync" ? null : key });
  }
  function changeRegion(value: string) {
    updateParams({ region: value || null, page: null });
  }
  function changeInterpretation(value: InterpretationFilter) {
    updateParams({ interpretation: value || null, page: null });
  }
  function changePage(value: number) {
    updateParams({ page: value > 1 ? String(value) : null });
  }
  function changeDocFilter(value: DocFilter) {
    updateParams({ docStatus: value === "all" ? null : value });
  }
  function changeDocQuery(value: string) {
    updateParams({ docQ: value || null });
  }
  function changeRunPage(value: number) {
    updateParams({ runPage: value > 1 ? String(value) : null });
  }

  function toggleRowIds(ids: string[], next: boolean) {
    if (ids.length === 0) return;
    if (!next) {
      const copy = new Set(selectedRows);
      for (const id of ids) copy.delete(id);
      setSelectedRows(copy);
      setRowLimitNotice(null);
      return;
    }
    const additions = ids.filter((id) => !selectedRows.has(id));
    if (additions.length === 0) return;
    if (selectedRows.size + additions.length > MAX_TARGETS) {
      const message = `一次最多刷新 ${MAX_TARGETS} 行（当前已选 ${selectedRows.size} 行，本次尝试再选 ${additions.length} 行，共 ${selectedRows.size + additions.length} 行）；请先取消部分勾选。`;
      setRowLimitNotice(message);
      toast(`一次最多刷新 ${MAX_TARGETS} 行，请减少勾选`, "error");
      return;
    }
    const copy = new Set(selectedRows);
    for (const id of additions) copy.add(id);
    setSelectedRows(copy);
    setRowLimitNotice(null);
  }

  function toggleRow(recordId: string, next: boolean) {
    toggleRowIds([recordId], next);
  }

  function togglePage(select: boolean) {
    const pageIds = data.rows.items.map((row) => row.record_id);
    if (select) toggleRowIds(pageIds.filter((id) => !selectedRows.has(id)), true);
    else toggleRowIds(pageIds, false);
  }

  function clearRowSelection() {
    setSelectedRows(new Set());
    setRowLimitNotice(null);
  }

  function toggleDocUrls(urls: string[], select: boolean) {
    if (urls.length === 0) return;
    if (!select) {
      const copy = new Set(selectedDocs);
      for (const url of urls) copy.delete(url);
      setSelectedDocs(copy);
      return;
    }
    const additions = urls.filter((url) => !selectedDocs.has(url));
    if (additions.length === 0) return;
    if (selectedDocs.size + additions.length > MAX_TARGETS) {
      toast(`一次最多刷新 ${MAX_TARGETS} 篇文档，请减少勾选`, "error");
      return;
    }
    const copy = new Set(selectedDocs);
    for (const url of additions) copy.add(url);
    setSelectedDocs(copy);
  }

  function toggleDoc(url: string, next: boolean) {
    toggleDocUrls([url], next);
  }

  function clearDocSelection() {
    setSelectedDocs(new Set());
  }

  function openRowDrawer(row: AdminSourceTableRow) {
    setDrawerRowState(row);
    setDrawerOpen(true);
  }

  function closeRowDrawer() {
    setDrawerOpen(false);
  }

  function openDialog(request: DialogRequest) {
    if (refreshBlocked) return;
    setRefreshError(null);
    setDialogRequest(request);
  }

  function openRefreshTable() {
    openDialog({ scope: "table" });
  }

  function openRefreshSelectedRows() {
    if (refreshBlocked || selectedRows.size === 0) return;
    openDialog({ scope: "rows", recordIds: [...selectedRows] });
  }

  function openRefreshRow(recordId: string) {
    openDialog({ scope: "rows", recordIds: [recordId] });
  }

  function openRefreshSelectedDocs() {
    if (refreshBlocked || selectedDocs.size === 0) return;
    openDialog({ scope: "docs", urls: [...selectedDocs] });
  }

  function openRefreshDoc(url: string) {
    openDialog({ scope: "docs", urls: [url] });
  }

  async function confirmRefresh(request: DialogRequest, options: { force: boolean }): Promise<boolean> {
    if (refreshBlocked) {
      setRefreshError(refreshBlocked);
      return false;
    }
    setRefreshError(null);
    const body =
      request.scope === "table"
        ? { scope: "table" as const }
        : request.scope === "rows"
          ? { scope: "rows" as const, record_ids: request.recordIds }
          : { scope: "docs" as const, urls: request.urls, force: options.force };
    const result = await refreshAction.run<{ run: AdminSourceTableRun }>("POST", "/api/admin/source-table/refresh", body, {
      label: "source-table.refresh",
      onError: setRefreshError,
    });
    if (!result) return false;
    toast(`已提交刷新任务：${scopeLabel(result.run)}`, "info");
    setNowTick(Date.now());
    setDialogRequest(null);
    return true;
  }

  const tabItems = [
    { key: "sync", label: "同步设置" },
    { key: "docs", label: "解读文档", count: data.overview.docs },
    { key: "rows", label: "信源行", count: data.overview.rows },
    { key: "runs", label: "运行历史", count: data.runs.total },
  ];

  return (
    <>
      <div className="mx-auto flex min-h-0 w-full max-w-[1320px] flex-col px-4 pb-5 pt-6 sm:px-6 sm:pb-6 lg:h-dvh lg:px-8 lg:pt-8">
        <header className="mb-5 flex shrink-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-ui-heading-lg-sm font-semibold tracking-tight text-ink sm:text-ui-heading-lg">法规信源</h1>
            <p className="mt-1 text-ui-label-lg leading-relaxed text-ink-3">飞书「信源表_v2.0」的只读镜像；字段编辑请回飞书多维表格，这里负责同步与快照</p>
          </div>
          {data.feishu_web_url && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <a href={data.feishu_web_url} target="_blank" rel="noreferrer" className={SECONDARY_LINK_CLASS}>
                打开飞书表格
                <IconExternal size={14} />
              </a>
            </div>
          )}
        </header>
        <div className="shrink-0">
          <Alerts state={data} />
        </div>
        <div className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <PillTabs items={tabItems} active={tab} onSelect={changeTab} layoutId="source-table-admin-tabs" label="法规信源管理分区" size="md" />
          {activeRun && tab !== "sync" && (
            <button
              type="button"
              onClick={() => changeTab("runs")}
              className="inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1 text-ui-caption-lg text-accent press hover:bg-accent/15"
              title="查看运行历史"
              data-testid="active-run-pill"
            >
              <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
              <span>
                {scopeLabel(activeRun)} · {phaseProgressText(activeRun)}
              </span>
              <span className="num font-medium">{progressPercent(activeRun)}%</span>
            </button>
          )}
        </div>
        {tab === "sync" ? (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={tabPanelRef}
              role="tabpanel"
              aria-label="同步设置"
              onScroll={(event) => updateSyncEdges(event.currentTarget)}
              className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6 pt-2"
            >
              <div className="space-y-5">
                <OverviewStats state={data} activeRun={activeRun} nextRuns={nextRuns} nowMs={nowTick} />
                <SyncCard state={data} nextRuns={nextRuns} activeRun={activeRun} nowMs={nowTick} onRefreshTable={openRefreshTable} />
                <ConfigCard state={data} />
              </div>
            </div>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-gradient-to-b from-bg to-transparent transition-opacity duration-200 ${syncScroll.top ? "opacity-100" : "opacity-0"}`}
            />
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-bg to-transparent transition-opacity duration-200 ${syncScroll.bottom ? "opacity-100" : "opacity-0"}`}
            />
          </div>
        ) : tab === "docs" ? (
          <div role="tabpanel" aria-label="解读文档" className="flex min-h-0 flex-1 flex-col">
            <DocsCard
              docs={data.docs}
              totalDocs={data.overview.docs}
              selected={selectedDocs}
              filter={docFilter}
              q={docQ}
              refreshBlocked={refreshBlocked}
              onFilterChange={changeDocFilter}
              onQueryChange={changeDocQuery}
              onToggleDoc={toggleDoc}
              onToggleMany={toggleDocUrls}
              onClearSelection={clearDocSelection}
              onRefreshSelected={openRefreshSelectedDocs}
              onRefreshOne={openRefreshDoc}
            />
          </div>
        ) : tab === "rows" ? (
          <div role="tabpanel" aria-label="信源行" className="flex min-h-0 flex-1 flex-col">
            <RowsCard
              totalRows={data.overview.rows}
              pageRows={data.rows.items}
              totalMatched={data.rows.total}
              page={data.rows.page}
              pageCount={Math.max(1, Math.ceil(data.rows.total / data.rows.page_size))}
              pageSize={data.rows.page_size}
              regions={data.rows.regions}
              q={qDraft}
              region={regionFilter}
              interpretation={interpretation}
              selected={selectedRows}
              limitNotice={rowLimitNotice}
              refreshBlocked={refreshBlocked}
              onQChange={setQDraft}
              onRegionChange={changeRegion}
              onInterpretationChange={changeInterpretation}
              onPageChange={changePage}
              onToggleRow={toggleRow}
              onTogglePage={togglePage}
              onClearSelection={clearRowSelection}
              onRefreshSelected={openRefreshSelectedRows}
              onOpenRow={openRowDrawer}
            />
          </div>
        ) : (
          <div role="tabpanel" aria-label="运行历史" className="flex min-h-0 flex-1 flex-col">
            <RunsCard
              runs={data.runs.items}
              total={data.runs.total}
              page={data.runs.page}
              pageSize={data.runs.page_size}
              nowMs={nowTick}
              onPageChange={changeRunPage}
            />
          </div>
        )}
      </div>
      <RowDrawer row={drawerRow} open={drawerOpen} docs={data.docs} refreshBlocked={refreshBlocked} onClose={closeRowDrawer} onRefresh={openRefreshRow} />
      <RefreshDialog
        request={dialogRequest}
        docs={data.docs}
        busy={refreshAction.pending !== null}
        error={refreshError}
        onClose={() => {
          setDialogRequest(null);
          setRefreshError(null);
        }}
        onConfirm={confirmRefresh}
      />
    </>
  );
}
