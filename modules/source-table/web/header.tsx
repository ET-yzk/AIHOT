// 法规详情页三个标签共用的滚动收缩头部：滚动超过阈值后大标题与徽章行平滑收进编号行，
// 标签随之上移；滚动时底部渐隐过渡避免内容被生硬裁切。
import { useEffect, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { IconExternal } from "../../../apps/web/app/components/icons";
import { PillTabs, type TabItem } from "../../../apps/web/app/components/ui/Tabs";
import { LifecycleBadge, NeutralBadge } from "./parts.tsx";
import { nextCollapsedState } from "./header-state.ts";

export interface DetailHeaderProps {
  code: string | null;
  title: string;
  lifecycle: string | null;
  certType: string | null;
  region: string | null;
  originUrl: string | null;
  tabs: TabItem[];
  activeTab: string;
  /** 当前标签页的滚动容器；切换标签时会在同一次渲染里换绑到新的容器。 */
  scrollRef: RefObject<HTMLDivElement | null>;
  /** slug + 当前标签；变化时重置收缩状态并重新监听新的滚动容器。 */
  resetKey: string;
}

export function DetailHeader({
  code,
  title,
  lifecycle,
  certType,
  region,
  originUrl,
  tabs,
  activeTab,
  scrollRef,
  resetKey,
}: DetailHeaderProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const collapsedRef = useRef(false);
  const expandedBoxRef = useRef<HTMLDivElement>(null);
  const expandedHeightRef = useRef(0);

  useEffect(() => {
    collapsedRef.current = false;
    setCollapsed(false);
    setScrolled(false);
    const scroller = scrollRef.current;
    if (!scroller) return;
    let raf = 0;
    const measure = () => {
      const height = expandedBoxRef.current?.getBoundingClientRect().height ?? 0;
      if (!collapsedRef.current && height > 0) expandedHeightRef.current = height;
    };
    const update = () => {
      raf = 0;
      const top = scroller.scrollTop;
      setScrolled(top > 2);
      const next = nextCollapsedState({ collapsed: collapsedRef.current, top, expandedHeight: expandedHeightRef.current });
      if (next !== collapsedRef.current) {
        collapsedRef.current = next;
        setCollapsed(next);
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onResize = () => {
      measure();
      update();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    if (observer && expandedBoxRef.current) observer.observe(expandedBoxRef.current);
    measure();
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollRef, resetKey]);

  useEffect(() => {
    if (collapsed) return;
    const height = expandedBoxRef.current?.getBoundingClientRect().height ?? 0;
    if (height > 0) expandedHeightRef.current = height;
  }, [collapsed, resetKey, title]);

  return (
    <div className="relative z-20 shrink-0 bg-bg">
      <Link to="/sources" className="inline-flex items-center gap-1 text-ui-caption-lg text-ink-4 hover:text-accent">‹ 返回法规信源</Link>

      <header data-collapsed={collapsed ? "true" : "false"} className={`transition-[margin] duration-300 ease-out ${collapsed ? "mt-2" : "mt-3"}`}>
        <div
          aria-hidden={collapsed}
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${collapsed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"}`}
        >
          <div ref={expandedBoxRef} className="min-h-0 overflow-hidden">
            <p className="num text-ui-caption-lg text-ink-3">{code ?? "—"}</p>
            <h1 className="mt-1 text-ui-title-2 font-semibold leading-[1.3] text-ink">{title}</h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-ui-label text-ink-3">
              <LifecycleBadge value={lifecycle} size="lg" />
              <NeutralBadge value={certType} size="lg" />
              <span>{region ?? "—"}</span>
              {originUrl ? (
                <a
                  href={originUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  tabIndex={collapsed ? -1 : undefined}
                  className="inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line-strong bg-surface px-2.5 text-ui-label font-medium leading-none text-ink-2 transition-colors hover:border-accent hover:text-accent"
                >
                  打开原文
                  <IconExternal size={13} className="shrink-0" />
                </a>
              ) : null}
            </div>
          </div>
        </div>

        <div
          aria-hidden={!collapsed}
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${collapsed ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="flex h-[22px] items-center gap-2 text-ui-caption-lg text-ink-3">
              <span className="num shrink-0 whitespace-nowrap">{code ?? "—"}</span>
              <span className="min-w-0 flex-1 truncate text-ui-caption-lg font-medium text-ink" title={title}>{title}</span>
              <span className="flex shrink-0 items-center gap-1.5">
                <LifecycleBadge value={lifecycle} />
                <NeutralBadge value={certType} />
                <span className="whitespace-nowrap">{region ?? "—"}</span>
                {collapsed && originUrl ? (
                  <a
                    href={originUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-line-strong bg-surface px-2 text-ui-caption-sm font-medium leading-none text-ink-2 transition-colors hover:border-accent hover:text-accent"
                  >
                    打开原文
                    <IconExternal size={11} className="shrink-0" />
                  </a>
                ) : null}
              </span>
            </div>
          </div>
        </div>
      </header>

      <div className={`transition-[margin] duration-300 ease-out ${collapsed ? "mt-2" : "mt-5"}`}>
        <PillTabs items={tabs} active={activeTab} layoutId="source-detail-tab" label="法规详情" size="md" />
      </div>

      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-full z-20 h-6 bg-gradient-to-b from-bg to-transparent transition-opacity duration-300 ${scrolled ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}
