import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import ContextMenu, { MenuEntry } from "../components/ContextMenu";
import ConfirmDialog from "../components/ConfirmDialog";
import PromptDialog from "../components/PromptDialog";
import ScorePickerDialog from "../components/ScorePickerDialog";
import TrainingParamsForm, { ParamValues, emptyParams, paramsFrom } from "../components/TrainingParamsForm";
import { Card, PageHeader } from "../components/ui";
import {
  PLAN_KINDS,
  PLAN_STATUSES,
  fmtDateTime,
  fmtDay,
  planKindLabel,
  planStatusColor,
  planStatusLabel,
  todayIso,
} from "../lib/training";
import {
  PlanDetail,
  PlanItem,
  PlanMeta,
  planDelete,
  planDuplicate,
  planGet,
  planItemAdd,
  planItemRemove,
  planItemReorder,
  planItemUpdate,
  planList,
  planSave,
  planSetStatus,
  taskAdd,
} from "../lib/backend";

interface MenuState { x: number; y: number; items: MenuEntry[] }

interface Draft {
  name: string;
  description: string;
  kind: string;
  status: string;
  startDate: string;
  endDate: string;
}

const draftOf = (p: PlanMeta): Draft => ({
  name: p.name,
  description: p.description,
  kind: p.kind,
  status: p.status,
  startDate: p.startDate ?? "",
  endDate: p.endDate ?? "",
});

const INPUT = "bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200";

