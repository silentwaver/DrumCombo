import { useEffect, useRef } from "react";

/**
 * Popover anchored above its trigger button (ant-design style):
 * panel floats above with a small arrow, closes on outside click / Esc.
 * Wrap the trigger in a `relative` container and render this inside it.
 */
export default function Popover({
  open,
  onClose,
  children,
  width = 380,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      ref={ref}
      className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 z-40 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-4"
      style={{ width }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="absolute -bottom-[5px] left-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-zinc-900 border-r border-b border-zinc-700" />
      {children}
    </div>
  );
}
