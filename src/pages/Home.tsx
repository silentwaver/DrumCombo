import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  PracticeEntry,
  getSetting,
  practiceDelete,
  practiceList,
  practiceLog,
  practiceStats,
  practiceUpdate,
  progressList,
  setSetting,
} from "../lib/backend";
import Switch from "../components/Switch";
import { Card, PageHeader } from "../components/ui";
import { SHOW_ANALYSIS } from "../lib/flags";

interface PlanItem { id: number; text: string; done: boolean }
interface Plan { date: string; items: PlanItem[] }

const KIND_LABELS: Record<string, string> = {
  metronome: "节拍器", score: "鼓谱", course: "课程", midi: "MIDI", free: "自由练习",
};

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function Home() {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<PracticeEntry[]>([]);
  const [daily, setDaily] = useState<{ date: string; minutes: number }[]>([]);
  const [doneSections, setDoneSections] = useState(0);
  const [goal, setGoal] = useState(30);
  const [plan, setPlan] = useState<Plan>({ date: dayKey(new Date()), items: [] });
  const [planInput, setPlanInput] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editMinutes, setEditMinutes] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addKind, setAddKind] = useState("free");
  const [addMinutes, setAddMinutes] = useState(30);
  const [addDetail, setAddDetail] = useState("");

  async function reload() {
    const [list, stats, prog] = await Promise.all([
      practiceList(500),
      practiceStats(),
      progressList(),
    ]);
    setEntries(list);
    setDaily(stats.dailyLast30);
    setDoneSections(prog.filter((p) => p.status === "done").length);
  }

  useEffect(() => {
    reload().catch(() => {});
    getSetting("practice.daily_goal_minutes").then((v) => v && setGoal(+v || 30)).catch(() => {});
    getSetting("practice.today_plan").then((v) => {
      if (!v) return;
      try {
        const p = JSON.parse(v) as Plan;
        setPlan(p.date === dayKey(new Date()) ? p : { date: dayKey(new Date()), items: [] });
      } catch { /* ignore */ }
    }).catch(() => {});
  }, []);

  function savePlan(next: Plan) {
    setPlan(next);
    setSetting("practice.today_plan", JSON.stringify(next)).catch(() => {});
  }

  const today = dayKey(new Date());
  const stats = useMemo(() => {
    const mins = (from: Date) =>
      entries
        .filter((e) => new Date(e.startedAt) >= from)
        .reduce((a, e) => a + e.minutes, 0);
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 6 * 86400000); weekAgo.setHours(0, 0, 0, 0);
    const monthAgo = new Date(now.getTime() - 29 * 86400000); monthAgo.setHours(0, 0, 0, 0);
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);

    const daySet = new Set(entries.filter((e) => e.minutes > 0).map((e) => dayKey(new Date(e.startedAt))));
    let streak = 0;
    for (let i = 0; ; i++) {
      const d = new Date(now.getTime() - i * 86400000);
      if (daySet.has(dayKey(d))) streak++;
      else if (i === 0 && daySet.has(dayKey(new Date(now.getTime() - 86400000)))) continue;
      else break;
    }
    return {
      today: mins(todayStart),
      week: mins(weekAgo),
      month: mins(monthAgo),
      streak,
      total: entries.reduce((a, e) => a + e.minutes, 0),
    };
  }, [entries]);

  const goalRate = goal > 0 ? Math.min(100, (stats.today / goal) * 100) : 0;
  const last14 = useMemo(() => {
    const map = new Map(daily.map((d) => [d.date, d.minutes]));
    const out: { date: string; minutes: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = dayKey(new Date(Date.now() - i * 86400000));
      out.push({ date: d, minutes: map.get(d) ?? 0 });
    }
    return out;
  }, [daily]);
  const max14 = Math.max(1, ...last14.map((d) => d.minutes));

  async function saveGoal(v: number) {
    setGoal(v);
    await setSetting("practice.daily_goal_minutes", String(v)).catch(() => {});
  }

  async function commitEdit(id: number) {
    await practiceUpdate(id, { minutes: editMinutes }).catch(() => {});
    setEditId(null);
    reload().catch(() => {});
  }

  return (
    <>
      <PageHeader title="练习总览" subtitle="练习数据仪表盘" />
      <div className="p-6 space-y-5 max-w-6xl">
        {/* KPI row */}
        <div className="grid grid-cols-5 gap-4">
          <Card>
            <div className="text-3xl font-bold text-violet-300 tabular-nums">{stats.today.toFixed(0)}</div>
            <div className="text-xs text-zinc-500 mt-1">今日练习（分钟）</div>
            <div className="mt-2 h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div className="h-full bg-violet-500 transition-all" style={{ width: `${goalRate}%` }} />
            </div>
            <div className="text-[10px] text-zinc-600 mt-1">目标 {goal} 分钟 · 完成 {goalRate.toFixed(0)}%</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold tabular-nums">{stats.week.toFixed(0)}</div>
            <div className="text-xs text-zinc-500 mt-1">本周（分钟）</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold tabular-nums">{stats.month.toFixed(0)}</div>
            <div className="text-xs text-zinc-500 mt-1">本月（分钟）</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold text-emerald-400 tabular-nums">{stats.streak}</div>
            <div className="text-xs text-zinc-500 mt-1">连续练习天数</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold tabular-nums">{doneSections}</div>
            <div className="text-xs text-zinc-500 mt-1">已完成课程小节</div>
          </Card>
        </div>

        <div className="grid grid-cols-[1.5fr_1fr] gap-5">
          {/* chart + recent */}
          <div className="space-y-5">
            <Card title="近 14 天练习时长">
              <div className="flex items-end gap-1.5 h-28">
                {last14.map((d) => (
                  <div key={d.date} className="flex-1 flex flex-col items-center gap-1 group">
                    <div
                      className={`w-full rounded-t ${d.date === today ? "bg-violet-400" : "bg-violet-600/70"} group-hover:bg-violet-400`}
                      style={{ height: `${Math.max(2, (d.minutes / max14) * 100)}%` }}
                      title={`${d.date}：${d.minutes.toFixed(1)} 分钟`}
                    />
                    <span className="text-[8px] text-zinc-600">{d.date.slice(8)}</span>
                  </div>
                ))}
              </div>
            </Card>

            <Card
              title={
                <span className="flex items-center gap-3">
                  近期练习记录
                  <button onClick={() => setAddOpen((v) => !v)} className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300">
                    {addOpen ? "收起" : "＋ 手动新增"}
                  </button>
                </span>
              }
            >
              {addOpen && (
                <div className="flex flex-wrap gap-2 mb-3 pb-3 border-b border-zinc-800">
                  <select value={addKind} onChange={(e) => setAddKind(e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
                    {Object.entries(KIND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  <input type="number" min={1} max={600} value={addMinutes} onChange={(e) => setAddMinutes(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs w-20" />
                  <input value={addDetail} onChange={(e) => setAddDetail(e.target.value)} placeholder="备注（可选）" className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs flex-1 min-w-32" />
                  <button
                    onClick={async () => {
                      if (addBusy) return;
                      setAddBusy(true);
                      try {
                        await practiceLog(addKind, addDetail || null, null, addMinutes);
                        setAddOpen(false); setAddDetail("");
                        reload();
                      } finally {
                        setAddBusy(false);
                      }
                    }}
                    disabled={addBusy}
                    className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
                  >
                    保存
                  </button>
                </div>
              )}
              {entries.length === 0 ? (
                <p className="text-sm text-zinc-600">暂无记录——使用节拍器/鼓谱/课程后自动记录，或手动新增。</p>
              ) : (
                <ul className="space-y-1 max-h-64 overflow-y-auto pr-1">
                  {entries.slice(0, 30).map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-2 text-sm border-b border-zinc-800/60 py-1.5">
                      <span className="truncate">
                        <span className="text-violet-300">{KIND_LABELS[e.kind] ?? e.kind}</span>
                        {e.detail && <span className="text-zinc-400"> · {e.detail}</span>}
                      </span>
                      {editId === e.id ? (
                        <span className="flex items-center gap-1.5 shrink-0">
                          <input type="number" value={editMinutes} onChange={(ev) => setEditMinutes(+ev.target.value)} className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-0.5 text-xs w-16" />
                          <button onClick={() => commitEdit(e.id)} className="text-[11px] px-2 py-0.5 rounded bg-emerald-700 text-white">保存</button>
                          <button onClick={() => setEditId(null)} className="text-[11px] px-2 py-0.5 rounded bg-zinc-800">取消</button>
                        </span>
                      ) : (
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-zinc-500 text-xs tabular-nums">{e.minutes.toFixed(0)} 分 · {new Date(e.startedAt).toLocaleString()}</span>
                          <button onClick={() => { setEditId(e.id); setEditMinutes(Math.round(e.minutes)); }} className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700">改</button>
                          <button onClick={async () => { await practiceDelete(e.id); reload(); }} className="text-[11px] px-1.5 py-0.5 rounded bg-red-900/40 hover:bg-red-800/60 text-red-300">删</button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {/* right column: quick entries + plan + goal */}
          <div className="space-y-5">
            <Card title="快捷入口">
              <div className="grid grid-cols-2 gap-2">
                {[
                  { to: "/metronome", label: "节拍器", icon: "♩" },
                  { to: "/repo?tab=courses", label: "课程学习", icon: "▤" },
                  { to: "/scores", label: "鼓谱练习", icon: "𝄢" },
                  ...(SHOW_ANALYSIS ? [{ to: "/analysis", label: "音频分析", icon: "∿" }] : [{ to: "/practice", label: "练习记录", icon: "◷" }]),
                ].map((q) => (
                  <button
                    key={q.to}
                    onClick={() => navigate(q.to)}
                    className="py-4 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-violet-500 hover:bg-violet-500/10 transition-colors flex flex-col items-center gap-1.5"
                  >
                    <span className="text-xl text-violet-300">{q.icon}</span>
                    <span className="text-sm text-zinc-300">{q.label}</span>
                  </button>
                ))}
              </div>
            </Card>

            <Card title="今日练习计划">
              <div className="flex gap-2 mb-3">
                <input
                  value={planInput}
                  onChange={(e) => setPlanInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && planInput.trim()) {
                      savePlan({ ...plan, items: [...plan.items, { id: Date.now(), text: planInput.trim(), done: false }] });
                      setPlanInput("");
                    }
                  }}
                  placeholder="添加计划项，回车确认"
                  className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              {plan.items.length === 0 ? (
                <p className="text-xs text-zinc-600">今天还没有计划。例如：「warmup 第 1 节 @120BPM」「十六分单击 10 分钟」。</p>
              ) : (
                <ul className="space-y-1.5">
                  {plan.items.map((it) => (
                    <li key={it.id} className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={it.done}
                        onChange={() => savePlan({ ...plan, items: plan.items.map((x) => (x.id === it.id ? { ...x, done: !x.done } : x)) })}
                      />
                      <span className={it.done ? "line-through text-zinc-600 flex-1" : "flex-1 text-zinc-300"}>{it.text}</span>
                      <button
                        onClick={() => savePlan({ ...plan, items: plan.items.filter((x) => x.id !== it.id) })}
                        className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-red-900/50 text-zinc-500 hover:text-red-300"
                      >
                        删
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {plan.items.length > 0 && (
                <div className="text-[11px] text-zinc-600 mt-2">
                  完成 {plan.items.filter((i) => i.done).length}/{plan.items.length}
                </div>
              )}
            </Card>

            <Card title="每日目标">
              <div className="flex items-center gap-2">
                <input
                  type="number" min={5} max={600} value={goal}
                  onChange={(e) => saveGoal(Math.max(5, Math.min(600, +e.target.value || 30)))}
                  className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm w-20"
                />
                <span className="text-xs text-zinc-500">分钟 / 天（保存于本地设置）</span>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}
