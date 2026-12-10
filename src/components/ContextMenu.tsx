import { useEffect, useRef } from "react";

export interface MenuEntry {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  separator?: boolean;
  disabled?: boolean;
}

export default function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);

  // clamp into viewport
  const style: React.CSSProperties = { left: Math.min(x, window.innerWidth - 220), top: Math.min(y, window.innerHeight - items.length * 30 - 12) };

  return (
    <div
      ref={ref}
      style={style}
      className="fixed z-50 min-w-48 bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl py-1 text-sm"
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="my-1 border-t border-zinc-800" />
        ) : (
          <button
            key={i}
            disabled={it.disabled}
            onClick={() => { it.onClick?.(); onClose(); }}
            className={`w-full text-left px-3 py-1.5 disabled:opacity-40 ${
              it.danger ? "text-red-300 hover:bg-red-900/40" : "text-zinc-200 hover:bg-zinc-800"
            }`}
          >
            {it.label}
          </button>
        ),
      )}
    </div>
  );
}
