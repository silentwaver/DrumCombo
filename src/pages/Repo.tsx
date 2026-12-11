import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import Library from "./Library";
import Courses from "./Courses";
import TempoTasks from "./TempoTasks";
import { PageHeader } from "../components/ui";
import {
  RepoConflictMode,
  RepoImportResult,
  RepoScan,
  repoImport,
  repoImportScan,
} from "../lib/backend";
import { exportRepo } from "../lib/repoExport";

const TABS = [
  { key: "library", label: "鼓谱库" },
  { key: "courses", label: "课程库" },
  { key: "tempo", label: "变速任务" },
] as const;

function summarize(r: RepoImportResult): string {
  const out: string[] = [];
  const s = r.scores;
  if (s.added + (s.updated ?? 0) + (s.skipped ?? 0) > 0) {
    out.push(`鼓谱 新增${s.added}/更新${s.updated ?? 0}/跳过${s.skipped ?? 0}`);
  }
  const f = r.libraryFolders;
  const i = r.libraryItems;
  if (f.added + i.added + (i.skipped ?? 0) > 0) {
    out.push(`鼓谱库 新夹${f.added}/条目+${i.added}/跳过${i.skipped ?? 0}`);
  }
  const c = r.courseCategories;
  const ci = r.courseItems;
  if (c.added + ci.added + (ci.skipped ?? 0) > 0) {
    out.push(`课程库 新类${c.added}/条目+${ci.added}/跳过${ci.skipped ?? 0}`);
  }
  const t = r.tempoTasks;
  if (t.added + (t.updated ?? 0) + (t.skipped ?? 0) > 0) {
    out.push(`变速任务 新增${t.added}/更新${t.updated ?? 0}/跳过${t.skipped ?? 0}`);
  }
  return out.length ? `导入完成：${out.join("；")}` : "导入完成：包内内容本机已存在，无变化";
}

function ImportDialog({
  path,
  info,
  busy,
  onCancel,
  onApply,
}: {
  path: string;
  info: RepoScan;
  busy: boolean;
  onCancel: () => void;
  onApply: (mode: RepoConflictMode) => void;
}) {
  const conflictCount = info.conflicts.scores.length + info.conflicts.tempoTasks.length;
  const btn = "px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm";
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onCancel}>
      <div
        className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[560px] max-h-[80vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold mb-2">导入数据仓库包</h2>
        <p className="text-[11px] text-zinc-500 truncate" title={path}>{path}</p>
        <p className="text-xs text-zinc-400 mt-2 mb-3">
          范围 {info.scope || "—"} · 导出于 {(info.exportedAt || "—").slice(0, 16).replace("T", " ")}
        </p>
        <ul className="text-sm text-zinc-300 space-y-1 mb-4">
          <li>鼓谱 {info.counts.scores} · 文件夹 {info.counts.libraryFolders} · 归类条目 {info.counts.libraryItems}</li>
          <li>课程类别 {info.counts.courseCategories} · 课程条目 {info.counts.courseItems}</li>
          <li>变速任务 {info.counts.tempoTasks}</li>
        </ul>
        {conflictCount > 0 ? (
          <>
            <p className="text-xs text-amber-300 mb-1">
              同名冲突 {conflictCount} 项（鼓谱 {info.conflicts.scores.length} · 变速任务 {info.conflicts.tempoTasks.length}）
            </p>
            <ul className="text-[11px] text-zinc-500 space-y-0.5 mb-3">
              {info.conflicts.scores.slice(0, 6).map((n, i) => <li key={`s${i}`}>📄 {n}</li>)}
              {info.conflicts.tempoTasks.slice(0, 6).map((n, i) => <li key={`t${i}`}>⏱ {n}</li>)}
              {conflictCount > 12 && <li>…</li>}
            </ul>
            <p className="text-[11px] text-zinc-500 mb-4">
              同名文件夹/类别按名称合并，不产生重复层级。跳过=保留本机内容，包内同名条目及其引用一并跳过；覆盖=用包内内容更新本机同名项；保留两者=包内条目以「… 副本」另存。
            </p>
            <div className="flex justify-end gap-2">
              <button onClick={onCancel} disabled={busy} className={btn}>取消</button>
              <button onClick={() => onApply("skip")} disabled={busy} className={btn}>跳过同名</button>
              <button onClick={() => onApply("overwrite")} disabled={busy} className={btn}>覆盖同名</button>
              <button onClick={() => onApply("keep_both")} disabled={busy} className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white">
                保留两者
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-zinc-500 mb-4">没有同名冲突。</p>
            <div className="flex justify-end gap-2">
              <button onClick={onCancel} disabled={busy} className={btn}>取消</button>
              <button
                onClick={() => onApply("skip")}
                disabled={busy}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                导入
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function Repo() {
  const [params, setParams] = useSearchParams();
  const initial = (params.get("tab") as typeof TABS[number]["key"]) || "library";
  const [tab, setTab] = useState<typeof TABS[number]["key"]>(
    TABS.some((t) => t.key === initial) ? initial : "library",
  );
  const [bump, setBump] = useState(0);
  const [scan, setScan] = useState<{ path: string; info: RepoScan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 5000); };
  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));

  async function doExportAll() {
    if (busy) return;
    setBusy(true);
    try {
      const p = await exportRepo("all");
      if (p) show(`已导出：${p}`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function pickPackage() {
    if (busy) return;
    setBusy(true);
    try {
      const picked = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
      if (typeof picked !== "string") return;
      setScan({ path: picked, info: await repoImportScan(picked) });
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function apply(mode: RepoConflictMode) {
    const target = scan;
    setScan(null);
    if (!target) return;
    setBusy(true);
    try {
      show(summarize(await repoImport(target.path, mode)));
      setBump((b) => b + 1);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="数据仓库" subtitle="鼓谱库 · 课程库 · 变速任务" />
      <div className="px-8 pt-4">
        <div className="flex gap-1 border-b border-zinc-800 mb-4">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => {
                setTab(t.key);
                setParams({ tab: t.key });
              }}
              className={`px-5 py-2.5 text-sm border-b-2 -mb-px transition-colors ${
                tab === t.key ? "border-violet-400 text-violet-300" : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {t.label}
            </button>
          ))}
          <div className="flex-1" />
          <div className="flex gap-2 mb-1">
            <button
              onClick={pickPackage}
              disabled={busy}
              className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm"
              title="导入另一台设备或别人分享的导出包"
            >
              ⬇ 导入…
            </button>
            <button
              onClick={doExportAll}
              disabled={busy}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              title="三个库打包成一个 JSON 文件"
            >
              ⬆ 导出全部
            </button>
          </div>
        </div>
      </div>
      {err && (
        <div className="px-8 pb-2">
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
          </div>
        </div>
      )}
      <div className="px-8 pb-8">
        {tab === "library" && <Library key={bump} embedded />}
        {tab === "courses" && <Courses key={bump} embedded />}
        {tab === "tempo" && <TempoTasks key={bump} embedded />}
      </div>
      {scan && (
        <ImportDialog
          path={scan.path}
          info={scan.info}
          busy={busy}
          onCancel={() => setScan(null)}
          onApply={apply}
        />
      )}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50 max-w-[80vw]">
          {toast}
        </div>
      )}
    </>
  );
}
