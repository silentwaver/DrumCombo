import { useEffect, useState } from "react";
import PromptDialog from "./PromptDialog";
import TempoProgramEditor from "./TempoProgramEditor";
import { TempoTask, tempoTaskList, tempoTaskSave } from "../lib/backend";
import { TempoProgram } from "../lib/types";

/**
 * Dedicated card for the auto-tempo program: editor + saved tasks.
 * Double-click a task (or use the load button) to import it.
 * stack=true renders editor above tasks (for narrow popovers).
 */
export default function TempoProgramCard({
  value,
  onChange,
  stack = false,
}: {
  value: TempoProgram | null;
  onChange: (v: TempoProgram | null) => void;
  stack?: boolean;
}) {
  const [tasks, setTasks] = useState<TempoTask[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [loadOpen, setLoadOpen] = useState(false);
  const [conflict, setConflict] = useState<{ name: string; id: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  function refresh() {
    tempoTaskList().then(setTasks).catch(() => {});
  }
  useEffect(refresh, []);

  const show = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2000);
  };

  const buttons = (
    <div className="flex flex-col gap-1.5 shrink-0">
      <button
        onClick={() => setLoadOpen(true)}
        className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
        title="从已保存任务导入"
      >
        ⬆ 加载
      </button>
      <button
        onClick={() => setSaveOpen(true)}
        disabled={!value || value.steps.length === 0}
        className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
      >
        💾 保存
      </button>
    </div>
  );

  const tasksList = (
    <div className="min-w-0">
      <div className="text-[11px] text-zinc-500 mb-1">最近变速任务（双击加载）</div>
      {tasks.length === 0 ? (
        <p className="text-xs text-zinc-600">暂无已保存任务</p>
      ) : (
        <ul className={`space-y-1 ${stack ? "max-h-32" : "max-h-40"} overflow-y-auto pr-1`}>
          {tasks.slice(0, 10).map((t) => (
            <li
              key={t.id}
              onDoubleClick={() => {
                onChange(t.program as TempoProgram);
                show(`已加载任务：${t.name}`);
              }}
              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500 cursor-default text-xs"
              title="双击加载"
            >
              <span className="text-zinc-300 truncate">{t.name}</span>
              <span className="text-zinc-600 shrink-0 ml-2">{t.updatedAt.slice(5, 16).replace("T", " ")}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <>
      {stack ? (
        <div className="space-y-2">
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <TempoProgramEditor value={value} onChange={onChange} />
            </div>
            {buttons}
          </div>
          {tasksList}
        </div>
      ) : (
        <div className="grid grid-cols-[1.15fr_1fr] gap-4 items-start">
          <div className="min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <TempoProgramEditor value={value} onChange={onChange} />
              </div>
              {buttons}
            </div>
          </div>
          {tasksList}
        </div>
      )}

      {saveOpen && (
        <PromptDialog
          title="保存变速任务"
          initial=""
          onSubmit={async (name) => {
            const dup = tasks.find((t) => t.name === name);
            if (dup) {
              setSaveOpen(false);
              setConflict({ name, id: dup.id });
              return;
            }
            if (value) await tempoTaskSave(null, name, value);
            setSaveOpen(false);
            refresh();
            show("任务已保存");
          }}
          onClose={() => setSaveOpen(false)}
        />
      )}

      {conflict && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[420px]">
            <h2 className="text-sm font-semibold mb-2">同名变速任务已存在</h2>
            <p className="text-xs text-zinc-400 mb-4">「{conflict.name}」已存在。覆盖将替换该任务的变速程序；或返回重新命名。</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConflict(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button onClick={() => { setConflict(null); setSaveOpen(true); }} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">返回命名</button>
              <button
                onClick={async () => {
                  const c = conflict;
                  setConflict(null);
                  try {
                    if (value) await tempoTaskSave(c.id, c.name, value);
                    refresh();
                    show("任务已覆盖");
                  } catch (e) {
                    show(String((e as { message?: string })?.message ?? e));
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

      {loadOpen && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setLoadOpen(false)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[480px] max-h-[70vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold mb-3">加载变速任务</h2>
            {tasks.length === 0 ? (
              <p className="text-xs text-zinc-600">暂无已保存任务</p>
            ) : (
              <ul className="space-y-1">
                {tasks.map((t) => (
                  <li key={t.id}>
                    <button
                      onClick={() => {
                        onChange(t.program as TempoProgram);
                        setLoadOpen(false);
                        show(`已加载任务：${t.name}`);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500 text-sm"
                    >
                      {t.name}
                      <span className="text-[10px] text-zinc-600 ml-2">{t.updatedAt.slice(0, 10)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50">
          {toast}
        </div>
      )}
    </>
  );
}
