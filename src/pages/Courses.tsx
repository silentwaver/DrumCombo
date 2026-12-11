import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import ContextMenu, { MenuEntry } from "../components/ContextMenu";
import ConfirmDialog from "../components/ConfirmDialog";
import PromptDialog from "../components/PromptDialog";
import {
  CourseCategory,
  CourseItem,
  SectionProgress,
  courseCatCreate,
  courseCatDelete,
  courseCatList,
  courseCatRename,
  courseItemAdd,
  courseItemDelete,
  courseItemList,
  courseItemMove,
  courseItemRename,
  loadCourseCatalog,
  progressList,
  scoreList,
} from "../lib/backend";
import { ScoreMeta } from "../lib/types";
import { exportRepo } from "../lib/repoExport";
import { t } from "../i18n/content";
import { Card, PageHeader } from "../components/ui";

interface Section {
  sectionId: string;
  displayNumber: number;
  scoreQuery: string;
  description?: string;
}
interface Course {
  id: string;
  category: string;
  difficulty: number;
  chapterNo: number;
  title: string;
  sections: Section[];
}
interface CourseSet {
  id: string;
  title: string;
  description: string;
  courses: Course[];
}
interface Catalog {
  schemaVersion: number;
  sets: CourseSet[];
}

const setNames: Record<string, string> = {
  "basic-drum": "循序渐进架子鼓课程",
  "stick-control": "基础手法训练（Stick Control）",
};

interface MenuState { x: number; y: number; items: MenuEntry[] }

