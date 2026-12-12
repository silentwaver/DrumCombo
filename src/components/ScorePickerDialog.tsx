import { useEffect, useMemo, useState } from "react";
import { LibFolder, LibItem, libFolderList, libItemList, scoreList } from "../lib/backend";
import { ScoreMeta } from "../lib/types";

export interface ScorePick {
  scoreId: number;
  title: string;
}

/** Shared score chooser: folder tree + search + category filter + multi-select. */
export default function ScorePickerDialog({
  title = "添加鼓谱",
  confirmLabel = "添加",
  excludeIds = [],
  onPick,
  onClose,
}: {
  title?: string;
  confirmLabel?: string;
  excludeIds?: number[];
  onPick: (picks: ScorePick[]) => void;
  onClose: () => void;
}) {
  const [folders, setFolders] = useState<LibFolder[]>([]);
  const [items, setItems] = useState<LibItem[]>([]);
  const [scores, setScores] = useState<ScoreMeta[]>([]);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<string>("all"); // all | unfiled | <folderId>
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState<Set<number>>(new Set());

  useEffect(() => {
    libFolderList().then(setFolders).catch(() => {});
    libItemList().then(setItems).catch(() => {});
    scoreList().then((l) => setScores(l as ScoreMeta[])).catch(() => {});
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);
  const titleOf = (id: number) => scores.find((s) => s.id === id)?.title ?? "鼓谱";
  const childrenOf = (p: number | null) => folders.filter((f) => f.parentId === p);
  const itemsOf = (f: number) => items.filter((i) => i.folderId === f);
  const rootScores = useMemo(() => scores.filter((s) => !items.some((i) => i.scoreId === s.id)), [scores, items]);

  /** All score ids under a folder, including nested folders. */
  function subtreeIds(folderId: number): number[] {
    const out: number[] = [];
    const walk = (id: number) => {
      for (const it of itemsOf(id)) out.push(it.scoreId);
      for (const c of childrenOf(id)) walk(c.id);
    };
    walk(folderId);
    return out;
  }

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    let list = scores;
    if (cat === "unfiled") list = rootScores;
    else if (cat !== "all") {
      const ids = new Set(subtreeIds(Number(cat)));
      list = scores.filter((s) => ids.has(s.id));
    }
    if (q) list = list.filter((s) => s.title.toLowerCase().includes(q));
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scores, items, folders, cat, q]);

  const flatMode = q !== "" || cat !== "all";

  function toggle(id: number) {
    if (excluded.has(id)) return;
    setSel((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  function toggleMany(ids: number[]) {
    const usable = ids.filter((i) => !excluded.has(i));
    if (usable.length === 0) return;
    setSel((p) => {
      const n = new Set(p);
      const allIn = usable.every((i) => n.has(i));
      for (const i of usable) {
        if (allIn) n.delete(i);
        else n.add(i);
      }
      return n;
    });
  }

  function row(scoreId: number, label: string, depth: number, key: string) {
    const on = sel.has(scoreId);
    const off = excluded.has(scoreId);
    return (
      <li key={key}>
        <div
          onClick={() => toggle(scoreId)}
          className={`flex items-center gap-2 py-1.5 pr-2 rounded-md cursor-default ${
            off ? "opacity-40" : on ? "bg-violet-500/20" : "hover:bg-zinc-800/70"
          }`}
          style={{ paddingLeft: depth * 18 + 8 }}
        >
          <input type="checkbox" readOnly checked={on} disabled={off} className="pointer-events-none" />
          <span className="text-zinc-500 text-xs">📄</span>
          <span className="text-sm text-zinc-300 truncate max-w-80">{label}</span>
          {off && <span className="text-[10px] text-zinc-500">已添加</span>}
        </div>
      </li>
    );
  }

  function folderNode(folder: LibFolder, depth: number) {
    const open = expanded.has(folder.id);
    const ids = subtreeIds(folder.id);
    return (
      <li key={`f${folder.id}`}>
        <div
          className="flex items-center gap-2 py-1.5 pr-2 rounded-md hover:bg-zinc-800/70 cursor-default"
          style={{ paddingLeft: depth * 18 + 8 }}
          onClick={() =>
            setExpanded((p) => {
              const n = new Set(p);
              if (n.has(folder.id)) n.delete(folder.id);
              else n.add(folder.id);
              return n;
            })
          }
        >
          <span className="text-zinc-500 w-4 text-xs">{open ? "▼" : "▶"}</span>
          <input
            type="checkbox"
            readOnly
            checked={ids.length > 0 && ids.every((i) => sel.has(i) || excluded.has(i))}
            onClick={(e) => {
              e.stopPropagation();
              toggleMany(ids);
            }}
            className="pointer-events-auto"
          />
          <span className="text-sm text-zinc-200">📁 {folder.name}</span>
          <span className="text-[11px] text-zinc-600">{ids.length} 谱</span>
        </div>
        {open && (
          <ul>
            {childrenOf(folder.id).map((f) => folderNode(f, depth + 1))}
            {itemsOf(folder.id).map((it) => row(it.scoreId, it.title, depth + 1, `i${it.id}`))}
          </ul>
        )}
      </li>
    );
  }

  const picks: ScorePick[] = [...sel].map((id) => ({ scoreId: id, title: titleOf(id) }));

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div
        className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[720px] max-h-[82vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-zinc-200">{title}</h2>
          <button onClick={onClose} className="text-zinc-500 hover:text-zinc-200 text-sm px-2">✕</button>
        </div>

        <div className="flex items-center gap-2 mb-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索鼓谱名称…"
            className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200"
          />
          <select
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-300"
          >
            <option value="all">全部分类</option>
            <option value="unfiled">未归类</option>
            {folders.map((f) => (
              <option key={f.id} value={String(f.id)}>📁 {f.name}</option>
            ))}
          </select>
          <button onClick={() => toggleMany(filtered.map((s) => s.id))} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">
            全选/取消
          </button>
          <button onClick={() => setSel(new Set())} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">
            清空
          </button>
        </div>

        <div className="flex-1 overflow-y-auto bg-zinc-950/60 border border-zinc-800 rounded-lg p-2 min-h-52">
          {flatMode ? (
            <ul>
              {filtered.map((s) => row(s.id, s.title, 0, `s${s.id}`))}
              {filtered.length === 0 && <li className="text-xs text-zinc-600 py-6 text-center">无匹配鼓谱</li>}
            </ul>
          ) : (
            <ul>
              {childrenOf(null).map((f) => folderNode(f, 0))}
              {rootScores.length > 0 && (
                <li className="mt-2 pt-2 border-t border-zinc-800">
                  <div className="flex items-center gap-2 py-1 px-2 text-[11px] text-zinc-500">
                    未归类
                    <button className="underline hover:text-zinc-300" onClick={() => toggleMany(rootScores.map((s) => s.id))}>全选</button>
                  </div>
                  <ul>{rootScores.map((s) => row(s.id, s.title, 0, `s${s.id}`))}</ul>
                </li>
              )}
              {scores.length === 0 && <li className="text-xs text-zinc-600 py-6 text-center">鼓谱库为空——先到鼓谱工作台保存鼓谱</li>}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between mt-3">
          <span className="text-[11px] text-zinc-500">已选 {picks.length} 份 · 同一鼓谱可被多个计划引用</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
            <button
              disabled={picks.length === 0}
              onClick={() => onPick(picks)}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
            >
              {confirmLabel}（{picks.length}）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
