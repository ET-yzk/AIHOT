// 信源行详情抽屉：从右侧滑入，窄屏全宽；展示基本信息、两侧解读及关联文档状态，支持刷新此行。
import type { AdminSourceTableDoc, AdminSourceTableRow } from "@aihot/contracts/admin";
import { KV, Time } from "../ui";
import { IconClose, IconExternal } from "../../../components/icons";
import { DocStatusBadge, InterpretationBadge, LifecycleBadge, SECONDARY_LINK_CLASS, SiteButton } from "./parts";

function InterpretationBlock({
  label,
  state,
  url,
  doc,
}: {
  label: string;
  state: string | null;
  url: string | null;
  doc: AdminSourceTableDoc | null;
}) {
  return (
    <div className="rounded-tile bg-well/40 p-3 ring-1 ring-line-soft">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ui-caption-lg font-medium text-ink-3">{label}</span>
        <InterpretationBadge state={state} />
      </div>
      {url ? (
        <>
          <div className="mt-1.5">
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ui-label font-medium text-accent hover:underline">
              打开飞书文档
              <IconExternal size={13} />
            </a>
          </div>
          <div className="mt-0.5 break-all font-mono text-ui-caption-md text-ink-4">{url}</div>
          {doc ? (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-caption text-ink-3">
                <DocStatusBadge doc={doc} />
                <span className="font-mono">revision {doc.revision_id ?? "—"}</span>
                <span>
                  最近同步 <Time at={doc.synced_at} />
                </span>
              </div>
              {doc.error && (
                <p className="mt-1 line-clamp-2 text-ui-caption text-hot" title={doc.error}>
                  {doc.error}
                </p>
              )}
            </>
          ) : (
            <p className="mt-1.5 text-ui-caption text-ink-4">本地暂无该文档的快照记录</p>
          )}
        </>
      ) : (
        <div className="mt-1.5 text-ui-label text-ink-4">—</div>
      )}
    </div>
  );
}

export function RowDrawer({
  row,
  open,
  docs,
  refreshBlocked,
  onClose,
  onRefresh,
}: {
  row: AdminSourceTableRow | null;
  open: boolean;
  docs: AdminSourceTableDoc[];
  refreshBlocked: string | null;
  onClose: () => void;
  onRefresh: (recordId: string) => void;
}) {
  if (!row) return null;
  const regulationDoc = row.regulation_interpretation_url ? (docs.find((doc) => doc.url === row.regulation_interpretation_url) ?? null) : null;
  const businessDoc = row.business_interpretation_url ? (docs.find((doc) => doc.url === row.business_interpretation_url) ?? null) : null;

  return (
    <div className={`fixed inset-0 z-[70] ${open ? "pointer-events-auto" : "pointer-events-none"}`} aria-hidden={!open} data-testid="row-drawer">
      <div
        className={`absolute inset-0 bg-ink/30 backdrop-blur-[2px] transition-opacity duration-300 ${open ? "opacity-100" : "opacity-0"}`}
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="信源行详情"
        inert={open ? undefined : true}
        className={`absolute inset-y-0 right-0 flex w-full max-w-[480px] flex-col bg-raised shadow-2xl ring-1 ring-line-strong transition-transform duration-300 ease-out ${open ? "translate-x-0" : "translate-x-full"}`}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              {row.code && <span className="font-mono text-ui-caption-lg font-semibold text-ink">{row.code}</span>}
              {row.region && (
                <span className="inline-flex items-center rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption-md font-medium text-ink-3 ring-1 ring-line">{row.region}</span>
              )}
              <LifecycleBadge lifecycle={row.lifecycle} />
            </div>
            <h2 className="mt-1.5 text-ui-body-lg font-semibold leading-snug text-ink">{row.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭详情"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink"
          >
            <IconClose size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <section>
            <h3 className="text-ui-caption-lg font-semibold tracking-wide text-ink-3">基本信息</h3>
            <div className="mt-2 rounded-tile bg-well/40 p-3 ring-1 ring-line-soft">
              <KV
                items={[
                  ["飞书记录 ID", <span key="rid" className="font-mono text-ui-caption-lg">{row.record_id}</span>],
                  ["slug", <span key="slug" className="font-mono text-ui-caption-lg">{row.slug}</span>],
                  ["发布机构", row.publish_org || null],
                  ["车辆类别", row.vehicle_class || null],
                  ["发布日期", row.published_on || null],
                  ["实施日期", row.effective_on || null],
                  ["上次检查", row.checked_on || null],
                  ["更新时间", row.updated_on || null],
                  ["创建时间", row.created_on || null],
                ]}
              />
            </div>
          </section>
          <section className="mt-5">
            <h3 className="text-ui-caption-lg font-semibold tracking-wide text-ink-3">解读</h3>
            <div className="mt-2 space-y-3">
              <InterpretationBlock
                label="法规解读"
                state={row.regulation_interpretation_state}
                url={row.regulation_interpretation_url}
                doc={regulationDoc}
              />
              <InterpretationBlock
                label="业务解读"
                state={row.business_interpretation_state}
                url={row.business_interpretation_url}
                doc={businessDoc}
              />
            </div>
          </section>
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3 sm:px-5">
          <SiteButton
            tone="primary"
            disabled={Boolean(refreshBlocked)}
            title={refreshBlocked ?? "只重新读取这一行并刷新它引用的解读文档"}
            onClick={() => onRefresh(row.record_id)}
          >
            刷新此行
          </SiteButton>
          <a href={`/sources/${encodeURIComponent(row.slug)}`} target="_blank" rel="noreferrer" className={SECONDARY_LINK_CLASS}>
            查看站内详情
            <IconExternal size={14} />
          </a>
        </footer>
      </aside>
    </div>
  );
}
