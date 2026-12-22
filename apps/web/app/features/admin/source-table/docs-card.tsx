// 解读文档卡片：筛选/搜索、跨行选择与 50 上限、逐篇刷新入口、失败保留旧快照的展示。
import { useEffect, useRef } from "react";
import type { AdminSourceTableDoc } from "@aihot/contracts/admin";
import { Card, DataTable, Time } from "../ui";
import { IconExternal } from "../../../components/icons";
import { Checkbox, DocStatusBadge, SearchBox, Segmented, SiteButton, docStatus } from "./parts";

export type DocFilter = "all" | "ready" | "failed";

export function DocsCard({
  docs,
  totalDocs,
  selected,
  filter,
  q,
  refreshBlocked,
  onFilterChange,
  onQueryChange,
  onToggleDoc,
  onToggleMany,
  onClearSelection,
  onRefreshSelected,
  onRefreshOne,
}: {
  docs: AdminSourceTableDoc[];
  totalDocs?: number;
  selected: Set<string>;
  filter: DocFilter;
  q: string;
  refreshBlocked: string | null;
  onFilterChange: (value: DocFilter) => void;
  onQueryChange: (value: string) => void;
  onToggleDoc: (url: string, next: boolean) => void;
  onToggleMany: (urls: string[], select: boolean) => void;
  onClearSelection: () => void;
  onRefreshSelected: () => void;
  onRefreshOne: (url: string) => void;
}) {
  const readyCount = docs.filter((doc) => docStatus(doc) === "ready").length;
  const failedCount = docs.filter((doc) => docStatus(doc) === "failed").length;
  const needle = q.trim().toLowerCase();
  const filtered = docs.filter((doc) => {
    const status = docStatus(doc);
    if (filter === "ready" && status !== "ready") return false;
    if (filter === "failed" && status !== "failed") return false;
    if (needle) {
      const hay = `${doc.title ?? ""}\n${doc.url}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
  const filteredSelected = filtered.filter((doc) => selected.has(doc.url)).length;
  const allSelected = filtered.length > 0 && filteredSelected === filtered.length;
  const tableAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tableAreaRef.current?.querySelector<HTMLElement>(".overflow-auto")?.scrollTo({ top: 0 });
  }, [filter, q]);

  const total = totalDocs ?? docs.length;

  return (
    <div data-testid="docs-card" className="flex min-h-0 flex-1 flex-col">
      <Card title={`解读文档（${total}）`} right={`就绪 ${readyCount} · 失败 ${failedCount}`} pad={false} scrollable fill>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line p-3">
          <Segmented
            ariaLabel="按文档状态筛选"
            value={filter}
            options={[
              { value: "all", label: "全部", count: docs.length },
              { value: "ready", label: "就绪", count: readyCount },
              { value: "failed", label: "失败", count: failedCount },
            ]}
            onChange={(value) => onFilterChange(value as DocFilter)}
          />
          <SearchBox className="w-full sm:w-[220px]" value={q} onChange={onQueryChange} placeholder="标题或 URL" label="搜索解读文档" />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="num text-ui-caption-lg text-ink-3">已选 {selected.size} 篇</span>
            {selected.size > 0 && (
              <SiteButton size="sm" tone="ghost" onClick={onClearSelection}>
                清空
              </SiteButton>
            )}
            <SiteButton
              size="sm"
              tone={selected.size > 0 ? "primary" : "secondary"}
              disabled={selected.size === 0 || Boolean(refreshBlocked)}
              title={refreshBlocked ?? (selected.size > 0 ? "填写刷新所选文档" : "先勾选要刷新的文档")}
              onClick={onRefreshSelected}
            >
              刷新所选文档 ({selected.size})
            </SiteButton>
          </div>
        </div>
        <div ref={tableAreaRef} className="flex min-h-0 flex-1 flex-col">
          <DataTable
            rows={filtered}
            rowKey={(doc) => doc.url}
            empty={filter !== "all" || needle ? "没有符合条件的解读文档" : "暂无解读文档"}
            columns={[
              {
                key: "sel",
                label: (
                  <Checkbox
                    label="选择全部符合条件的解读文档"
                    checked={allSelected}
                    indeterminate={filteredSelected > 0 && !allSelected}
                    disabled={filtered.length === 0}
                    onChange={(select) => onToggleMany(filtered.map((doc) => doc.url), select)}
                  />
                ),
                className: "w-8",
                render: (doc) => (
                  <Checkbox label={`选择文档 ${doc.title ?? doc.url}`} checked={selected.has(doc.url)} onChange={(next) => onToggleDoc(doc.url, next)} />
                ),
              },
              {
                key: "doc",
                label: "文档",
                className: "min-w-[260px] max-w-[340px]",
                render: (doc) => (
                  <div className="min-w-0">
                    <a
                      href={doc.url}
                      target="_blank"
                      rel="noreferrer"
                      title={doc.title ?? doc.url}
                      className="inline-flex max-w-full items-center gap-1 font-medium text-ink transition-colors hover:text-accent"
                    >
                      <span className="truncate">{doc.title ?? doc.url}</span>
                      <IconExternal size={13} className="shrink-0 text-ink-4" />
                    </a>
                    {doc.title && (
                      <div className="mt-0.5 truncate font-mono text-ui-caption-md text-ink-4" title={doc.url}>
                        {doc.url.replace(/^https?:\/\//, "")}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                key: "linked",
                label: "关联法规",
                className: "whitespace-nowrap",
                render: (doc) =>
                  doc.linked_rows > 0 ? (
                    <span className="num text-ink-2" title={doc.linked_codes.join("、")}>
                      {doc.linked_rows} 条
                    </span>
                  ) : (
                    <span className="text-ink-4">未引用</span>
                  ),
              },
              { key: "status", label: "状态", className: "whitespace-nowrap", render: (doc) => <DocStatusBadge doc={doc} /> },
              {
                key: "rev",
                label: "revision",
                render: (doc) => (
                  <span className="block max-w-[96px] truncate font-mono text-ui-caption-lg text-ink-2" title={doc.revision_id ?? undefined}>
                    {doc.revision_id ?? "—"}
                  </span>
                ),
              },
              { key: "synced", label: "正文快照", className: "whitespace-nowrap", render: (doc) => <Time at={doc.synced_at} /> },
              { key: "checked", label: "最近检查", className: "whitespace-nowrap", render: (doc) => <Time at={doc.attempted_at} /> },
              {
                key: "comments",
                label: "评论",
                align: "right",
                render: (doc) => <span className={`num ${doc.comment_count > 0 ? "text-ink-2" : "text-ink-4"}`}>{doc.comment_count}</span>,
              },
              {
                key: "error",
                label: "错误",
                render: (doc) =>
                  doc.error ? (
                    <span className="block max-w-[220px] truncate text-ui-caption-lg text-hot" title={doc.error}>
                      {doc.error}
                    </span>
                  ) : (
                    <span className="text-ink-4">—</span>
                  ),
              },
              {
                key: "actions",
                label: "操作",
                className: "whitespace-nowrap",
                render: (doc) => (
                  <SiteButton
                    size="sm"
                    tone="ghost"
                    disabled={Boolean(refreshBlocked)}
                    title={refreshBlocked ?? "仅刷新这篇文档"}
                    onClick={() => onRefreshOne(doc.url)}
                  >
                    刷新
                  </SiteButton>
                ),
              },
            ]}
          />
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2.5 text-ui-caption-lg text-ink-3">
          <span className="num">
            共 {filtered.length} 篇{filtered.length !== docs.length || total !== docs.length ? `（全部 ${total} 篇）` : ""}
          </span>
          <span className="num">已选 {selected.size} 篇</span>
        </div>
      </Card>
    </div>
  );
}
