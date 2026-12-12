import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import ContextMenu, { MenuEntry } from "../components/ContextMenu";
import ConfirmDialog from "../components/ConfirmDialog";
import ScorePickerDialog, { ScorePick } from "../components/ScorePickerDialog";
import TrainingParamsForm, { ParamValues, emptyParams, paramsFrom } from "../components/TrainingParamsForm";
import { Card, PageHeader } from "../components/ui";
import {
  TASK_STATUSES,
  WEEKDAY_LABELS,
  addDays,
  addMonths,
  fmtDay,
  parseIso,
  planStatusLabel,
  taskStatusColor,
  taskStatusLabel,
  todayIso,
  weekDays,
  monthGrid,
} from "../lib/training";
import {
  PlanDetail,
  PlanMeta,
  TrainingTask,
  planGet,
  planList,
  taskAdd,
  taskDelete,
  taskDuplicate,
  taskList,
  taskMove,
  taskReorder,
  taskSetStatus,
  taskUpdate,
} from "../lib/backend";

interface MenuState { x: number; y: number; items: MenuEntry[] }
type View = "month" | "week" | "day";

const INPUT = "bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200";
const BTN = "px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs";
const DRAG_MIME = "application/x-drumcombo-task";
const weekday = (s: string) => `周${WEEKDAY_LABELS[(parseIso(s).getDay() + 6) % 7]}`;

