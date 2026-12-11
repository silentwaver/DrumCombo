import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { open } from "@tauri-apps/plugin-dialog";
import ContextMenu, { MenuEntry } from "../components/ContextMenu";
import ConfirmDialog from "../components/ConfirmDialog";
import PromptDialog from "../components/PromptDialog";
import StaffNotation, { STAFF_LEGEND } from "../components/StaffNotation";
import {
  LibFolder,
  LibItem,
  ScoreMetaJson,
  defaultMidiExportDir,
  getSetting,
  libFolderCreate,
  libFolderDelete,
  libFolderList,
  libFolderRename,
  libItemAdd,
  libItemDelete,
  libItemList,
  libItemMove,
  scoreDelete,
  scoreExportMidiToFile,
  scoreImportMidi,
  scoreList,
  scoreLoad,
  scoreRename,
  scoreSave,
  scoreSetMeta,
} from "../lib/backend";
import { DrumScore, ScoreMeta } from "../lib/types";
import { exportRepo } from "../lib/repoExport";
import { Card, PageHeader } from "../components/ui";

interface MenuState { x: number; y: number; items: MenuEntry[] }
interface DragPayload { scoreId: number; itemId: number | null }

export default function Library({ embedded = false }: { embedded?: boolean }) {
  const navigate = useNavigate();
  const [folders, setFolders] = useState<LibFolder[]>([]);
  const [items, setItems] = useState<LibItem[]>([]);
  const [scores, setScores] = useState<ScoreMeta[]>([]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [selected, setSelected] = useState<string | null>(null); // row key
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ title: string; score: DrumScore } | null>(null);
  const [metaFor, setMetaFor] = useState<{ id: number; title: string } | null>(null);
  const [meta, setMeta] = useState<ScoreMetaJson>({});
  const [addModalFor, setAddModalFor] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<{ scoreId: number; title: string } | null>(null);
  const dragRef = useRef<DragPayload | null>(null);
  const [promptReq, setPromptReq] = useState<{ title: string; initial: string; fn: (v: string) => Promise<void> } | null>(null);
  const ask = (title: string, initial: string, fn: (v: string) => Promise<void>) => setPromptReq({ title, initial, fn });
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 2400); };
  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));
  const mut = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const location = useLocation();

  function refresh() {
    libFolderList().then(setFolders).catch(fail);
    libItemList().then(setItems).catch(fail);
    scoreList().then((l) => setScores(l as ScoreMeta[])).catch(() => {});
  }
  useEffect(refresh, []);

  // incoming: highlight a score from Courses "转到鼓谱库对应文件"
  useEffect(() => {
    const st = location.state as { selectScoreId?: number } | null;
    if (!st?.selectScoreId) return;
    const sid = st.selectScoreId;
    const it = items.find((i) => i.scoreId === sid);
    if (it && it.folderId !== null) {
      setExpanded((p) => new Set(p).add(it.folderId as number));
      setSelected("i" + it.id);
    } else {
      setSelected("s" + sid);
    }
    window.history.replaceState({}, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, items]);

  const childrenOf = (parentId: number | null) => folders.filter((f) => f.parentId === parentId);
  const itemsOf = (folderId: number) => items.filter((i) => i.folderId === folderId);
  // root shows only scores not filed into any folder (move semantics, not copy)
  const rootScores = useMemo(
    () => scores.filter((s) => !items.some((i) => i.scoreId === s.id)),
    [scores, items],
  );

  async function exportDir(): Promise<string> {
    const cfg = await getSetting("midi.export_dir").catch(() => null);
    if (cfg) return cfg;
    return defaultMidiExportDir();
  }

  async function doExport(scoreId: number) {
    try {
      const dir = await exportDir();
      const path = await scoreExportMidiToFile(scoreId, dir);
      show(`MIDI 已导出：${path}`);
    } catch (e) { fail(e); }
  }

  async function doExportLibrary() {
    await mut(async () => {
      const p = await exportRepo("library");
      if (p) show(`已导出：${p}`);
    });
  }

  const openScore = (id: number) => navigate("/scores", { state: { loadScoreId: id } });

  async function openPreview(id: number, title: string) {
    try {
      const s = (await scoreLoad(id)) as DrumScore;
      setPreview({ title, score: s });
    } catch (e) { fail(e); }
  }

  async function openMeta(id: number, title: string) {
    try {
      const s = (await scoreLoad(id)) as DrumScore & { meta?: ScoreMetaJson };
      setMeta(s.meta ?? {});
    } catch { setMeta({}); }
    setMetaFor({ id, title });
  }

  async function duplicateScore(scoreId: number, intoFolder: number | null) {
    const s = (await scoreLoad(scoreId)) as DrumScore;
    const title = `${s.title} 副本`;
    const newId = await scoreSave(null, title, s, null);
    if (intoFolder !== null) await libItemAdd(intoFolder, title, newId);
    refresh();
    show(`已创建副本：${title}`);
  }

  async function importMidi() {
    const picked = await open({ multiple: false, filters: [{ name: "MIDI", extensions: ["mid", "midi"] }] });
    if (typeof picked !== "string") return;
    await mut(async () => {
      try {
        const s = (await scoreImportMidi(picked)) as DrumScore;
        const title = s.title || picked.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
        await scoreSave(null, title, s, null);
        refresh();
        show(`MIDI 已导入：${title}`);
      } catch (e) { fail(e); }
    });
  }

  // ---------- drag & drop ----------
  function dragStart(e: React.DragEvent, payload: DragPayload) {
    dragRef.current = payload;
    e.dataTransfer.setData("application/x-drumcombo", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "move";
  }
  function readPayload(e: React.DragEvent): DragPayload | null {
    try {
      const raw = e.dataTransfer.getData("application/x-drumcombo");
      if (raw) return JSON.parse(raw) as DragPayload;
    } catch { /* ignore */ }
    return dragRef.current;
  }
  function dropOnFolder(e: React.DragEvent, folderId: number | null) {
    e.preventDefault();
    e.stopPropagation(); // prevent the root container from also handling this drop
    const d = readPayload(e);
    dragRef.current = null;
    if (!d) return;
    mut(async () => {
      if (folderId === null) {
        if (d.itemId) await libItemDelete(d.itemId); // back to root
      } else if (d.itemId) {
        await libItemMove(d.itemId, folderId);
      } else {
        const title = scores.find((s) => s.id === d.scoreId)?.title ?? "鼓谱";
        await libItemAdd(folderId, title, d.scoreId); // filed: disappears from root
      }
      refresh();
    });
  }

  // ---------- menus ----------
  function scoreMenu(e: React.MouseEvent, scoreId: number, title: string, itemId: number | null, inFolder: number | null, rowKey: string) {
    e.preventDefault();
    e.stopPropagation();
    setSelected(rowKey);
    const moveEntries: MenuEntry[] = [
      { label: "　↩ 移回根目录", onClick: () => mut(async () => { if (itemId) { await libItemDelete(itemId); refresh(); } }), disabled: itemId === null },
      ...folders.map((f) => ({
        label: `　📁 移动到：${f.name}`,
        onClick: () => mut(async () => {
          if (itemId) await libItemMove(itemId, f.id);
          else await libItemAdd(f.id, title, scoreId);
          refresh();
        }),
        disabled: inFolder === f.id,
      })),
    ];
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: `📄 ${title}`, disabled: true },
        { separator: true, label: "" },
        { label: "打开（或双击）", onClick: () => openScore(scoreId) },
        { label: "复制（创建副本）", onClick: () => { setClipboard({ scoreId, title }); show("已复制，到目标位置右键粘贴"); } },
        { label: "重命名…", onClick: () => mut(async () => { await ask("鼓谱新名称", title, async (n) => { await scoreRename(scoreId, n); refresh(); }); }) },
        { label: "五线谱预览", onClick: () => openPreview(scoreId, title) },
        { label: "导出 MIDI", onClick: () => doExport(scoreId) },
        { label: "导出鼓谱（JSON）…", onClick: () => mut(async () => { const p = await exportRepo("score", { scoreId }); if (p) show(`已导出：${p}`); }) },
        { label: "元数据…", onClick: () => openMeta(scoreId, title) },
        { separator: true, label: "" },
        ...moveEntries,
        { separator: true, label: "" },
        {
          label: itemId !== null ? "从文件夹移除（回到根目录）" : "delete score",
          danger: true,
          onClick: () => mut(async () => {
            if (itemId !== null) {
              await libItemDelete(itemId);
              refresh();
            } else {
              setConfirmReq({ message: `删除鼓谱「${title}」？此操作不可撤销。`, fn: async () => { await scoreDelete(scoreId); refresh(); } });
            }
          }),
        },
        ...(itemId !== null
          ? [{
              label: "删除鼓谱本体（含所有文件夹引用）",
              danger: true,
              onClick: () => setConfirmReq({ message: `删除鼓谱「${title}」本体？其在所有文件夹中的引用将一并删除，不可撤销。`, fn: async () => { await scoreDelete(scoreId); refresh(); } }),
            }]
          : []),
      ],
    });
  }

  function folderMenu(e: React.MouseEvent, folder: LibFolder) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: `📁 ${folder.name}`, disabled: true },
        { separator: true, label: "" },
        { label: "＋ 新建子文件夹", onClick: () => mut(async () => { await ask("子文件夹名称", "新文件夹", async (n) => { await libFolderCreate(folder.id, n); setExpanded((p) => new Set(p).add(folder.id)); refresh(); }); }) },
        { label: "添加鼓谱到此…", onClick: () => setAddModalFor(folder.id) },
        { label: "粘贴副本到此", disabled: !clipboard, onClick: () => mut(async () => { if (clipboard) await duplicateScore(clipboard.scoreId, folder.id); }) },
        { label: "重命名…", onClick: () => mut(async () => { await ask("重命名文件夹", folder.name, async (n) => { await libFolderRename(folder.id, n); refresh(); }); }) },
        { label: "导出此文件夹（含子级）…", onClick: () => mut(async () => { const p = await exportRepo("library_folder", { folderId: folder.id }); if (p) show(`已导出：${p}`); }) },
        { separator: true, label: "" },
        { label: "删除文件夹", danger: true, onClick: () => setConfirmReq({ message: `删除文件夹「${folder.name}」及子内容？（鼓谱本体保留）`, fn: async () => { await libFolderDelete(folder.id); refresh(); } }) },
      ],
    });
  }

  function rootMenu(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "鼓谱库根目录", disabled: true },
        { separator: true, label: "" },
        { label: "＋ 新建文件夹", onClick: () => mut(async () => { await ask("文件夹名称", `新文件夹 ${folders.length + 1}`, async (n) => { await libFolderCreate(null, n); refresh(); }); }) },
        { label: "粘贴副本到此", disabled: !clipboard, onClick: () => mut(async () => { if (clipboard) await duplicateScore(clipboard.scoreId, null); }) },
        { label: "导入 MIDI…", onClick: importMidi },
        { label: "导出整个鼓谱库…", onClick: doExportLibrary },
      ],
    });
  }

  // ---------- render ----------
  function renderFolder(folder: LibFolder, depth: number) {
    const isOpen = expanded.has(folder.id);
    return (
      <li key={`f${folder.id}`}>
        <div
          className="flex items-center gap-2 py-1.5 pr-2 rounded-md hover:bg-zinc-800/70 cursor-default"
          style={{ paddingLeft: depth * 18 + 8 }}
          onContextMenu={(e) => folderMenu(e, folder)}
          onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
          onDrop={(e) => dropOnFolder(e, folder.id)}
          onClick={() => setExpanded((p) => { const n = new Set(p); if (n.has(folder.id)) n.delete(folder.id); else n.add(folder.id); return n; })}
        >
          <span className="text-zinc-500 w-4 text-xs">{isOpen ? "▼" : "▶"}</span>
          <span className="text-sm text-zinc-200">📁 {folder.name}</span>
          <span className="text-[11px] text-zinc-600">{itemsOf(folder.id).length} 谱 · {childrenOf(folder.id).length} 子夹</span>
        </div>
        {isOpen && (
          <ul>
            {childrenOf(folder.id).map((f) => renderFolder(f, depth + 1))}
            {itemsOf(folder.id).map((it) => {
              const sc = scores.find((s) => s.id === it.scoreId);
              return renderScoreRow(it.scoreId, it.title, it.id, folder.id, depth + 1, `i${it.id}`, sc?.updatedAt);
            })}
          </ul>
        )}
      </li>
    );
  }

  function renderScoreRow(scoreId: number, title: string, itemId: number | null, inFolder: number | null, depth: number, rowKey: string, updatedAt?: string) {
    const isSel = selected === rowKey;
    return (
      <li
        key={rowKey}
        draggable
        onDragStart={(e) => dragStart(e, { scoreId, itemId })}
        onDragEnd={() => { dragRef.current = null; }}
        onClick={() => setSelected(rowKey)}
        onDoubleClick={() => openScore(scoreId)}
        onContextMenu={(e) => scoreMenu(e, scoreId, title, itemId, inFolder, rowKey)}
        className={`flex items-center gap-2 py-1.5 pr-2 rounded-md cursor-default ${isSel ? "bg-violet-500/20 outline outline-1 outline-violet-500/60" : "hover:bg-zinc-800/70"}`}
        style={{ paddingLeft: depth * 18 + 26 }}
        title="双击打开 · 右键菜单 · 拖拽移动"
      >
        <span className="text-zinc-500 text-xs">📄</span>
        <span className="text-sm text-zinc-300 truncate max-w-72">{title}</span>
        {updatedAt && <span className="text-[10px] text-zinc-600">{updatedAt.slice(0, 10)}</span>}
      </li>
    );
  }

  return (
    <>
      {!embedded && <PageHeader title="鼓谱库" subtitle="鼓谱管理" />}
      <div className={embedded ? "space-y-4" : "px-8 pt-4 pb-8 space-y-4 max-w-6xl"}>
        <div className="flex justify-end gap-2">
          <button
            onClick={doExportLibrary}
            disabled={busy}
            title="文件夹层级 + 归类关系 + 鼓谱数据，导出为 JSON 包"
            className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm"
          >
            ⬆ 导出
          </button>
          <button onClick={importMidi} disabled={busy} className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white">
            ⬇ 导入 MIDI
          </button>
        </div>

        {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">{err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button></div>}

        <Card>
          <div onContextMenu={rootMenu}>
            <ul
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
              onDrop={(e) => dropOnFolder(e, null)}
              className="min-h-40"
            >
              {childrenOf(null).map((f) => renderFolder(f, 0))}
              {rootScores.map((s) => renderScoreRow(s.id, s.title, null, null, 0, `s${s.id}`, s.updatedAt))}
              {folders.length === 0 && rootScores.length === 0 && (
                <li className="text-sm text-zinc-600 py-6 text-center">库为空——右键新建文件夹，或右上角导入 MIDI；工作台保存的鼓谱会自动出现在根目录</li>
              )}
            </ul>
            <p className="text-[11px] text-zinc-600 mt-2 border-t border-zinc-800 pt-2">
              根目录=未归类鼓谱 · 拖入文件夹即归类（根目录不再显示）· 拖回空白处移回根目录 · 复制/粘贴创建独立副本
            </p>
          </div>
        </Card>

        {addModalFor !== null && (
          <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setAddModalFor(null)}>
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[520px] max-h-[70vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-sm font-semibold mb-3">添加鼓谱到「{folders.find((f) => f.id === addModalFor)?.name}"</h2>
              <ul className="space-y-1">
                {rootScores.map((s) => (
                  <li key={s.id}>
                    <button
                      onClick={() => mut(async () => { await libItemAdd(addModalFor, s.title, s.id); setAddModalFor(null); refresh(); })}
                      className="w-full text-left px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500 text-sm"
                    >
                      {s.title}
                    </button>
                  </li>
                ))}
                {rootScores.length === 0 && <li className="text-xs text-zinc-600">根目录暂无未归类鼓谱</li>}
              </ul>
            </div>
          </div>
        )}

        {preview && (
          <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setPreview(null)}>
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[86vw] max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-zinc-200">五线谱预览 — {preview.title}</h2>
                <button onClick={() => setPreview(null)} className="text-zinc-500 hover:text-zinc-200 text-sm px-2">✕</button>
              </div>
              <StaffNotation score={preview.score} playhead={-1} measuresPerLine={4} maxHeight="60vh" />
              <p className="text-[11px] text-zinc-600 mt-2">{STAFF_LEGEND}</p>
            </div>
          </div>
        )}

        {metaFor && (
          <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setMetaFor(null)}>
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[560px] max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-zinc-200">元数据 — {metaFor.title}</h2>
                <button onClick={() => setMetaFor(null)} className="text-zinc-500 hover:text-zinc-200 text-sm px-2">✕</button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-zinc-500">歌曲分类
                  <input value={meta.category ?? ""} onChange={(e) => setMeta({ ...meta, category: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200" placeholder="如：Funk / 摇滚 / 练习曲" />
                </label>
                <label className="text-xs text-zinc-500">标签（逗号分隔）
                  <input value={meta.tags ?? ""} onChange={(e) => setMeta({ ...meta, tags: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200" placeholder="如：十六分, 双踩" />
                </label>
                <label className="text-xs text-zinc-500">来源/原曲
                  <input value={meta.source ?? ""} onChange={(e) => setMeta({ ...meta, source: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200" />
                </label>
                <label className="text-xs text-zinc-500">备注
                  <input value={meta.notes ?? ""} onChange={(e) => setMeta({ ...meta, notes: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm text-zinc-200" />
                </label>
              </div>
              <div className="flex gap-2 mt-4">
                <button
                  onClick={() => mut(async () => { await scoreSetMeta(metaFor.id, meta); setMetaFor(null); refresh(); show("元数据已保存"); })}
                  disabled={busy}
                  className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
                >
                  保存
                </button>
                <button onClick={() => setMetaFor(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              </div>
            </div>
          </div>
        )}
      </div>

      {promptReq && (
        <PromptDialog
          title={promptReq.title}
          initial={promptReq.initial}
          onSubmit={async (v) => { await promptReq.fn(v); setPromptReq(null); }}
          onClose={() => setPromptReq(null)}
        />
      )}
      {confirmReq && (
        <ConfirmDialog
          message={confirmReq.message}
          onConfirm={async () => { await confirmReq.fn(); }}
          onClose={() => setConfirmReq(null)}
        />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50">{toast}</div>}
    </>
  );
}
