import { useEffect, useState } from "react";
import {
  PracticeEntry,
  PracticeStats,
  backupExport,
  backupImport,
  practiceClear,
  practiceDelete,
  practiceList,
  practiceStats,
  practiceUpdate,
} from "../lib/backend";
import ConfirmDialog from "../components/ConfirmDialog";
import { Card, PageHeader } from "../components/ui";

const KIND_LABELS: Record<string, string> = {
  metronome: "节拍器",
  score: "鼓谱",
  course: "课程",
  midi: "MIDI",
  free: "自由练习",
};

export default function Practice() {
  const [stats, setStats] = useState<PracticeStats | null>(null);
  const [entries, setEntries] = useState<PracticeEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [editMinutes, setEditMinutes] = useState(0);
  const [expBusy, setExpBusy] = useState(false);
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);

  function refresh() {
    practiceStats().then(setStats).catch((e) => setErr(String(e?.message ?? e)));
    practiceList(300).then(setEntries).catch(() => {});
  }
  useEffect(refresh, []);

  const show = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2500);
  };

  async function exportBackup() {
    if (expBusy) return;
    setExpBusy(true);
    try {
      const bundle = await backupExport();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `daci-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      show("备份已导出");
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setExpBusy(false);
    }
  }

  async function importBackup(file: File) {
    try {
      const bundle = JSON.parse(await file.text());
      const result = await backupImport(bundle);
      refresh();
      show("备份已恢复：" + Object.entries(result).map(([k, v]) => `${k}×${v}`).join("，"));
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    }
  }

  const maxDaily = Math.max(1, ...(stats?.dailyLast30.map((d) => d.minutes) ?? [1]));

  return (
    <>
      <PageHeader title="练习记录" subtitle="练习历史与统计" />
      <div className="p-8 space-y-6 max-w-5xl">
        {err && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
          </div>
        )}

        <div className="grid grid-cols-4 gap-4">
          <Card>
            <div className="text-3xl font-bold text-violet-300">{Math.round(stats?.totalMinutes ?? 0)}</div>
            <div className="text-xs text-zinc-500 mt-1">累计练习（分钟）</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold">{stats?.totalSessions ?? 0}</div>
            <div className="text-xs text-zinc-500 mt-1">练习次数</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold">{stats?.byKind.length ?? 0}</div>
            <div className="text-xs text-zinc-500 mt-1">练习类型</div>
          </Card>
          <Card>
            <div className="text-3xl font-bold">{stats?.dailyLast30.filter((d) => d.minutes > 0).length ?? 0}</div>
            <div className="text-xs text-zinc-500 mt-1">近 30 天练习天数</div>
          </Card>
        </div>

        <Card title="近 30 天练习时长（分钟）">
          <div className="flex items-end gap-1 h-28">
            {(stats?.dailyLast30 ?? []).map((d) => (
              <div key={d.date} className="flex-1 flex flex-col items-center gap-1 group">
                <div
                  className="w-full bg-violet-500/70 rounded-t group-hover:bg-violet-400"
                  style={{ height: `${Math.max(2, (d.minutes / maxDaily) * 100)}%` }}
                  title={`${d.date}：${d.minutes.toFixed(1)} 分钟`}
                />
                <span className="text-[8px] text-zinc-600">{d.date.slice(8)}</span>
              </div>
            ))}
            {(!stats || stats.dailyLast30.length === 0) && (
              <p className="text-sm text-zinc-600">暂无数据 — 使用节拍器或播放鼓谱后自动记录</p>
            )}
          </div>
        </Card>

        <Card title="按类型统计">
          {stats && stats.byKind.length > 0 ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-zinc-500 text-xs">
                  <th className="text-left py-1.5">类型</th>
                  <th className="text-right">时长（分钟）</th>
                  <th className="text-right">次数</th>
                </tr>
              </thead>
              <tbody>
                {stats.byKind.map((k) => (
                  <tr key={k.kind} className="border-t border-zinc-800">
                    <td className="py-1.5">{KIND_LABELS[k.kind] ?? k.kind}</td>
                    <td className="text-right tabular-nums">{k.minutes.toFixed(1)}</td>
                    <td className="text-right tabular-nums">{k.sessions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-zinc-600">暂无数据</p>
          )}
        </Card>

        <Card title="备份与恢复">
          <div className="flex gap-3 items-center">
            <button onClick={exportBackup} className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">导出备份 JSON</button>
            <label className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm cursor-pointer">
              从备份恢复
              <input type="file" accept=".json" className="hidden" onChange={(e) => e.target.files?.[0] && importBackup(e.target.files[0])} />
            </label>
            <button
              onClick={() => setConfirmReq({ message: "确定清空全部练习记录？此操作不可撤销（建议先导出备份）。", fn: async () => { await practiceClear(); refresh(); show("已清空"); } })}
              className="px-4 py-2 rounded-lg bg-red-900/40 hover:bg-red-800/60 text-red-300 text-sm"
            >
              清空练习记录
            </button>
          </div>
          <p className="text-xs text-zinc-600 mt-2">恢复会覆盖本机全部数据（含鼓谱、设置、进度），导入前请确认备份来源。</p>
        </Card>

        <Card title={`历史记录（最近 ${entries.length} 条）`}>
          {entries.length === 0 ? (
            <p className="text-sm text-zinc-600">暂无练习记录</p>
          ) : (
            <ul className="space-y-1 max-h-72 overflow-y-auto pr-1">
              {entries.map((e) => (
                <li key={e.id} className="flex justify-between items-center text-sm border-b border-zinc-800/60 py-1.5">
                  <span>
                    <span className="text-violet-300">{KIND_LABELS[e.kind] ?? e.kind}</span>
                    {e.detail && <span className="text-zinc-400"> · {e.detail}</span>}
                    {e.bpm && <span className="text-zinc-500 text-xs"> · {e.bpm} BPM</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    {editId === e.id ? (
                      <>
                        <input type="number" value={editMinutes} onChange={(ev) => setEditMinutes(+ev.target.value)} className="bg-zinc-950 border border-zinc-700 rounded px-1.5 py-0.5 text-xs w-16" />
                        <button
                          onClick={async () => { await practiceUpdate(e.id, { minutes: editMinutes }); setEditId(null); refresh(); }}
                          className="text-[11px] px-2 py-0.5 rounded bg-emerald-700 text-white"
                        >保存</button>
                        <button onClick={() => setEditId(null)} className="text-[11px] px-2 py-0.5 rounded bg-zinc-800">取消</button>
                      </>
                    ) : (
                      <>
                        <span className="text-zinc-500 text-xs">
                          {e.minutes.toFixed(1)} 分钟 · {new Date(e.startedAt).toLocaleString()}
                        </span>
                        <button onClick={() => { setEditId(e.id); setEditMinutes(Math.round(e.minutes)); }} className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700">改</button>
                        <button onClick={async () => { await practiceDelete(e.id); refresh(); }} className="text-[11px] px-1.5 py-0.5 rounded bg-red-900/40 hover:bg-red-800/60 text-red-300">删</button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl">
          {toast}
        </div>
      )}
      {confirmReq && (
        <ConfirmDialog
          message={confirmReq.message}
          confirmLabel="清空"
          onConfirm={async () => { await confirmReq.fn(); }}
          onClose={() => setConfirmReq(null)}
        />
      )}
    </>
  );
}