export default function Calendar() {
  const navigate = useNavigate();
  const location = useLocation();
  const [view, setView] = useState<View>("month");
  const [anchor, setAnchor] = useState(todayIso());
  const [selDate, setSelDate] = useState(todayIso());
  const [tasks, setTasks] = useState<TrainingTask[]>([]);
  const [plans, setPlans] = useState<PlanMeta[]>([]);
  const [selTask, setSelTask] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [addMenu, setAddMenu] = useState(false);
  const [planDialog, setPlanDialog] = useState<{ planId: number | null } | null>(null);
  const [scorePicker, setScorePicker] = useState(false);
  const [pendingScores, setPendingScores] = useState<ScorePick[] | null>(null);
  const [pendingParams, setPendingParams] = useState<ParamValues[]>([]);
  const [editTask, setEditTask] = useState<TrainingTask | null>(null);
  const [editParams, setEditParams] = useState<ParamValues>(emptyParams);
  const [editDate, setEditDate] = useState(todayIso());
  const [editOrig, setEditOrig] = useState<{ status: string; date: string } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);
  const dragRef = useRef<number | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 2400); };
  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));
  const mut = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const refresh = () => setTick((t) => t + 1);

  const range = useMemo(() => {
    if (view === "month") {
      const g = monthGrid(anchor);
      return { from: g.from, to: g.to, cells: g.cells };
    }
    if (view === "week") {
      const d = weekDays(anchor);
      return { from: d[0], to: d[6], cells: d };
    }
    return { from: anchor, to: anchor, cells: [anchor] };
  }, [view, anchor]);

  useEffect(() => {
    taskList(range.from, range.to).then(setTasks).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.from, range.to, tick]);

  useEffect(() => { planList().then(setPlans).catch(() => {}); }, []);

  // arriving from 训练计划「打开训练日历」
  useEffect(() => {
    const st = location.state as { planId?: number } | null;
    if (!st?.planId) return;
    setPlanDialog({ planId: st.planId });
    window.history.replaceState({}, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const byDate = useMemo(() => {
    const m = new Map<string, TrainingTask[]>();
    for (const t of tasks) {
      const arr = m.get(t.date);
      if (arr) arr.push(t);
      else m.set(t.date, [t]);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.sort - b.sort || a.id - b.id);
    return m;
  }, [tasks]);

  const dayTasks = byDate.get(selDate) ?? [];

  function shift(dir: -1 | 1) {
    const next = view === "month" ? addMonths(anchor, dir) : view === "week" ? addDays(anchor, dir * 7) : addDays(anchor, dir);
    setAnchor(next);
    setSelDate(next);
  }

  function goToday() {
    const t = todayIso();
    setAnchor(t);
    setSelDate(t);
  }

  const heading =
    view === "month"
      ? `${anchor.slice(0, 4)}年${Number(anchor.slice(5, 7))}月`
      : view === "week"
        ? `${fmtDay(range.from)} — ${fmtDay(range.to)}`
        : `${anchor.slice(0, 4)}年${fmtDay(anchor)}（${weekday(anchor)}）`;

  // ---------- drag & drop ----------
  function dragStart(e: React.DragEvent, id: number) {
    dragRef.current = id;
    e.dataTransfer.setData(DRAG_MIME, String(id));
    e.dataTransfer.effectAllowed = "move";
  }
  function dropOnDate(e: React.DragEvent, date: string) {
    e.preventDefault();
    e.stopPropagation();
    const raw = e.dataTransfer.getData(DRAG_MIME);
    const id = raw ? Number(raw) : dragRef.current;
    dragRef.current = null;
    if (!id) return;
    const t = tasks.find((x) => x.id === id);
    if (!t || t.date === date) return;
    mut(async () => {
      await taskMove(id, date);
      refresh();
      setSelDate(date);
      show(`已移动到 ${fmtDay(date)}`);
    });
  }

  function moveInDay(t: TrainingTask, dir: -1 | 1) {
    const day = byDate.get(t.date) ?? [];
    const idx = day.findIndex((x) => x.id === t.id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= day.length) return;
    const next = [...day];
    const [moved] = next.splice(idx, 1);
    next.splice(to, 0, moved);
    mut(async () => {
      await taskReorder(next.map((x) => x.id));
      refresh();
    });
  }

  function startPractice(t: TrainingTask) {
    taskSetStatus(t.id, "doing").catch(() => {});
    navigate("/scores", {
      state: { loadScoreId: t.scoreId, taskId: t.id, startBpm: t.startBpm ?? null, taskLabel: t.title },
    });
  }

  function openEdit(t: TrainingTask) {
    setEditTask(t);
    setEditParams(paramsFrom(t));
    setEditDate(t.date);
    setEditOrig({ status: t.status, date: t.date });
  }

  function taskMenu(e: React.MouseEvent, t: TrainingTask) {
    e.preventDefault();
    e.stopPropagation();
    setSelDate(t.date);
    setSelTask(t.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: `📄 ${t.title}`, disabled: true },
        { separator: true, label: "" },
        { label: "▶ 开始训练", onClick: () => startPractice(t) },
        { label: "编辑参数…", onClick: () => openEdit(t) },
        { label: "复制到今天", onClick: () => mut(async () => { await taskDuplicate(t.id, selDate); refresh(); show("已复制一条任务"); }) },
        { label: "复制（同日）", onClick: () => mut(async () => { await taskDuplicate(t.id); refresh(); }) },
        { separator: true, label: "" },
        ...TASK_STATUSES.map(([k, lbl]) => ({
          label: `　标为${lbl}`,
          disabled: t.status === k,
          onClick: () => mut(async () => { await taskSetStatus(t.id, k); refresh(); }),
        })),
        { separator: true, label: "" },
        { label: "删除任务", danger: true, onClick: () => setConfirmReq({ message: `删除 ${fmtDay(t.date)} 的训练任务「${t.title}」？`, fn: async () => { await taskDelete(t.id); refresh(); } }) },
      ],
    });
  }

  // ---------- pieces ----------
  const chip = (t: TrainingTask) => (
    <li
      key={t.id}
      draggable
      onDragStart={(e) => dragStart(e, t.id)}
      onDragEnd={() => { dragRef.current = null; }}
      onClick={(e) => { e.stopPropagation(); setSelDate(t.date); setSelTask(t.id); }}
      onDoubleClick={(e) => { e.stopPropagation(); startPractice(t); }}
      onContextMenu={(e) => taskMenu(e, t)}
      title={`${t.title}${t.planName ? ` · 计划：${t.planName}` : " · 独立任务"} · 双击开始训练 · 拖拽改期 · 右键菜单`}
      className={`text-[10px] leading-tight px-1 py-0.5 rounded truncate border-l-2 cursor-default ${
        t.planId ? "border-l-violet-400 bg-violet-500/10" : "border-l-amber-400 bg-amber-500/10"
      } ${t.status === "done" ? "opacity-50 line-through" : ""} ${t.status === "skipped" ? "opacity-40 line-through" : ""}`}
    >
      <span className="text-zinc-300">{t.title}</span>
      {t.targetBpm && <span className="text-zinc-500"> ♩{t.targetBpm}</span>}
    </li>
  );

  const card = (t: TrainingTask) => (
    <div
      key={t.id}
      draggable
      onDragStart={(e) => dragStart(e, t.id)}
      onDragEnd={() => { dragRef.current = null; }}
      onClick={() => { setSelDate(t.date); setSelTask(t.id); }}
      onDoubleClick={() => startPractice(t)}
      onContextMenu={(e) => taskMenu(e, t)}
      className={`px-2 py-1.5 rounded-lg border-l-2 cursor-default mb-1 ${
        selTask === t.id ? "bg-violet-500/20 outline outline-1 outline-violet-500/60" : "bg-zinc-950/70 hover:bg-zinc-800/70"
      } ${t.planId ? "border-l-violet-400" : "border-l-amber-400"}`}
      title="双击开始训练 · 拖拽改期 · 右键菜单"
    >
      <div className="flex items-center gap-1">
        <span className="text-xs text-zinc-200 truncate flex-1">{t.title}</span>
        <span className={`text-[9px] px-1 rounded border ${taskStatusColor(t.status)}`}>{taskStatusLabel(t.status)}</span>
      </div>
      <div className="text-[10px] text-zinc-500">
        {t.planName ? `≣ ${t.planName}` : "独立任务"} · 目标 {t.targetBpm ?? "—"} · {t.minutes ?? "—"} 分 · {t.repeats ?? "—"} 次
      </div>
    </div>
  );

  const month = anchor.slice(0, 7);
  const today = todayIso();

  return (
    <>
      <PageHeader title="训练日历" subtitle="按日安排鼓谱训练任务" />
      <div className="px-8 pt-4 pb-8 space-y-3">
        {/* ---- toolbar ---- */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm text-zinc-200 min-w-52">{heading}</span>
          <div className="flex rounded-lg overflow-hidden border border-zinc-700">
            {(["month", "week", "day"] as View[]).map((v) => (
              <button
                key={v}
                onClick={() => { setView(v); setSelDate(anchor); }}
                className={`px-3 py-1.5 text-xs ${view === v ? "bg-violet-600 text-white" : "bg-zinc-800 hover:bg-zinc-700 text-zinc-300"}`}
              >
                {v === "month" ? "月视图" : v === "week" ? "周视图" : "日视图"}
              </button>
            ))}
          </div>
          <input type="date" value={selDate} onChange={(e) => { if (e.target.value) { setAnchor(e.target.value); setSelDate(e.target.value); } }} className={`${INPUT} !py-1 !text-xs`} />
          <div className="flex-1" />
          <div className="relative">
            <button onClick={() => setAddMenu((v) => !v)} disabled={busy} className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white">
              ＋ 添加训练
            </button>
            {addMenu && (
              <div className="absolute right-0 mt-1 w-52 bg-zinc-900 border border-zinc-700 rounded-lg shadow-2xl py-1 z-40">
                <button className="w-full text-left px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800" onClick={() => { setAddMenu(false); setPlanDialog({ planId: null }); }}>
                  ≣ 从训练计划添加…
                </button>
                <button className="w-full text-left px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800" onClick={() => { setAddMenu(false); setScorePicker(true); }}>
                  📄 单独添加鼓谱…
                </button>
              </div>
            )}
          </div>
        </div>

        {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">{err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button></div>}

        <div className="flex gap-4 items-start">
          {/* ---- left: month nav + plans + shortcuts ---- */}
          <div className="w-56 shrink-0 space-y-3">
            <Card>
              <div className="flex items-center justify-between">
                <button onClick={() => shift(-1)} className={BTN} title={view === "month" ? "上个月" : view === "week" ? "上一周" : "上一天"}>◀</button>
                <span className="text-xs text-zinc-300">{anchor.slice(0, 4)}年{Number(anchor.slice(5, 7))}月</span>
                <button onClick={() => shift(1)} className={BTN} title={view === "month" ? "下个月" : view === "week" ? "下一周" : "下一天"}>▶</button>
              </div>
              <button onClick={goToday} className={`${BTN} w-full mt-2`}>今天</button>
            </Card>

            <Card>
              <h3 className="text-xs text-zinc-400 mb-2">训练计划</h3>
              <ul className="space-y-1 max-h-56 overflow-y-auto">
                {plans.map((p) => (
                  <li key={p.id}>
                    <button
                      onClick={() => setPlanDialog({ planId: p.id })}
                      className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-zinc-800/70 text-xs text-zinc-300"
                      title="勾选要排入日历的鼓谱"
                    >
                      ≣ {p.name}
                      <span className="block text-[10px] text-zinc-600">{p.scoreCount} 谱 · {planStatusLabel(p.status)}</span>
                    </button>
                  </li>
                ))}
                {plans.length === 0 && <li className="text-[10px] text-zinc-600 py-2">还没有训练计划</li>}
              </ul>
              <button onClick={() => navigate("/plans")} className={`${BTN} w-full mt-2`}>管理训练计划</button>
            </Card>

            <Card>
              <h3 className="text-xs text-zinc-400 mb-2">快捷操作</h3>
              <div className="space-y-1">
                <button onClick={() => setPlanDialog({ planId: null })} className={`${BTN} w-full`}>＋ 从计划添加</button>
                <button onClick={() => setScorePicker(true)} className={`${BTN} w-full`}>＋ 单独添加鼓谱</button>
              </div>
            </Card>
          </div>

          {/* ---- main ---- */}
          <div className="flex-1 min-w-0">
            {view === "month" && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3">
                <div className="grid grid-cols-7 gap-1 mb-1">
                  {WEEKDAY_LABELS.map((w) => <div key={w} className="text-[11px] text-zinc-500 text-center">周{w}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {range.cells.map((d) => {
                    const list = byDate.get(d) ?? [];
                    const done = list.filter((t) => t.status === "done").length;
                    return (
                      <div
                        key={d}
                        onClick={() => setSelDate(d)}
                        onDoubleClick={() => { setAnchor(d); setSelDate(d); setView("day"); }}
                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
                        onDrop={(e) => dropOnDate(e, d)}
                        className={`min-h-24 rounded-lg border p-1 cursor-default ${d.slice(0, 7) === month ? "bg-zinc-950/40" : "bg-black/30 opacity-60"} ${
                          selDate === d ? "border-violet-500/60" : "border-zinc-800 hover:border-zinc-700"
                        }`}
                        title={`${fmtDay(d)} · ${list.length} 个任务 · 双击进入日视图`}
                      >
                        <div className="flex items-center justify-between">
                          <span className={`text-[11px] ${d === today ? "text-violet-300 font-bold" : "text-zinc-500"}`}>{Number(d.slice(8, 10))}</span>
                          {list.length > 0 && <span className="text-[9px] text-zinc-600">{done}/{list.length}</span>}
                        </div>
                        <ul className="space-y-0.5 mt-0.5">
                          {list.slice(0, 3).map(chip)}
                          {list.length > 3 && <li className="text-[9px] text-zinc-600 pl-1">+{list.length - 3} 更多</li>}
                        </ul>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[11px] text-zinc-600 mt-2">
                  <span className="inline-block w-2 h-2 border-l-2 border-l-violet-400 mr-1" />计划任务
                  <span className="inline-block w-2 h-2 border-l-2 border-l-amber-400 ml-3 mr-1" />独立鼓谱任务 · 拖拽任务到其他日期可改期 · 双击日期进入日视图
                </p>
              </div>
            )}

            {view === "week" && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3">
                <div className="grid grid-cols-7 gap-2">
                  {range.cells.map((d) => {
                    const list = byDate.get(d) ?? [];
                    return (
                      <div
                        key={d}
                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
                        onDrop={(e) => dropOnDate(e, d)}
                        onClick={() => setSelDate(d)}
                        className={`rounded-lg border p-1.5 min-h-72 ${selDate === d ? "border-violet-500/60 bg-zinc-950/60" : "border-zinc-800 bg-zinc-950/30"}`}
                      >
                        <div className={`text-[11px] mb-1 ${d === today ? "text-violet-300 font-bold" : "text-zinc-500"}`}>
                          {weekday(d)} {fmtDay(d)}
                        </div>
                        {list.map(card)}
                        {list.length === 0 && <div className="text-[10px] text-zinc-700 text-center py-6">拖到此处</div>}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {view === "day" && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-zinc-200">{fmtDay(selDate)}（{weekday(selDate)}） · {dayTasks.length} 个任务</h3>
                  <span className="text-[11px] text-zinc-500">↑↓ 调整顺序 · 双击开始训练</span>
                </div>
                <ul className="space-y-1">
                  {dayTasks.map((t, i) => (
                    <li key={t.id}>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-zinc-600 w-5 text-right">{i + 1}</span>
                        <button className="text-zinc-500 hover:text-zinc-200 text-xs" disabled={i === 0} onClick={() => moveInDay(t, -1)}>↑</button>
                        <button className="text-zinc-500 hover:text-zinc-200 text-xs" disabled={i === dayTasks.length - 1} onClick={() => moveInDay(t, 1)}>↓</button>
                        <div className="flex-1 min-w-0">{card(t)}</div>
                      </div>
                    </li>
                  ))}
                  {dayTasks.length === 0 && <li className="text-xs text-zinc-600 py-8 text-center">这一天没有训练任务——右上角「＋ 添加训练」</li>}
                </ul>
              </div>
            )}
          </div>

          {/* ---- right: selected date ---- */}
          <div className="w-80 shrink-0 bg-zinc-900 border border-zinc-800 rounded-xl p-4 max-h-[74vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-zinc-200">{fmtDay(selDate)}（{weekday(selDate)}）</h3>
              <span className="text-[11px] text-zinc-500">
                {dayTasks.length} 任务 · 预计 {Math.round(dayTasks.reduce((a, t) => a + (t.minutes ?? 0), 0))} 分
              </span>
            </div>
            <ul className="space-y-2">
              {dayTasks.map((t, i) => (
                <li
                  key={t.id}
                  onClick={() => setSelTask(t.id)}
                  onContextMenu={(e) => taskMenu(e, t)}
                  className={`rounded-lg border p-2 cursor-default ${selTask === t.id ? "border-violet-500/60 bg-violet-500/10" : "border-zinc-800 bg-zinc-950/60"}`}
                >
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-zinc-600">{i + 1}</span>
                    <span className="text-xs text-zinc-200 truncate flex-1">{t.title}</span>
                    <span className={`text-[9px] px-1 rounded border ${taskStatusColor(t.status)}`}>{taskStatusLabel(t.status)}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">
                    {t.planName ? `≣ ${t.planName}` : "独立任务"} · 目标 {t.targetBpm ?? "—"} · 起始 {t.startBpm ?? "—"} · {t.minutes ?? "—"} 分 · {t.repeats ?? "—"} 次
                  </div>
                  {t.note && <div className="text-[10px] text-zinc-600 mt-0.5">备注：{t.note}</div>}
                  {t.achievedBpm !== null && (
                    <div className="text-[10px] text-emerald-400/80 mt-0.5">
                      已达 {t.achievedBpm} BPM{t.targetBpm && t.achievedBpm < t.targetBpm ? `（目标 ${t.targetBpm}，尚未达标）` : ""}
                      {t.doneAt ? ` · ${t.doneAt.slice(5, 16).replace("T", " ")}` : ""}
                    </div>
                  )}
                  <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                    <button className={BTN} onClick={() => startPractice(t)}>▶ 开始</button>
                    <button className={BTN} onClick={() => openEdit(t)}>编辑</button>
                    <button className={BTN} onClick={() => mut(async () => { await taskDuplicate(t.id); refresh(); })}>复制</button>
                    <button className={BTN} onClick={() => moveInDay(t, -1)} disabled={i === 0}>↑</button>
                    <button className={BTN} onClick={() => moveInDay(t, 1)} disabled={i === dayTasks.length - 1}>↓</button>
                    <select
                      value={t.status}
                      onChange={(e) => mut(async () => { await taskSetStatus(t.id, e.target.value); refresh(); })}
                      className="bg-zinc-950 border border-zinc-700 rounded-lg px-1 py-1 text-[10px] text-zinc-300"
                    >
                      {TASK_STATUSES.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                    </select>
                    <button
                      className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-red-900/50 text-[10px]"
                      onClick={() => setConfirmReq({ message: `删除任务「${t.title}」？`, fn: async () => { await taskDelete(t.id); refresh(); } })}
                    >
                      删除
                    </button>
                  </div>
                  <div className="flex items-center gap-1 mt-1">
                    <span className="text-[10px] text-zinc-600">移到</span>
                    <input
                      type="date"
                      defaultValue={t.date}
                      onBlur={(e) => {
                        const v = e.target.value;
                        if (v && v !== t.date) mut(async () => { await taskMove(t.id, v); refresh(); show(`已移动到 ${fmtDay(v)}`); });
                      }}
                      className="bg-zinc-950 border border-zinc-800 rounded px-1 py-0.5 text-[10px] text-zinc-400"
                    />
                  </div>
                </li>
              ))}
              {dayTasks.length === 0 && <li className="text-[11px] text-zinc-600 py-6 text-center">选中日期没有任务</li>}
            </ul>
            <p className="text-[10px] text-zinc-600 mt-3 border-t border-zinc-800 pt-2">
              任务完成状态只表示这一次训练是否达标，与鼓谱掌握程度分开记录。
            </p>
          </div>
        </div>
      </div>

      {planDialog && (
        <PlanScheduleDialog
          initialPlanId={planDialog.planId}
          defaultDate={selDate}
          onClose={() => setPlanDialog(null)}
          onAdded={(n, date) => {
            setPlanDialog(null);
            setSelDate(date);
            setAnchor(date);
            refresh();
            show(`已添加 ${n} 个训练任务到 ${fmtDay(date)}`);
          }}
        />
      )}

      {scorePicker && (
        <ScorePickerDialog
          title="单独添加鼓谱到日历"
          confirmLabel="下一步"
          onClose={() => setScorePicker(false)}
          onPick={(picks) => {
            setScorePicker(false);
            setPendingScores(picks);
            setPendingParams(picks.map(() => emptyParams));
          }}
        />
      )}

      {pendingScores && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={() => setPendingScores(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[760px] max-h-[82vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold text-zinc-200 mb-3">训练参数 — {pendingScores.length} 份独立任务</h2>
            <label className="text-xs text-zinc-500">训练日期
              <input type="date" value={selDate} onChange={(e) => e.target.value && setSelDate(e.target.value)} className={`${INPUT} mt-1 w-44`} />
            </label>
            <ul className="space-y-2 mt-3">
              {pendingScores.map((p, i) => (
                <li key={p.scoreId} className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-xs text-zinc-300 mb-1">{i + 1}. {p.title}</div>
                  <TrainingParamsForm
                    layout="row"
                    value={pendingParams[i]}
                    onChange={(v) => setPendingParams((prev) => prev.map((x, j) => (j === i ? v : x)))}
                  />
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setPendingScores(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button
                disabled={busy || selDate.length !== 10}
                onClick={() => mut(async () => {
                  const picks = pendingScores;
                  await taskAdd(selDate, picks.map((p, i) => ({ scoreId: p.scoreId, ...pendingParams[i], note: pendingParams[i].note })));
                  setPendingScores(null);
                  setAnchor(selDate);
                  refresh();
                  show(`已添加 ${picks.length} 个独立训练任务`);
                })}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                确认添加
              </button>
            </div>
          </div>
        </div>
      )}

      {editTask && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={() => setEditTask(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[620px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold text-zinc-200 mb-1">编辑训练任务 — {editTask.title}</h2>
            <p className="text-[11px] text-zinc-600 mb-3">
              {editTask.planName ? `所属计划：${editTask.planName}（改动只影响这条日历任务）` : "独立任务（不属于任何计划）"}
            </p>
            <div className="flex gap-3 mb-3">
              <label className="text-xs text-zinc-500 flex-1">训练日期
                <input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} className={`${INPUT} mt-1 w-full`} />
              </label>
              <label className="text-xs text-zinc-500 flex-1">任务状态
                <select value={editTask.status} onChange={(e) => setEditTask({ ...editTask, status: e.target.value })} className={`${INPUT} mt-1 w-full`}>
                  {TASK_STATUSES.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                </select>
              </label>
            </div>
            <TrainingParamsForm value={editParams} onChange={setEditParams} />
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setEditTask(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button
                disabled={busy || editDate.length !== 10}
                onClick={() => mut(async () => {
                  const t = editTask;
                  await taskUpdate({ id: t.id, ...editParams });
                  if (editOrig && t.status !== editOrig.status) await taskSetStatus(t.id, t.status);
                  if (editOrig && editDate !== editOrig.date) await taskMove(t.id, editDate);
                  setEditTask(null);
                  refresh();
                  show("任务已更新");
                })}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmReq && (
        <ConfirmDialog message={confirmReq.message} confirmLabel="删除" onConfirm={async () => { await confirmReq.fn(); }} onClose={() => setConfirmReq(null)} />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50">{toast}</div>}
    </>
  );
}

/** Entry A: pick a plan, then tick exactly which of its scores go into the calendar. */
function PlanScheduleDialog({
  initialPlanId,
  defaultDate,
  onClose,
  onAdded,
}: {
  initialPlanId: number | null;
  defaultDate: string;
  onClose: () => void;
  onAdded: (count: number, date: string) => void;
}) {
  const [plans, setPlans] = useState<PlanMeta[]>([]);
  const [planId, setPlanId] = useState<number | null>(initialPlanId);
  const [detail, setDetail] = useState<PlanDetail | null>(null);
  const [order, setOrder] = useState<PlanDetail["items"]>([]);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [params, setParams] = useState<Map<number, ParamValues>>(new Map());
  const [date, setDate] = useState(defaultDate);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    planList().then(setPlans).catch((e) => setErr(String((e as { message?: string })?.message ?? e)));
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  useEffect(() => {
    if (planId === null) { setDetail(null); setOrder([]); return; }
    planGet(planId)
      .then((d) => {
        setDetail(d);
        setOrder(d.items);
        setChecked(new Set());
        setParams(new Map(d.items.map((i) => [i.id, paramsFrom(i)])));
      })
      .catch((e) => setErr(String((e as { message?: string })?.message ?? e)));
  }, [planId]);

  function move(idx: number, dir: -1 | 1) {
    const to = idx + dir;
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    const [m] = next.splice(idx, 1);
    next.splice(to, 0, m);
    setOrder(next);
  }

  async function submit() {
    if (!detail || checked.size === 0 || date.length !== 10) return;
    setBusy(true);
    try {
      const chosen = order.filter((i) => checked.has(i.id));
      await taskAdd(
        date,
        chosen.map((i) => {
          const p = params.get(i.id) ?? paramsFrom(i);
          return {
            scoreId: i.scoreId,
            planId: detail.id,
            planItemId: i.id,
            targetBpm: p.targetBpm,
            startBpm: p.startBpm,
            minutes: p.minutes,
            repeats: p.repeats,
            note: p.note,
          };
        }),
      );
      onAdded(checked.size, date);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[880px] max-h-[86vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-zinc-200">从训练计划添加训练</h2>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200 text-sm px-2">✕</button>
        </div>

        <div className="flex items-center gap-2 mb-3">
          <select value={planId ?? ""} onChange={(e) => setPlanId(e.target.value ? Number(e.target.value) : null)} className={`${INPUT} w-64`}>
            <option value="">选择训练计划…</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}（{p.scoreCount} 谱）</option>)}
          </select>
          <label className="text-xs text-zinc-500 flex items-center gap-1">日期
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${INPUT} !py-1 !text-xs`} />
          </label>
          <div className="flex-1" />
          <button className={BTN} onClick={() => setChecked(new Set(order.map((i) => i.id)))}>全选</button>
          <button className={BTN} onClick={() => setChecked(new Set())}>清空</button>
        </div>

        {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-xs rounded-lg px-3 py-2 mb-2">{err}</div>}

        <div className="flex-1 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/60 p-2">
          {!detail && <p className="text-xs text-zinc-600 py-8 text-center">先选择一个训练计划，再勾选要排入日历的鼓谱</p>}
          {detail && order.length === 0 && <p className="text-xs text-zinc-600 py-8 text-center">该计划还没有鼓谱——到「训练计划」页添加</p>}
          <ul className="space-y-2">
            {order.map((it, idx) => (
              <li key={it.id} className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-2">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked.has(it.id)}
                    onChange={() => setChecked((p) => { const n = new Set(p); if (n.has(it.id)) n.delete(it.id); else n.add(it.id); return n; })}
                  />
                  <span className="text-[11px] text-zinc-600 w-5 text-right">{idx + 1}</span>
                  <button className="text-zinc-500 hover:text-zinc-200 text-xs" disabled={idx === 0} onClick={() => move(idx, -1)}>↑</button>
                  <button className="text-zinc-500 hover:text-zinc-200 text-xs" disabled={idx === order.length - 1} onClick={() => move(idx, 1)}>↓</button>
                  <span className="text-sm text-zinc-200 truncate max-w-72">{it.title}</span>
                  <span className="text-[10px] text-zinc-600">计划参数：目标 {it.targetBpm ?? "—"} · {it.minutes ?? "—"} 分 · {it.repeats ?? "—"} 次</span>
                </div>
                {checked.has(it.id) && (
                  <div className="mt-1.5 pl-7">
                    <TrainingParamsForm
                      layout="row"
                      value={params.get(it.id) ?? paramsFrom(it)}
                      onChange={(v) => setParams((p) => new Map(p).set(it.id, v))}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>

        <p className="text-[11px] text-zinc-600 mt-2">
          只有勾选的鼓谱会进入日历；参数改动只作用于这些新任务，不会回写训练计划。
        </p>
        <div className="flex justify-end gap-2 mt-2">
          <button onClick={onClose} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
          <button
            disabled={busy || checked.size === 0 || date.length !== 10}
            onClick={submit}
            className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
          >
            添加到日历（{checked.size}）
          </button>
        </div>
      </div>
    </div>
  );
}
