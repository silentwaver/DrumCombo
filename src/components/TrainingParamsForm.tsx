export interface ParamValues {
  targetBpm: number | null;
  startBpm: number | null;
  minutes: number | null;
  repeats: number | null;
  note: string;
}

export const emptyParams: ParamValues = {
  targetBpm: null,
  startBpm: null,
  minutes: null,
  repeats: null,
  note: "",
};

export function paramsFrom(src: Partial<ParamValues> | null | undefined): ParamValues {
  return {
    targetBpm: src?.targetBpm ?? null,
    startBpm: src?.startBpm ?? null,
    minutes: src?.minutes ?? null,
    repeats: src?.repeats ?? null,
    note: src?.note ?? "",
  };
}

const FIELD = "bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs text-zinc-200";

/** Per-score training params; kept apart from the score body so plans never mutate a DrumScore. */
export default function TrainingParamsForm({
  value,
  onChange,
  layout = "grid",
}: {
  value: ParamValues;
  onChange: (v: ParamValues) => void;
  layout?: "grid" | "row";
}) {
  const num = (v: number | null) => (v === null ? "" : String(v));
  const setNum = (key: "targetBpm" | "startBpm" | "minutes" | "repeats") => (raw: string) => {
    const t = raw.trim();
    const n = Number(t);
    onChange({ ...value, [key]: t === "" || !Number.isFinite(n) ? null : n });
  };

  if (layout === "row") {
    return (
      <div className="flex items-center gap-2">
        <label className="text-[10px] text-zinc-500 flex items-center gap-1">
          目标<input value={num(value.targetBpm)} onChange={(e) => setNum("targetBpm")(e.target.value)} className={`${FIELD} w-14`} placeholder="—" />
        </label>
        <label className="text-[10px] text-zinc-500 flex items-center gap-1">
          起始<input value={num(value.startBpm)} onChange={(e) => setNum("startBpm")(e.target.value)} className={`${FIELD} w-14`} placeholder="—" />
        </label>
        <label className="text-[10px] text-zinc-500 flex items-center gap-1">
          分钟<input value={num(value.minutes)} onChange={(e) => setNum("minutes")(e.target.value)} className={`${FIELD} w-14`} placeholder="—" />
        </label>
        <label className="text-[10px] text-zinc-500 flex items-center gap-1">
          次数<input value={num(value.repeats)} onChange={(e) => setNum("repeats")(e.target.value)} className={`${FIELD} w-14`} placeholder="—" />
        </label>
        <input
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          className={`${FIELD} flex-1`}
          placeholder="训练要求 / 备注"
        />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-4 gap-2">
      <label className="text-[11px] text-zinc-500">
        目标 BPM
        <input value={num(value.targetBpm)} onChange={(e) => setNum("targetBpm")(e.target.value)} className={`${FIELD} mt-1 w-full`} placeholder="不限" />
      </label>
      <label className="text-[11px] text-zinc-500">
        起始 BPM
        <input value={num(value.startBpm)} onChange={(e) => setNum("startBpm")(e.target.value)} className={`${FIELD} mt-1 w-full`} placeholder="用鼓谱原速" />
      </label>
      <label className="text-[11px] text-zinc-500">
        预计时长（分钟）
        <input value={num(value.minutes)} onChange={(e) => setNum("minutes")(e.target.value)} className={`${FIELD} mt-1 w-full`} placeholder="不限" />
      </label>
      <label className="text-[11px] text-zinc-500">
        目标重复次数
        <input value={num(value.repeats)} onChange={(e) => setNum("repeats")(e.target.value)} className={`${FIELD} mt-1 w-full`} placeholder="不限" />
      </label>
      <label className="text-[11px] text-zinc-500 col-span-4">
        训练要求 / 备注
        <input
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          className={`${FIELD} mt-1 w-full`}
          placeholder="如：注意重音移位，先慢后快"
        />
      </label>
    </div>
  );
}