export default function TrainingPlans() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState<PlanMeta[]>([]);
  const [selId, setSelId] = useState<number | null>(null);
  const [detail, setDetail] = useState<PlanDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [q, setQ] = useState("");
  const [kindF, setKindF] = useState("all");
  const [statusF, setStatusF] = useState("all");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [pending, setPending] = useState<{ scoreId: number; title: string }[] | null>(null);
  const [pendingParams, setPendingParams] = useState<ParamValues>(emptyParams);
  const [editItem, setEditItem] = useState<PlanItem | null>(null);
  const [editParams, setEditParams] = useState<ParamValues>(emptyParams);
  const [sched, setSched] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);
  const [promptReq, setPromptReq] = useState<{ title: string; initial: string; fn: (v: string) => Promise<void> } | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 2400); };
  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));
  const mut = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  function refresh(keep = true) {
    planList().then(setPlans).catch(fail);
    if (keep && selId !== null) {
      planGet(selId)
        .then((d) => { setDetail(d); setDraft(draftOf(d)); })
        .catch(() => { setDetail(null); setDraft(null); });
    }
  }

  useEffect(() => { planList().then(setPlans).catch(fail); }, []);

  function select(id: number | null) {
    setSelId(id);
    setChecked(new Set());
    if (id === null) { setDetail(null); setDraft(null); return; }
    planGet(id)
      .then((d) => { setDetail(d); setDraft(draftOf(d)); setErr(null); })
      .catch(fail);
  }

  const visible = useMemo(() => {
    const key = q.trim().toLowerCase();
    return plans.filter(
      (p) =>
        (kindF === "all" || p.kind === kindF) &&
        (statusF === "all" || p.status === statusF) &&
        (key === "" || p.name.toLowerCase().includes(key) || p.description.toLowerCase().includes(key)),
    );
  }, [plans, q, kindF, statusF]);

  const items = detail?.items ?? [];

  async function reorder(next: PlanItem[]) {
    await planItemReorder(next.map((i) => i.id));
    refresh();
  }

  function moveItem(item: PlanItem, dir: -1 | 1) {
    const idx = items.findIndex((i) => i.id === item.id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(idx, 1);
    next.splice(to, 0, moved);
    mut(() => reorder(next));
  }

  function planMenu(e: React.MouseEvent, p: PlanMeta) {
    e.preventDefault();
    e.stopPropagation();
    select(p.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: `≣ ${p.name}`, disabled: true },
        { separator: true, label: "" },
        { label: "重命名…", onClick: () => setPromptReq({ title: "计划名称", initial: p.name, fn: async (n) => { await planSave({ id: p.id, name: n }); refresh(); } }) },
        { label: "复制计划", onClick: () => mut(async () => { const id = await planDuplicate(p.id); refresh(); select(id); show("已复制计划（含鼓谱与训练参数）"); }) },
        { label: "打开训练日历", onClick: () => navigate("/calendar", { state: { planId: p.id } }) },
        { separator: true, label: "" },
        ...PLAN_STATUSES.map(([k, lbl]) => ({
          label: `　设为${lbl}`,
          disabled: p.status === k,
          onClick: () => mut(async () => { await planSetStatus(p.id, k); refresh(); }),
        })),
        { separator: true, label: "" },
        { label: "删除计划", danger: true, onClick: () => setConfirmReq({ message: `删除训练计划「${p.name}」？计划内的鼓谱本体与已排入日历的任务会保留。`, fn: async () => { await planDelete(p.id); if (selId === p.id) select(null); refresh(false); } }) },
      ],
    });
  }

  async function scheduleChecked(date: string) {
    const chosen = items.filter((i) => checked.has(i.id));
    if (!detail || chosen.length === 0) return;
    const entries = chosen.map((i) => ({
      scoreId: i.scoreId,
      planId: detail.id,
      planItemId: i.id,
      targetBpm: i.targetBpm,
      startBpm: i.startBpm,
      minutes: i.minutes,
      repeats: i.repeats,
      note: i.note,
    }));
    await taskAdd(date, entries);
    show(`已安排 ${entries.length} 个训练任务到 ${fmtDay(date)}`);
  }

  return (
    <>
      <PageHeader title="训练计划" subtitle="计划信息与鼓谱训练参数" />
      <div className="px-8 pt-4 pb-8 space-y-3">
        <div className="flex justify-end gap-2">
          <button onClick={() => navigate("/calendar")} className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">▦ 训练日历</button>
          <button
            onClick={() => setPromptReq({ title: "新建训练计划", initial: `训练计划 ${plans.length + 1}`, fn: async (n) => { const id = await planSave({ id: null, name: n }); refresh(false); select(id); } })}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
          >
            ＋ 新建计划
          </button>
        </div>

        {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">{err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button></div>}

        <div className="flex gap-4 items-start">
          {/* ---- plan list ---- */}
          <Card className="w-80 shrink-0">
            <div className="flex flex-col gap-2 mb-2">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索计划…" className={`${INPUT} w-full`} />
              <div className="flex gap-2">
                <select value={kindF} onChange={(e) => setKindF(e.target.value)} className={`${INPUT} flex-1`}>
                  <option value="all">全部类型</option>
                  {PLAN_KINDS.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                </select>
                <select value={statusF} onChange={(e) => setStatusF(e.target.value)} className={`${INPUT} flex-1`}>
                  <option value="all">全部状态</option>
                  {PLAN_STATUSES.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                </select>
              </div>
            </div>
            <ul className="max-h-[62vh] overflow-y-auto">
              {visible.map((p) => (
                <li
                  key={p.id}
                  onClick={() => select(p.id)}
                  onContextMenu={(e) => planMenu(e, p)}
                  className={`px-3 py-2 rounded-lg cursor-default border ${
                    selId === p.id ? "bg-violet-500/15 border-violet-500/50" : "border-transparent hover:bg-zinc-800/70"
                  }`}
                  title="右键菜单"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-zinc-200 truncate flex-1">{p.name}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${planStatusColor(p.status)}`}>{planStatusLabel(p.status)}</span>
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">
                    {planKindLabel(p.kind)} · {p.scoreCount} 谱 · 改于 {p.updatedAt.slice(0, 10)}
                  </div>
                  <div className="text-[11px] text-zinc-600">
                    {p.startDate || p.endDate ? `${p.startDate ?? "不限"} → ${p.endDate ?? "长期"}` : "长期计划（未设起止日期）"}
                  </div>
                </li>
              ))}
              {visible.length === 0 && <li className="text-xs text-zinc-600 py-6 text-center">暂无计划——右上角「＋ 新建计划」</li>}
            </ul>
          </Card>

          {/* ---- detail ---- */}
          <div className="flex-1 min-w-0 space-y-3">
            {!detail && <Card><p className="text-sm text-zinc-600 py-10 text-center">选择左侧计划查看详情</p></Card>}
            {detail && draft && (
              <>
                <Card>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-xs text-zinc-500">计划名称
                      <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${INPUT} mt-1 w-full`} />
                    </label>
                    <label className="text-xs text-zinc-500">类型
                      <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })} className={`${INPUT} mt-1 w-full`}>
                        {PLAN_KINDS.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                      </select>
                    </label>
                    <label className="text-xs text-zinc-500 col-span-2">描述
                      <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} rows={2} className={`${INPUT} mt-1 w-full resize-y`} />
                    </label>
                    <label className="text-xs text-zinc-500">开始日期（可留空）
                      <input type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} className={`${INPUT} mt-1 w-full`} />
                    </label>
                    <label className="text-xs text-zinc-500">结束日期（可留空＝长期）
                      <input type="date" value={draft.endDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} className={`${INPUT} mt-1 w-full`} />
                    </label>
                    <label className="text-xs text-zinc-500">状态
                      <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} className={`${INPUT} mt-1 w-full`}>
                        {PLAN_STATUSES.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                      </select>
                    </label>
                    <div className="text-[11px] text-zinc-600 self-end">
                      创建 {fmtDateTime(detail.createdAt)} · 最近修改 {fmtDateTime(detail.updatedAt)} · {detail.scoreCount} 份鼓谱
                    </div>
                  </div>
                  <div className="flex justify-end gap-2 mt-3">
                    <button onClick={() => setDraft(draftOf(detail))} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">撤销</button>
                    <button
                      disabled={busy || draft.name.trim() === ""}
                      onClick={() => mut(async () => {
                        await planSave({
                          id: detail.id,
                          name: draft.name.trim(),
                          description: draft.description,
                          kind: draft.kind,
                          status: draft.status,
                          startDate: draft.startDate || null,
                          endDate: draft.endDate || null,
                        });
                        refresh();
                        show("计划已保存");
                      })}
                      className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
                    >
                      保存
                    </button>
                  </div>
                </Card>

                <Card>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-semibold text-zinc-200">计划内鼓谱（{items.length}）</h3>
                    <div className="flex gap-2">
                      <button
                        disabled={checked.size === 0}
                        onClick={() => setSched(todayIso())}
                        className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs"
                      >
                        ▦ 安排选中到日历（{checked.size}）
                      </button>
                      <button onClick={() => setPicker(true)} disabled={busy} className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white">
                        ＋ 添加鼓谱
                      </button>
                    </div>
                  </div>
                  <ul className="space-y-1">
                    {items.map((it, idx) => (
                      <li key={it.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-zinc-950/60 border border-zinc-800">
                        <input
                          type="checkbox"
                          checked={checked.has(it.id)}
                          onChange={() => setChecked((p) => { const n = new Set(p); if (n.has(it.id)) n.delete(it.id); else n.add(it.id); return n; })}
                        />
                        <span className="text-[11px] text-zinc-600 w-5 text-right">{idx + 1}</span>
                        <button className="text-zinc-500 hover:text-zinc-200 text-xs px-1" onClick={() => moveItem(it, -1)} disabled={idx === 0} title="上移">↑</button>
                        <button className="text-zinc-500 hover:text-zinc-200 text-xs px-1" onClick={() => moveItem(it, 1)} disabled={idx === items.length - 1} title="下移">↓</button>
                        <span className="text-sm text-zinc-200 truncate max-w-56" title={it.title}>{it.title}</span>
                        <span className="text-[11px] text-zinc-500 flex-1">
                          目标 {it.targetBpm ?? "—"} · 起始 {it.startBpm ?? "—"} · {it.minutes ?? "—"} 分 · {it.repeats ?? "—"} 次
                          {it.note && <span className="text-zinc-600"> · {it.note}</span>}
                        </span>
                        <button className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px]" onClick={() => { setEditItem(it); setEditParams(paramsFrom(it)); }}>参数</button>
                        <button className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px]" onClick={() => { setChecked(new Set([it.id])); setSched(todayIso()); }}>安排到日历</button>
                        <button
                          className="px-2 py-1 rounded bg-zinc-800 hover:bg-red-900/50 text-[11px]"
                          onClick={() => setConfirmReq({ message: `从计划移除「${it.title}」？鼓谱本体与已排入日历的任务保留。`, fn: async () => { await planItemRemove(it.id); refresh(); } })}
                        >
                          移除
                        </button>
                      </li>
                    ))}
                    {items.length === 0 && <li className="text-xs text-zinc-600 py-6 text-center">计划还没有鼓谱——「＋ 添加鼓谱」从鼓谱库选择</li>}
                  </ul>
                  <p className="text-[11px] text-zinc-600 mt-2 border-t border-zinc-800 pt-2">
                    训练参数只属于本计划：修改这里的目标 BPM / 时长不会影响其他计划或鼓谱本体。同一份鼓谱可被多个计划引用。
                  </p>
                </Card>
              </>
            )}
          </div>
        </div>
      </div>

      {picker && detail && (
        <ScorePickerDialog
          title={`添加鼓谱到「${detail.name}」`}
          excludeIds={items.map((i) => i.scoreId)}
          onClose={() => setPicker(false)}
          onPick={(picks) => { setPicker(false); setPending(picks); setPendingParams(emptyParams); }}
        />
      )}

      {pending && detail && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={() => setPending(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[620px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold text-zinc-200 mb-1">训练参数（应用到新增 {pending.length} 份鼓谱）</h2>
            <p className="text-[11px] text-zinc-600 mb-3">{pending.map((p) => p.title).join("、")}</p>
            <TrainingParamsForm value={pendingParams} onChange={setPendingParams} />
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setPending(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button
                disabled={busy}
                onClick={() => mut(async () => {
                  await planItemAdd({ planId: detail.id, scoreIds: pending.map((p) => p.scoreId), ...pendingParams, note: pendingParams.note });
                  setPending(null);
                  refresh();
                  show(`已添加 ${pending.length} 份鼓谱`);
                })}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                确认添加
              </button>
            </div>
          </div>
        </div>
      )}

      {editItem && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={() => setEditItem(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[620px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold text-zinc-200 mb-3">训练参数 — {editItem.title}</h2>
            <TrainingParamsForm value={editParams} onChange={setEditParams} />
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setEditItem(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button
                disabled={busy}
                onClick={() => mut(async () => {
                  await planItemUpdate({ id: editItem.id, ...editParams });
                  setEditItem(null);
                  refresh();
                  show("训练参数已保存（仅影响本计划）");
                })}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {sched !== null && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={() => setSched(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[420px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold text-zinc-200 mb-3">安排到训练日历</h2>
            <label className="text-xs text-zinc-500">训练日期
              <input type="date" value={sched} onChange={(e) => setSched(e.target.value)} className={`${INPUT} mt-1 w-full`} />
            </label>
            <p className="text-[11px] text-zinc-600 mt-2">
              将为选中的 {checked.size} 份鼓谱各创建一条任务，沿用计划中的训练参数（可在日历中再改）。
            </p>
            <div className="flex justify-end gap-2 mt-4">
              <button onClick={() => setSched(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button
                disabled={busy || sched.length !== 10}
                onClick={() => mut(async () => { await scheduleChecked(sched); setSched(null); setChecked(new Set()); })}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                确认安排
              </button>
            </div>
          </div>
        </div>
      )}

      {promptReq && (
        <PromptDialog
          title={promptReq.title}
          initial={promptReq.initial}
          onSubmit={async (v) => { await promptReq.fn(v); setPromptReq(null); }}
          onClose={() => setPromptReq(null)}
        />
      )}
      {confirmReq && (
        <ConfirmDialog message={confirmReq.message} confirmLabel="删除" onConfirm={async () => { await confirmReq.fn(); }} onClose={() => setConfirmReq(null)} />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50">{toast}</div>}
    </>
  );
}
