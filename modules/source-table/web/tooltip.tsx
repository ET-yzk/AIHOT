// A minimal accessible tooltip for small inline icons: hover, keyboard focus and tap open it;
// Escape, outside pointer lands, scrolling and resizing close it. Rendered fixed so table
// scroll containers cannot clip it. Mirrors the interaction of the AI-help popover in list.tsx.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function Tooltip({
  label,
  children,
  className = "",
  buttonClassName = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
  buttonClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  const show = () => {
    const rect = button.current?.getBoundingClientRect();
    if (rect) {
      const half = 92;
      const center = rect.left + rect.width / 2;
      const left = Math.max(half + 8, Math.min(center, window.innerWidth - half - 8));
      const top = rect.bottom + 34 > window.innerHeight ? Math.max(8, rect.top - 34) : rect.bottom + 6;
      setPosition({ left, top });
    }
    setOpen(true);
  };
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onScrollOrResize = () => close();
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open]);

  return (
    <span ref={wrap} className={`relative inline-flex shrink-0 items-center ${className}`}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && document.activeElement !== button.current) close();
        }}
        onFocus={show}
        onBlur={(event) => {
          if (!wrap.current?.contains(event.relatedTarget as Node)) close();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          show();
        }}
        className={`relative inline-flex shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${buttonClassName}`}
      >
        {children}
      </button>
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        style={open && position ? { position: "fixed", left: position.left, top: position.top, transform: "translateX(-50%)" } : undefined}
        className="pointer-events-none z-50 whitespace-nowrap rounded-tile border border-line bg-surface px-2 py-1 text-ui-caption-md leading-snug text-ink-2 shadow-lg"
      >
        {label}
      </span>
    </span>
  );
}
