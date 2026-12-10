import { useEffect, useState } from "react";

/** In-app replacement for window.prompt (unreliable/blocked in WebView2). */
export default function PromptDialog({
  title,
  initial = "",
  submitLabel = "确定",
  onSubmit,
  onClose,
  secondary,
}: {
  title: string;
  initial?: string;
  submitLabel?: string;
  onSubmit: (value: string) => void | Promise<void>;
  onClose: () => void;
  secondary?: { label: string; onSubmit: (value: string) => void | Promise<void> };
}) {
  const [value, setValue] = useState(initial);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  async function submit(v: string) {
    setErr(null);
    try {
      await onSubmit(v);
    } catch (e) {
      // keep dialog open and surface backend errors (e.g. same-name conflict)
      setErr(String((e as { message?: string })?.message ?? e));
      return;
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[420px]" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-zinc-200 mb-3">{title}</h2>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && value.trim()) submit(value.trim());
          }}
          className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:border-violet-500 outline-none"
        />
        {err && <p className="text-xs text-red-400 mt-2">{err}</p>}
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
          {secondary && (
            <button
              onClick={async () => {
                setErr(null);
                try {
                  await secondary.onSubmit(value.trim());
                } catch (e) {
                  setErr(String((e as { message?: string })?.message ?? e));
                }
              }}
              disabled={!value.trim()}
              className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm"
            >
              {secondary.label}
            </button>
          )}
          <button
            onClick={() => value.trim() && submit(value.trim())}
            disabled={!value.trim()}
            className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
