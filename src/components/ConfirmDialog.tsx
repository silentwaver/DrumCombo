import { useEffect } from "react";

/** In-app replacement for window.confirm (non-blocking/unreliable in WebView2). */
export default function ConfirmDialog({
  title = "确认",
  message,
  confirmLabel = "删除",
  onConfirm,
  onClose,
}: {
  title?: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[380px]" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-zinc-200 mb-2">{title}</h2>
        <p className="text-sm text-zinc-400 whitespace-pre-wrap">{message}</p>
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
          <button
            onClick={() => {
              onClose();
              void onConfirm();
            }}
            className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-sm text-white"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