export default function Courses({ embedded = false }: { embedded?: boolean }) {
  const [tab, setTab] = useState<"builtin" | "custom">("builtin");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<Course | null>(null);
  const [progress, setProgress] = useState<Map<string, SectionProgress>>(new Map());
  const navigate = useNavigate();

  // custom course tree
  const [cats, setCats] = useState<CourseCategory[]>([]);
  const [items, setItems] = useState<CourseItem[]>([]);
  const [scores, setScores] = useState<ScoreMeta[]>([]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [addFor, setAddFor] = useState<number | null>(null);
  const [addSearch, setAddSearch] = useState("");
  const courseDragRef = useRef<number | null>(null);
  const [promptReq, setPromptReq] = useState<{ title: string; initial: string; fn: (v: string) => Promise<void> } | null>(null);
  const [confirmReq, setConfirmReq] = useState<{ message: string; fn: () => Promise<void> } | null>(null);
  const ask = (title: string, initial: string, fn: (v: string) => Promise<void>) => setPromptReq({ title, initial, fn });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3000); };
  const mut = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { setErr(String((e as { message?: string })?.message ?? e)); } finally { setBusy(false); }
  };

  function refreshCustom() {
    courseCatList().then(setCats).catch(() => {});
    courseItemList().then(setItems).catch(() => {});
    scoreList().then((l) => setScores(l as ScoreMeta[])).catch(() => {});
  }

  useEffect(() => {
    loadCourseCatalog()
      .then((c) => setCatalog(c as Catalog))
      .catch((e) => setErr(String(e?.message ?? e)));
    progressList()
      .then((list) => setProgress(new Map(list.map((p) => [p.sectionId, p]))))
      .catch(() => {});
    refreshCustom();
  }, []);

  function catMenu(e: React.MouseEvent, cat: CourseCategory) {
    e.preventDefault();
    e.stopPropagation();
    const catItems = items.filter((i) => i.categoryId === cat.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "＋ 新建子类别", onClick: () => mut(async () => { await ask("子类别名称", "新类别", async (n) => { await courseCatCreate(cat.id, n); setExpanded((p) => new Set(p).add(cat.id)); refreshCustom(); }); }) },
        { label: "添加已保存鼓谱…", onClick: () => setAddFor(cat.id) },
        { label: "重命名…", onClick: () => mut(async () => { await ask("类别新名称", cat.name, async (n) => { await courseCatRename(cat.id, n); refreshCustom(); }); }) },
        { label: "导出此类别（含子级）…", onClick: () => mut(async () => { const p = await exportRepo("course_category", { categoryId: cat.id }); if (p) show(`已导出：${p}`); }) },
        { separator: true, label: "" },
        { label: `删除类别（${catItems.length} 项）`, danger: true, onClick: () => setConfirmReq({ message: `删除类别「${cat.name}」及其 ${catItems.length} 项？`, fn: async () => { await courseCatDelete(cat.id); refreshCustom(); } }) },
      ],
    });
  }

  function itemMenu(e: React.MouseEvent, it: CourseItem) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "打开（或双击）", onClick: () => navigate("/scores", { state: { loadScoreId: it.scoreId } }) },
        { label: "重命名（仅课程内别名）…", onClick: () => mut(async () => { await ask("课程内名称", it.title, async (n) => { await courseItemRename(it.id, n); refreshCustom(); }); }) },
        { label: "转到鼓谱库对应文件", onClick: () => navigate("/library", { state: { selectScoreId: it.scoreId } }) },
        { label: "导出鼓谱（JSON）…", onClick: () => mut(async () => { const p = await exportRepo("score", { scoreId: it.scoreId }); if (p) show(`已导出：${p}`); }) },
        { separator: true, label: "" },
        { label: "从类别移除", danger: true, onClick: () => mut(async () => { await courseItemDelete(it.id); refreshCustom(); }) },
      ],
    });
  }

  const childrenCats = (parentId: number | null) => cats.filter((c) => c.parentId === parentId);

  function renderCat(cat: CourseCategory, depth: number) {
    const catItems = items.filter((i) => i.categoryId === cat.id);
    const isOpen = expanded.has(cat.id);
    return (
      <li key={cat.id}>
        <div
          className="flex items-center gap-2 py-1.5 pr-2 rounded-md hover:bg-zinc-800/70 cursor-default"
          style={{ paddingLeft: depth * 18 + 8 }}
          onClick={() => setExpanded((p) => { const n = new Set(p); if (n.has(cat.id)) n.delete(cat.id); else n.add(cat.id); return n; })}
          onContextMenu={(e) => catMenu(e, cat)}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-drumcombo-cat")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const raw = e.dataTransfer.getData("application/x-drumcombo-cat");
            const id = raw ? +raw : courseDragRef.current;
            courseDragRef.current = null;
            if (id) mut(async () => { await courseItemMove(id, cat.id); refreshCustom(); });
          }}
        >
          <span className="text-zinc-500 w-4 text-xs">{isOpen ? "▼" : "▶"}</span>
          <span className="text-sm text-zinc-200">📁 {cat.name}</span>
          <span className="text-[11px] text-zinc-600">{catItems.length} 项 · {childrenCats(cat.id).length} 子类别</span>
        </div>
        {isOpen && (
          <ul>
            {childrenCats(cat.id).map((c) => renderCat(c, depth + 1))}
            {catItems.map((it) => (
              <li
                key={it.id}
                draggable
                onDragStart={(e) => { courseDragRef.current = it.id; e.dataTransfer.setData("application/x-drumcombo-cat", String(it.id)); e.dataTransfer.effectAllowed = "move"; }}
                onDragEnd={() => { courseDragRef.current = null; }}
                className="flex items-center gap-2 py-1.5 pr-2 rounded-md hover:bg-zinc-800/70 cursor-default"
                style={{ paddingLeft: (depth + 1) * 18 + 26 }}
                onDoubleClick={() => navigate("/scores", { state: { loadScoreId: it.scoreId } })}
                onContextMenu={(e) => itemMenu(e, it)}
                title="双击打开 · 右键菜单"
              >
                <span className="text-zinc-500 text-xs">📄</span>
                <span className="text-sm text-zinc-300 truncate">{it.title}{it.title !== it.scoreTitle ? <span className="text-zinc-500">（{it.scoreTitle}）</span> : null}</span>
              </li>
            ))}
            {catItems.length === 0 && childrenCats(cat.id).length === 0 && (
              <li className="text-xs text-zinc-600 py-1" style={{ paddingLeft: (depth + 1) * 18 + 26 }}>（空类别，右键添加）</li>
            )}
          </ul>
        )}
      </li>
    );
  }

  return (
    <>
      {!embedded && (
      <PageHeader
        title="课程库"
        subtitle={catalog ? (catalog.sets.length === 0 ? "内置课程待完善" : `${catalog.sets.reduce((n, s) => n + s.courses.length, 0)} 个内置课程 · ${catalog.sets.reduce((n, s) => n + s.courses.reduce((m, c) => m + c.sections.length, 0), 0)} 小节`) : "加载中…"}
      />
      )}
      <div className={embedded ? "pt-2" : "px-8 pt-4"}>
        <div className="flex gap-1 border-b border-zinc-800 mb-4">
          {([["builtin", "内置课程"], ["custom", "自定义课程"]] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`px-5 py-2.5 text-sm border-b-2 -mb-px transition-colors ${tab === k ? "border-violet-400 text-violet-300" : "border-transparent text-zinc-500 hover:text-zinc-300"}`}
            >
              {label}
            </button>
          ))}
          <div className="flex-1" />
          {tab === "custom" && (
            <div className="flex gap-2 mb-1">
              <button
                onClick={() => mut(async () => { const p = await exportRepo("courses"); if (p) show(`已导出：${p}`); })}
                disabled={busy}
                title="类别层级 + 条目 + 被引用的鼓谱，导出为 JSON 包"
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm"
              >
                ⬆ 导出
              </button>
              <button
                onClick={() => mut(async () => { await ask("新类别名称", `新类别 ${cats.length + 1}`, async (n) => { await courseCatCreate(null, n); refreshCustom(); }); })}
                disabled={busy}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white"
              >
                ＋ 新建类别
              </button>
            </div>
          )}
        </div>
      </div>

      {tab === "builtin" ? (
        <div className={embedded ? "pt-2 grid grid-cols-[1fr_1.2fr] gap-6" : "p-8 pt-2 grid grid-cols-[1fr_1.2fr] gap-6"}>
          <div className="space-y-6">
            {err && <Card title="错误"><p className="text-red-400 text-sm">{err}</p></Card>}
            {catalog && catalog.sets.length === 0 && (
              <Card title="内置课程">
                <p className="text-sm text-zinc-500">内置课程待完善。可在「自定义课程」中组织自己的鼓谱课程。</p>
              </Card>
            )}
            {catalog?.sets.map((set) => (
              <Card key={set.id} title={t(set.title) || setNames[set.id] || set.id}>
                <div className="grid grid-cols-2 gap-2">
                  {set.courses.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => setSelected(c)}
                      className={`text-left px-3 py-2 rounded-lg border text-sm transition-colors ${
                        selected?.id === c.id
                          ? "border-violet-500 bg-violet-500/10 text-violet-300"
                          : "border-zinc-800 bg-zinc-950 hover:border-zinc-600 text-zinc-300"
                      }`}
                    >
                      <div className="font-medium truncate">{t(c.title) || c.id}</div>
                      <div className="text-[11px] text-zinc-500">
                        {t(c.category)} · 难度 {c.difficulty} · {c.sections.length} 节
                      </div>
                    </button>
                  ))}
                </div>
              </Card>
            ))}
          </div>
          <Card title={selected ? `课程详情 — ${t(selected.title) || selected.id}` : "课程详情"}>
            {!selected ? (
              <p className="text-sm text-zinc-500">从左侧选择一个课程查看章节。</p>
            ) : (
              <ul className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
                {selected.sections.map((s, i) => {
                  const p = progress.get(s.sectionId);
                  return (
                    <li key={s.sectionId} className="border border-zinc-800 rounded-lg p-3 bg-zinc-950">
                      <div className="flex justify-between items-center gap-3">
                        <span className="text-sm font-medium">
                          第 {s.displayNumber ?? i + 1} 节
                          {p && (
                            <span className="ml-2 text-[11px] text-emerald-400">
                              ✓ 已练 {p.plays} 次{p.bestBpm ? ` · 最佳 ${p.bestBpm} BPM` : ""}
                            </span>
                          )}
                        </span>
                        <button
                          onClick={() => navigate("/scores", { state: { query: s.scoreQuery, title: `${t(selected.title) || selected.id} · 第${s.displayNumber ?? i + 1}节`, sectionId: s.sectionId } })}
                          className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-violet-600/80 hover:bg-violet-500 text-white"
                        >
                          在鼓谱工作台打开
                        </button>
                      </div>
                      {s.description && <p className="text-xs text-zinc-500 mt-1">{t(s.description)}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      ) : (
        <div className={embedded ? "pb-4 max-w-5xl" : "px-8 pb-8 max-w-5xl"}>
          {err && (
            <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2 mb-3">
              {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
            </div>
          )}
          <Card>
            {cats.length === 0 ? (
              <p className="text-sm text-zinc-600 py-4 text-center">尚无自定义类别——右上角「＋ 新建类别」，右键类别可添加鼓谱/导入 MIDI</p>
            ) : (
              <ul>
                {childrenCats(null).map((cat) => renderCat(cat, 0))}
              </ul>
            )}
          </Card>
        </div>
      )}

      {addFor !== null && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-6" onClick={() => setAddFor(null)}>
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[520px] max-h-[70vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-sm font-semibold mb-3">添加鼓谱到「{cats.find((c) => c.id === addFor)?.name}」</h2>
            <input
              value={addSearch}
              onChange={(e) => setAddSearch(e.target.value)}
              placeholder="搜索鼓谱名称…"
              className="w-full mb-2 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-sm"
              autoFocus
            />
            <ul className="space-y-1">
              {scores.filter((s) => !addSearch || s.title.toLowerCase().includes(addSearch.toLowerCase())).map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => mut(async () => { await courseItemAdd(addFor, s.title, s.id); setAddFor(null); refreshCustom(); })}
                    className="w-full text-left px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500 text-sm"
                  >
                    {s.title}
                  </button>
                </li>
              ))}
            </ul>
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
        <ConfirmDialog
          message={confirmReq.message}
          onConfirm={async () => { await confirmReq.fn(); }}
          onClose={() => setConfirmReq(null)}
        />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50 max-w-[80vw]">{toast}</div>}
    </>
  );
}
