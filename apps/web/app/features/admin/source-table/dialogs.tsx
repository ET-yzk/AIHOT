// 手动刷新确认弹窗（整表 / 所选行 / 选中文档）与保存日程用的理由弹窗；文档刷新带「强制重抓正文与图片」勾选。
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AdminSourceTableDoc } from "@aihot/contracts/admin";
import { Field, Textarea } from "../ui";
import { Presence } from "../../../components/ui/Presence";
import { SiteButton } from "./parts";

export type DialogRequest =
  | { scope: "table" }
  | { scope: "rows"; recordIds: string[] }
  | { scope: "docs"; urls: string[] };

/** 与后台 ReasonDialog 同一交互，但确认/取消按钮使用全站胶囊按钮配色。 */
export function SiteReasonDialog({
  open,
  title,
  description,
  confirmLabel = "确认",
  requireReason = true,
  children,
  onClose,
  onSubmit,
  busy,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  requireReason?: boolean;
  children?: ReactNode;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<boolean | void> | boolean | void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return;
    setReason("");
    const t = setTimeout(() => ref.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <Presence show={open} motion="sheet">
      <div className="fixed inset-0 z-[75] flex items-end justify-center p-3 sm:items-center">
        <div className="sheet-backdrop absolute inset-0 bg-ink/30 backdrop-blur-[2px]" onClick={onClose} />
        <form
          role="dialog"
          aria-modal="true"
          className="sheet-panel sheet-centered relative w-full max-w-lg rounded-sheet bg-raised p-5 shadow-2xl ring-1 ring-line-strong"
          onSubmit={async (event) => {
            event.preventDefault();
            if (requireReason && !reason.trim()) return;
            const closed = await onSubmit(reason.trim());
            if (closed !== false) onClose();
          }}
        >
          <h2 className="text-ui-body-lg font-semibold text-ink">{title}</h2>
          {description && <div className="mt-1.5 text-ui-label leading-relaxed text-ink-3">{description}</div>}
          {children && <div className="mt-4 space-y-3">{children}</div>}
          {requireReason && (
            <div className="mt-4">
              <Field label="原因（写进审计记录）">
                <Textarea ref={ref} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="为什么做这个改动" rows={2} />
              </Field>
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <SiteButton tone="ghost" onClick={onClose}>
              取消
            </SiteButton>
            <SiteButton type="submit" tone="primary" busy={busy} disabled={requireReason && !reason.trim()}>
              {confirmLabel}
            </SiteButton>
          </div>
        </form>
      </div>
    </Presence>
  );
}

export function RefreshDialog({
  request,
  docs,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  request: DialogRequest | null;
  docs: AdminSourceTableDoc[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (request: DialogRequest, options: { force: boolean }) => Promise<boolean | void> | boolean | void;
}) {
  const [force, setForce] = useState(false);
  useEffect(() => {
    if (request) setForce(false);
  }, [request]);

  const count = request?.scope === "rows" ? request.recordIds.length : request?.scope === "docs" ? request.urls.length : 0;
  const title = !request
    ? ""
    : request.scope === "table"
      ? "刷新整表"
      : request.scope === "rows"
        ? `刷新所选行（${count} 行）`
        : `刷新选中文档（${count} 篇）`;
  const description = !request
    ? ""
    : request.scope === "table"
      ? "将重新读取飞书信源表全部行，并按差异更新本地镜像；同时检查全部解读链接（revision 未变不重抓正文）。"
      : request.scope === "rows"
        ? `将只重新读取选中的 ${count} 行；飞书已删除的记录会从本地移除；并刷新这些行引用的解读文档（按 revision 增量）。`
        : `将只刷新选中的 ${count} 篇文档；默认仅 revision 变化时重抓正文。`;
  const targets = request?.scope === "docs" ? docs.filter((doc) => request.urls.includes(doc.url)) : [];

  return (
    <SiteReasonDialog
      open={Boolean(request)}
      title={title}
      description={description}
      confirmLabel={request?.scope === "table" ? "刷新整表" : "开始刷新"}
      requireReason={false}
      busy={busy}
      onClose={onClose}
      onSubmit={() => {
        if (!request) return true;
        return onConfirm(request, { force: request.scope === "docs" ? force : false });
      }}
    >
      {request?.scope === "docs" && (
        <div className="rounded-tile bg-well/50 p-3 ring-1 ring-line-soft">
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={force}
              onChange={(event) => setForce(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent"
              data-testid="force-refetch"
            />
            <span className="min-w-0">
              <span className="block text-ui-label font-medium text-ink">强制重抓正文与图片</span>
              <span className="mt-0.5 block text-ui-caption leading-relaxed text-ink-4">
                忽略 revision 缓存，重新抓取正文与图片；仅建议在怀疑正文未更新或转换异常时使用
              </span>
            </span>
          </label>
          {targets.length > 0 && (
            <ul className="mt-2.5 space-y-1 border-t border-line-soft pt-2 text-ui-caption text-ink-3">
              {targets.slice(0, 5).map((doc) => (
                <li key={doc.url} className="truncate" title={doc.title ?? doc.url}>
                  {doc.title ?? doc.url}
                </li>
              ))}
              {targets.length > 5 && <li className="text-ink-4">…等共 {targets.length} 篇</li>}
            </ul>
          )}
        </div>
      )}
      {request?.scope === "rows" && (
        <p className="rounded-tile bg-well/40 px-3 py-2 text-ui-caption leading-relaxed text-ink-3">
          只处理选中的 {count} 个记录 ID；飞书返回缺失的 ID 会从本地镜像移除，其他行保持不动。
        </p>
      )}
      {error && (
        <p className="rounded-tile bg-hot-soft px-3 py-2 text-ui-label text-hot ring-1 ring-hot/25" role="alert">
          {error}
        </p>
      )}
    </SiteReasonDialog>
  );
}
