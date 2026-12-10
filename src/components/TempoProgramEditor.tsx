import Switch from "./Switch";
import { ProgramEnd, StepKind, TempoProgram, TempoStep } from "../lib/types";

export default function TempoProgramEditor({
  value,
  onChange,
}: {
  value: TempoProgram | null;
  onChange: (v: TempoProgram | null) => void;
}) {
  const prog: TempoProgram =
    value ?? { steps: [], end: "hold", stopAtBpm: null };

  function set(next: TempoProgram | null) {
    onChange(next);
  }

  function setStep(i: number, patch: Partial<TempoStep>) {
    set({ ...prog, steps: prog.steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)) });
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <Switch
          checked={value !== null}
          onChange={(on) => set(on ? (prog.steps.length ? prog : { ...prog, steps: [{ kind: "seconds", value: 30, delta: 5, repeat: 1 }] }) : null)}
          label="启用自动变速程序"
        />
        {value !== null && (
          <>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              结束后
              <select
                value={prog.end}
                onChange={(e) => set({ ...prog, end: e.target.value as ProgramEnd })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs"
              >
                <option value="loop">循环步骤</option>
                <option value="hold">保持末速继续</option>
                <option value="stop">停止播放</option>
              </select>
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              到达 BPM 停止
              <input
                type="number"
                value={prog.stopAtBpm ?? ""}
                placeholder="不限"
                onChange={(e) => set({ ...prog, stopAtBpm: e.target.value === "" ? null : +e.target.value })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs w-20"
              />
            </label>
            <button
              onClick={() => set({ ...prog, steps: [...prog.steps, { kind: "measures", value: 4, delta: 5, repeat: 1 }] })}
              className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700"
            >
              ＋ 步骤
            </button>
          </>
        )}
      </div>

      {value !== null && (
        <ul className={`space-y-1.5 ${prog.steps.length > 5 ? "max-h-44 overflow-y-auto overflow-x-hidden" : ""}`}>
          {prog.steps.map((s, i) => (
            <li key={i} className="flex items-center gap-1.5 text-xs">
              <span className="text-zinc-600 w-5 text-right">{i + 1}.</span>
              <select
                value={s.kind}
                onChange={(e) => setStep(i, { kind: e.target.value as StepKind })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1"
              >
                <option value="measures">小节后</option>
                <option value="seconds">秒后</option>
              </select>
              <input
                type="number"
                min={0.5}
                step={0.5}
                value={s.value}
                onChange={(e) => setStep(i, { value: +e.target.value })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 w-16"
              />
              <select
                value={s.delta >= 0 ? "+" : "-"}
                onChange={(e) => setStep(i, { delta: Math.abs(s.delta) * (e.target.value === "+" ? 1 : -1) })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1"
              >
                <option value="+">提速</option>
                <option value="-">降速</option>
              </select>
              <input
                type="number"
                min={1}
                value={Math.abs(s.delta)}
                onChange={(e) => setStep(i, { delta: (+e.target.value || 1) * (s.delta >= 0 ? 1 : -1) })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 w-12"
              />
              <span className="text-zinc-500">BPM</span>
              <span className="text-zinc-600">循环</span>
              <input
                type="number"
                min={1}
                value={s.repeat ?? 1}
                onChange={(e) => setStep(i, { repeat: Math.max(1, +e.target.value || 1) })}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 w-10"
              />
              <span className="text-zinc-500">次</span>
              <button
                onClick={() => set({ ...prog, steps: prog.steps.filter((_, idx) => idx !== i) })}
                className="ml-auto text-zinc-500 hover:text-red-400 px-1.5"
              >
                ✕
              </button>
            </li>
          ))}
          {prog.steps.length === 0 && <li className="text-xs text-zinc-600">无步骤：添加如「30 秒后 +5 BPM」</li>}
        </ul>
      )}
    </div>
  );
}
