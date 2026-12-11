import { useEffect, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog";
import PromptDialog from "../components/PromptDialog";
import { TempoTask, tempoTaskDelete, tempoTaskList, tempoTaskRename } from "../lib/backend";
import { exportRepo } from "../lib/repoExport";
import { TempoProgram, TempoStep } from "../lib/types";
import { Card, PageHeader } from "../components/ui";

function stepSummary(p: TempoProgram | null): string {
  if (!p || !p.steps?.length) return "空程序";
  const parts = p.steps.slice(0, 4).map((s: TempoStep) => {
    const trig = s.kind === "measures" ? `${s.value}小节` : `${s.value}s`;
    const rep = (s.repeat ?? 1) > 1 ? `×${s.repeat}` : "";
    return `${trig} ${s.delta >= 0 ? "+" : ""}${s.delta}${rep}`;
  });
  const end = p.end === "loop" ? "循环" : p.end === "stop" ? "结束" : "保持";
  return `${parts.join(" → ")}${p.steps.length > 4 ? " …" : ""} · ${end}`;
}

export default function TempoTasks({ embedded = false }: { embedded?: boolean }) {
  const [tasks, setTasks] = useState<TempoTask[]>([]);
  const [renaming, setRenaming] = useState<TempoTask | null>(null);
  const [preview, setPreview] = useState<TempoTask | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);
  const [renameConflict, setRenameConflict] = useState<{ target: TempoTask; dupId: number; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3000); };

  async function exportTasks(taskId?: number) {
    if (busy) return;
    setBusy(true);
    try {
      const p = taskId === undefined ? await exportRepo("tempo") : await exportRepo("task", { taskId });
      if (p) show(`已导出：${p}`);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  function refresh() {
    tempoTaskList().then(setTasks).catch((e) => setErr(String(e?.message ?? e)));
  }
  useEffect(refresh, []);

  return (
    <>
      {!embedded && <PageHeader title="变速任务" subtitle="自动变速程序的保存与管理（节拍器 / 鼓谱工作台共用）" />}
      <div className={embedded ? "space-y-4" : "p-8 max-w-4xl space-y-4"}>
        {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">{err}</div>}
        <div className="flex justify-end">
          <button
            onClick={() => exportTasks()}
            disabled={busy}
            title="所有变速任务导出为 JSON 包"
            className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm"
          >
            ⬆ 导出全部
          </button>
        </div>
        <Card title={`已保存任务（${tasks.length}）`}>
          {tasks.length === 0 ? (
            <p className="text-sm text-zinc-600">
              暂无任务。在节拍器或鼓谱工作台的「自动变速程序」卡片中编辑后点「💾 保存」。
            </p>
          ) : (
            <ul className="space-y-1.5">
              {tasks.map((t) => (
                <li
                  key={t.id}
                  onDoubleClick={() => setPreview(t)}
                  className="flex items-center gap-3 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-600 cursor-default"
                  title="双击预览"
                >
                  <span className="text-sm text-zinc-200 w-40 truncate">{t.name}</span>
                  <span className="text-xs text-zinc-500 flex-1 truncate">{stepSummary(t.program as TempoProgram)}</span>
                  <span className="text-[10px] text-zinc-600 shrink-0">{t.updatedAt.slice(0, 16).replace("T", " ")}</span>
                  <button onClick={() => setPreview(t)} className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 shrink-0">预览</button>
                  <button onClick={() => exportTasks(t.id)} className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 shrink-0">导出</button>
                  <button onClick={() => setRenaming(t)} className="text-[11px] px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 shrink-0">重命名</button>
                  <button
                    onClick={() => setConfirmReq({ message: `删除任务「${t.name}」？`, fn: async () => { await tempoTaskDelete(t.id); refresh(); } })}
                    className="text-[11px] px-2 py-1 rounded bg-red-900/40 hover:bg-red-800/60 text-red-300 shrink-0"
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {renaming && (
        <PromptDialog
          title="重命名任务"
          initial={renaming.name}
          onSubmit={async (n) => {
            const dup = tasks.find((x) => x.name === n && x.id !== renaming.id);
            if (dup) {
              setRenameConflict({ target: renaming, dupId: dup.id, name: n });
              setRenaming(null);
              return;
            }
            await tempoTaskRename(renaming.id, n);
            setRenaming(null);
            refresh();
          }}
          onClose={() => setRenaming(null)}
        />
      )}

      {renameConflict && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[420px]">
            <h2 className="text-sm font-semibold mb-2">同名变速任务已存在</h2>
            <p className="text-xs text-zinc-400 mb-4">「{renameConflict.name}」已存在。覆盖将删除同名任务并完成重命名；或返回重新命名。</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setRenameConflict(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button onClick={() => { setRenameConflict(null); setRenaming(renameConflict.target); }} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">返回命名</button>
              <button
                onClick={async () => {
                  const c = renameConflict;
                  setRenameConflict(null);
                  try {
                    await tempoTaskDelete(c.dupId);
                    await tempoTaskRename(c.target.id, c.name);
                    refresh();
                  } catch (e) {
                    setErr(String((e as { message?: string })?.message ?? e));
                  }
                }}
                className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-sm text-white"
              >
                覆盖
              </button>
            </div>
          </div>
        </div>
      )}

      {preview && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setPreview(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[480px]" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold mb-3">{preview.name}</h2>
            <ul className="space-y-1 text-sm text-zinc-300">
              {((preview.program as TempoProgram)?.steps ?? []).map((s, i) => (
                <li key={i}>
                  {i + 1}. {s.kind === "measures" ? `${s.value} 小节后` : `${s.value} 秒后`} {s.delta >= 0 ? "提速" : "降速"} {Math.abs(s.delta)} BPM
                  {(s.repeat ?? 1) > 1 && <span className="text-violet-300"> × {s.repeat} 次</span>}
                </li>
              ))}
            </ul>
            <p className="text-xs text-zinc-500 mt-3">
              结束后：{(preview.program as TempoProgram)?.end === "loop" ? "循环步骤" : (preview.program as TempoProgram)?.end === "stop" ? "停止播放" : "保持末速"}
              {(preview.program as TempoProgram)?.stopAtBpm != null && ` · 到达 ${(preview.program as TempoProgram).stopAtBpm} BPM 触发结束`}
            </p>
            <button onClick={() => setPreview(null)} className="mt-4 px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">关闭</button>
          </div>
        </div>
      )}
      {confirmReq && (
        <ConfirmDialog
          message={confirmReq.message}
          onConfirm={async () => { await confirmReq.fn(); }}
          onClose={() => setConfirmReq(null)}
        />
      )}
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50 max-w-[80vw]">{toast}</div>}
    </>
  );
}
