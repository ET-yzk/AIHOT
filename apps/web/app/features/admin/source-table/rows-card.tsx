// 信源行卡片：筛选、分页、跨页勾选与 50 上限、逐行/所选行刷新入口、点击行打开详情抽屉。
import { useEffect, useRef } from "react";
import type { AdminSourceTableRow } from "@aihot/contracts/admin";
import { Card, DataTable, Select } from "../ui";
import { IconExternal } from "../../../components/icons";
import { Checkbox, InterpretationBadge, PagerBar, SearchBox, SiteButton } from "./parts";

export type InterpretationFilter = "" | "regulation" | "business" | "none";

export function RowsCard({
  totalRows,
  pageRows,
  totalMatched,
  page,
  pageCount,
  pageSize,
  regions,
  q,
  region,
  interpretation,
  selected,
  limitNotice,
  refreshBlocked,
  onQChange,
  onRegionChange,
  onInterpretationChange,
  onPageChange,
  onToggleRow,
  onTogglePage,
  onClearSelection,
  onRefreshSelected,
  onOpenRow,
}: {
  totalRows: number;
  pageRows: AdminSourceTableRow[];
  totalMatched: number;
  page: number;
  pageCount: number;
  pageSize: number;
  regions: string[];
  q: string;
  region: string;
  interpretation: InterpretationFilter;
  selected: Set<string>;
  limitNotice: string | null;
  refreshBlocked: string | null;
  onQChange: (value: string) => void;
  onRegionChange: (value: string) => void;
  onInterpretationChange: (value: InterpretationFilter) => void;
  onPageChange: (page: number) => void;
  onToggleRow: (recordId: string, next: boolean) => void;
  onTogglePage: (select: boolean) => void;
  onClearSelection: () => void;
  onRefreshSelected: () => void;
  onOpenRow: (row: AdminSourceTableRow) => void;
}) {
  const selectedOnPage = pageRows.filter((row) => selected.has(row.record_id)).length;
  const allPageSelected = pageRows.length > 0 && selectedOnPage === pageRows.length;
  const filtersActive = q.trim() !== "" || region !== "" || interpretation !== "";
  const tableAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tableAreaRef.current?.querySelector<HTMLElement>(".overflow-auto")?.scrollTo({ top: 0 });
  }, [page, q, region, interpretation]);

  return (
    <div data-testid="rows-card" className="flex min-h-0 flex-1 flex-col">
      <Card title={`信源行（共 ${totalRows}）`} right={filtersActive ? `筛选后 ${totalMatched} 行` : undefined} pad={false} scrollable fill>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchBox className="w-full sm:w-[240px]" value={q} onChange={onQChange} placeholder="编号 / 标题 / 记录 ID" label="搜索信源行" />
          <Select aria-label="按地区筛选" className="!w-auto" value={region} onChange={(event) => onRegionChange(event.target.value)}>
            <option value="">全部地区</option>
            {regions.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
          <Select
            aria-label="按解读情况筛选"
            className="!w-auto"
            value={interpretation}
            onChange={(event) => onInterpretationChange(event.target.value as InterpretationFilter)}
          >
            <option value="">全部解读</option>
            <option value="regulation">有法规解读</option>
            <option value="business">有业务解读</option>
            <option value="none">未解读</option>
          </Select>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="num text-ui-caption-lg text-ink-3">已选 {selected.size} 行</span>
            {selected.size > 0 && (
              <SiteButton size="sm" tone="ghost" onClick={onClearSelection}>
                清空
              </SiteButton>
            )}
            <SiteButton
              size="sm"
              tone={selected.size > 0 ? "primary" : "secondary"}
              disabled={selected.size === 0 || Boolean(refreshBlocked)}
              title={refreshBlocked ?? (selected.size > 0 ? "刷新选中的信源行" : "先勾选要刷新的信源行")}
              onClick={onRefreshSelected}
            >
              刷新所选行 ({selected.size})
            </SiteButton>
          </div>
        </div>
        {limitNotice && (
          <div className="shrink-0 border-b border-line bg-amber-soft px-3 py-2 text-ui-caption leading-relaxed text-amber-ink" role="status" data-testid="row-limit-notice">
            {limitNotice}
          </div>
        )}
        <div ref={tableAreaRef} className="flex min-h-0 flex-1 flex-col">
          <DataTable
            rows={pageRows}
            rowKey={(row) => row.record_id}
            empty={filtersActive ? "没有符合条件的信源行" : "暂无信源行"}
            onRowClick={(row) => onOpenRow(row)}
            columns={[
              {
                key: "sel",
                label: (
                  <Checkbox
                    label="选择本页信源行"
                    checked={allPageSelected}
                    indeterminate={selectedOnPage > 0 && !allPageSelected}
                    disabled={pageRows.length === 0}
                    onChange={onTogglePage}
                  />
                ),
                className: "w-8",
                render: (row) => (
                  <Checkbox label={`选择信源行 ${row.code ?? row.title}`} checked={selected.has(row.record_id)} onChange={(next) => onToggleRow(row.record_id, next)} />
                ),
              },
              {
                key: "title",
                label: "法规",
                className: "min-w-[260px] max-w-[400px]",
                render: (row) => (
                  <div className="min-w-[240px]">
                    {row.code && <div className="font-semibold text-ui-caption-lg text-ink">{row.code}</div>}
                    <div className={`line-clamp-2 text-ui-label leading-snug text-ink-2 ${row.code ? "mt-0.5" : ""}`} title={row.title}>
                      {row.title}
                    </div>
                  </div>
                ),
              },
              {
                key: "region",
                label: "地区",
                className: "whitespace-nowrap",
                render: (row) => row.region ?? <span className="text-ink-4">—</span>,
              },
              {
                key: "regulation",
                label: "法规解读",
                className: "whitespace-nowrap",
                render: (row) => (
                  <div className="flex items-center gap-1.5">
                    <InterpretationBadge state={row.regulation_interpretation_state} />
                    {row.regulation_interpretation_url && (
                      <a
                        href={row.regulation_interpretation_url}
                        target="_blank"
                        rel="noreferrer"
                        title={row.regulation_interpretation_url}
                        aria-label="打开法规解读文档"
                        onClick={(event) => event.stopPropagation()}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-bg-sunk hover:text-accent"
                      >
                        <IconExternal size={14} />
                      </a>
                    )}
                  </div>
                ),
              },
              {
                key: "business",
                label: "业务解读",
                className: "whitespace-nowrap",
                render: (row) => (
                  <div className="flex items-center gap-1.5">
                    <InterpretationBadge state={row.business_interpretation_state} />
                    {row.business_interpretation_url && (
                      <a
                        href={row.business_interpretation_url}
                        target="_blank"
                        rel="noreferrer"
                        title={row.business_interpretation_url}
                        aria-label="打开业务解读文档"
                        onClick={(event) => event.stopPropagation()}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-bg-sunk hover:text-accent"
                      >
                        <IconExternal size={14} />
                      </a>
                    )}
                  </div>
                ),
              },
              {
                key: "record",
                label: "飞书记录 ID",
                render: (row) => (
                  <span className="block max-w-[120px] truncate font-mono text-ui-caption-lg text-ink-3" title={row.record_id}>
                    {row.record_id}
                  </span>
                ),
              },
              {
                key: "updated",
                label: "更新时间",
                className: "whitespace-nowrap",
                render: (row) => <span className="num text-ink-2">{row.updated_on ?? "—"}</span>,
              },
            ]}
          />
        </div>
        <PagerBar
          left={filtersActive ? `筛选后 ${totalMatched} 行（共 ${totalRows} 行）· 每页 ${pageSize}` : `共 ${totalMatched} 行 · 每页 ${pageSize}`}
          page={page}
          pageCount={pageCount}
          onPageChange={onPageChange}
        />
      </Card>
    </div>
  );
}
