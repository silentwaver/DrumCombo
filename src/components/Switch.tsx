/** Ant-Design-style toggle switch. */
export default function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <label className={`flex items-center gap-2 ${disabled ? "opacity-40 pointer-events-none" : "cursor-pointer"}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative w-10 h-5.5 rounded-full transition-colors shrink-0 ${checked ? "bg-violet-500" : "bg-zinc-700"}`}
        style={{ height: 22 }}
      >
        <span
          className={`absolute top-[2px] left-[2px] w-[18px] h-[18px] rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[18px]" : ""}`}
        />
      </button>
      {label && <span className="text-xs text-zinc-400 select-none">{label}</span>}
    </label>
  );
}
