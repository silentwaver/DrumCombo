import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as pdfjs from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { BeatAnalysis, RecentFile, analysisRun, fileExists, fsReadFile, recentAdd, recentFileDelete, recentList } from "../lib/backend";
import ConfirmDialog from "../components/ConfirmDialog";
import { Card, PageHeader } from "../components/ui";

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();

interface PageAnchor { page: number; time: number }

/** Tauri may deliver Vec<u8> as Uint8Array / ArrayBuffer / number[] depending on IPC path */
function toU8(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  throw new Error("无法读取文件字节");
}

export default function PdfPage() {
  const [fileName, setFileName] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [scale, setScale] = useState(1.2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentFile[]>([]);
  const [delConfirm, setDelConfirm] = useState<{ path: string; stale: boolean } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const taskRef = useRef<pdfjs.PDFDocumentLoadingTask | null>(null);
  const renderToken = useRef(0);

  // audio sync state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioName, setAudioName] = useState<string | null>(null);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [beats, setBeats] = useState<number[]>([]);
  const [anchors, setAnchors] = useState<PageAnchor[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderBusy, setRenderBusy] = useState(false);
  const analyzingRef = useRef(false);

  useEffect(() => {
    recentList("pdf").then(setRecents).catch(() => {});
  }, []);

  async function openPath(path: string) {
    setBusy(true);
    setErr(null);
    try {
      if (!(await fileExists(path))) {
        setBusy(false);
        setDelConfirm({ path, stale: true });
        return;
      }
      const raw = await fsReadFile(path);
      const bytes = toU8(raw);
      const task = pdfjs.getDocument({ data: bytes });
      const doc = await task.promise;
      await taskRef.current?.destroy().catch(() => {});
      taskRef.current = task;
      docRef.current = doc;
      setFileName(path.replace(/^.*[\\/]/, ""));
      setPageCount(doc.numPages);
      await recentAdd(path, "pdf");
      recentList("pdf").then(setRecents).catch(() => {});
      await renderAll(doc);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function renderAll(doc: pdfjs.PDFDocumentProxy) {
    const token = ++renderToken.current;
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = "";
    for (let i = 1; i <= doc.numPages; i++) {
      if (token !== renderToken.current) return;
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale });
      const wrap = document.createElement("div");
      wrap.className = "pdf-page mx-auto my-3 shadow-lg bg-white";
      wrap.dataset.page = String(i);
      wrap.style.width = `${viewport.width}px`;
      wrap.style.height = `${viewport.height}px`;
      wrap.style.position = "relative";
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      wrap.appendChild(canvas);
      const num = document.createElement("div");
      num.textContent = String(i);
      num.style.cssText = "position:absolute;bottom:-1.2em;left:50%;transform:translateX(-50%);font-size:10px;color:#71717a";
      wrap.appendChild(num);
      container.appendChild(wrap);
      await page.render({ canvas, viewport }).promise;
    }
  }

  async function pick() {
    const picked = await open({ multiple: false, filters: [{ name: "PDF 文件", extensions: ["pdf"] }] });
    if (typeof picked === "string") openPath(picked);
  }

  function zoom(delta: number) {
    if (renderBusy) return;
    const next = Math.min(3, Math.max(0.5, Math.round((scale + delta) * 100) / 100));
    setScale(next);
    if (docRef.current) {
      setRenderBusy(true);
      renderAll(docRef.current).finally(() => setRenderBusy(false));
    }
  }

  function fitWidth() {
    if (renderBusy || !docRef.current || !containerRef.current) return;
    docRef.current.getPage(1).then((p) => {
      const vp = p.getViewport({ scale: 1 });
      const w = containerRef.current!.clientWidth - 32;
      const next = Math.min(3, Math.max(0.5, w / vp.width));
      setScale(Math.round(next * 100) / 100);
      setRenderBusy(true);
      renderAll(docRef.current!).finally(() => setRenderBusy(false));
    });
  }

  function fullscreen() {
    containerRef.current?.requestFullscreen?.();
  }

  // ---- audio sync ----
  async function openAudio() {
    if (renderBusy) return;
    setRenderBusy(true);
    try {
      const picked = await open({ multiple: false, filters: [{ name: "音频文件", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }] });
      if (typeof picked !== "string") return;
      const raw = await fsReadFile(picked);
      const u8 = toU8(raw);
      const blob = new Blob([u8], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(url);
      setAudioName(picked.replace(/^.*[\\/]/, ""));
      setAudioPath(picked);
      setBeats([]);
      setAnchors([]);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setRenderBusy(false);
    }
  }

  function toggleAudio() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch((e) => setErr(`音频播放失败：${String(e?.message ?? e)}（请确认文件格式受支持：WAV/MP3/FLAC/OGG）`));
    } else {
      el.pause();
    }
  }

  function seek(t: number) {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = t;
    setCurrentTime(t);
  }

  async function analyzeBeats() {
    if (!audioPath || analyzingRef.current) return;
    analyzingRef.current = true;
    setBusy(true);
    try {
      const r: BeatAnalysis = await analysisRun(audioPath);
      setBeats(r.beats);
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
      analyzingRef.current = false;
    }
  }

  function addAnchor() {
    const el = audioRef.current;
    if (!el) return;
    const t = el.currentTime;
    setAnchors((prev) => {
      const next = [...prev.filter((a) => a.page !== currentPage), { page: currentPage, time: t }]
        .sort((a, b) => a.time - b.time);
      return next;
    });
  }

  function onAudioTime() {
    const el = audioRef.current;
    if (!el) return;
    setCurrentTime(el.currentTime);
    // auto-scroll to anchored page
    if (anchors.length > 0 && containerRef.current) {
      let target = anchors[0].page;
      for (const a of anchors) if (a.time <= el.currentTime) target = a.page;
      const elPage = containerRef.current.querySelector<HTMLElement>(`[data-page="${target}"]`);
      const box = containerRef.current.getBoundingClientRect();
      if (elPage) {
        const r = elPage.getBoundingClientRect();
        if (r.top < box.top || r.bottom > box.bottom) {
          elPage.scrollIntoView({ block: "start", behavior: "smooth" });
        }
      }
    }
  }

  return (
    <>
      <PageHeader title="PDF 鼓谱" subtitle="PDF 渲染与音乐对齐播放" />
      <div className="px-8 py-4 space-y-4">
        {err && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err}
          </div>
        )}

        <Card>
          <div className="flex items-center gap-3 flex-wrap">
            <button onClick={pick} className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-sm text-white">
              打开 PDF…
            </button>
            <span className="text-sm text-zinc-400 truncate max-w-72">
              {busy ? "加载中…" : fileName ? `${fileName} · ${pageCount} 页` : "未打开文件"}
            </span>
            <div className="flex-1" />
            <div className="flex items-center gap-1.5">
              <button onClick={() => zoom(-0.15)} disabled={!fileName} className="w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40">−</button>
              <span className="text-xs text-zinc-400 w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
              <button onClick={() => zoom(0.15)} disabled={!fileName} className="w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40">＋</button>
              <button onClick={fitWidth} disabled={!fileName} className="px-3 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs">适宽</button>
              <button onClick={fullscreen} disabled={!fileName} className="px-3 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs">全屏</button>
            </div>
          </div>
        </Card>

        {/* audio sync panel */}
        <Card>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-zinc-300 font-medium">音乐对齐播放</span>
            <button onClick={openAudio} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">选择音频…</button>
            <span className="text-xs text-zinc-500 truncate max-w-56">{audioName ?? "未选择"}</span>
            {audioUrl && (
              <>
                <button onClick={toggleAudio} className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs text-white">
                  {audioPlaying ? "Ⅱ 暂停" : "▶ 播放"}
                </button>
                <button onClick={analyzeBeats} disabled={busy} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs">
                  {busy ? "分析中…" : "分析节拍"}
                </button>
                <button onClick={addAnchor} className="px-3 py-1.5 rounded-lg bg-emerald-700/70 hover:bg-emerald-600 text-xs text-white" title="将当前页与当前播放时间绑定，播放时自动翻页">
                  ⚓ 锚定 第{currentPage}页 = {currentTime.toFixed(1)}s
                </button>
                <span className="text-[11px] text-zinc-600">{anchors.length} 个锚点{beats.length ? ` · ${beats.length} 拍` : ""}</span>
              </>
            )}
          </div>
          {audioUrl && (
            <div className="mt-3">
              <div
                className="relative h-8 bg-zinc-950 border border-zinc-800 rounded-lg cursor-pointer overflow-hidden"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = (e.clientX - rect.left) / rect.width;
                  seek(ratio * audioDuration);
                }}
                title="点击跳转"
              >
                {beats.map((b, i) => (
                  <div key={i} className="absolute top-0 bottom-0 w-px bg-sky-500/50" style={{ left: `${(b / audioDuration) * 100}%` }} />
                ))}
                {anchors.map((a, i) => (
                  <div key={`a${i}`} className="absolute top-0 bottom-0 w-0.5 bg-emerald-400" style={{ left: `${(a.time / audioDuration) * 100}%` }} title={`第${a.page}页`} />
                ))}
                <div className="absolute top-0 bottom-0 w-0.5 bg-violet-400" style={{ left: `${(currentTime / audioDuration) * 100}%` }} />
              </div>
              <div className="flex justify-between text-[10px] text-zinc-600 mt-1">
                <span>{currentTime.toFixed(1)}s</span>
                <span className="text-sky-500/70">| 节拍</span>
                <span className="text-emerald-400">| 页锚点</span>
                <span>{audioDuration.toFixed(1)}s</span>
              </div>
            </div>
          )}
          <audio
            ref={audioRef}
            src={audioUrl ?? undefined}
            preload="auto"
            className="hidden"
            onTimeUpdate={onAudioTime}
            onPlay={() => setAudioPlaying(true)}
            onPause={() => setAudioPlaying(false)}
            onLoadedMetadata={(e) => setAudioDuration(e.currentTarget.duration)}
            onError={() => setErr("音频解码失败：文件格式不受浏览器解码器支持（M4A 可能缺编解码器，请改用 WAV/MP3/FLAC/OGG）")}
          />
        </Card>

        <div className="grid grid-cols-[1fr_260px] gap-4 items-start">
          <div
            ref={containerRef}
            onScroll={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const pages = e.currentTarget.querySelectorAll<HTMLElement>("[data-page]");
              let cur = currentPage;
              for (const p of pages) {
                const r = p.getBoundingClientRect();
                if (r.top <= box.top + box.height / 2) cur = +p.dataset.page!;
              }
              setCurrentPage(cur);
            }}
            className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-y-auto min-h-[52vh] max-h-[64vh] p-2"
          >
            {!fileName && (
              <div className="h-[58vh] flex items-center justify-center text-zinc-600 text-sm">
                打开一份 PDF 鼓谱开始阅读（连续滚动）
              </div>
            )}
          </div>
          <Card title="最近打开">
            {recents.length === 0 ? (
              <p className="text-sm text-zinc-600">暂无记录</p>
            ) : (
              <ul className="space-y-1.5">
                {recents.map((r) => (
                  <li key={r.path} className="group flex items-center gap-1.5">
                    <button
                      onClick={() => openPath(r.path)}
                      className="flex-1 min-w-0 text-left px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-xs"
                    >
                      <div className="text-zinc-300 truncate">{r.path.replace(/^.*[\\/]/, "")}</div>
                      <div className="text-zinc-600 truncate">{new Date(r.openedAt).toLocaleString()}</div>
                    </button>
                    <button
                      onClick={() => setDelConfirm({ path: r.path, stale: false })}
                      className="text-zinc-600 hover:text-red-400 px-1.5 shrink-0 opacity-0 group-hover:opacity-100"
                      title="删除该记录"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      {delConfirm && (
        <ConfirmDialog
          title="删除最近记录"
          message={
            delConfirm.stale
              ? "该记录对应的文件已不存在，是否删除这条最近记录？"
              : "删除这条最近打开记录？（不会删除文件本体）"
          }
          onConfirm={async () => {
            await recentFileDelete(delConfirm.path).catch(() => {});
            recentList("pdf").then(setRecents).catch(() => {});
          }}
          onClose={() => setDelConfirm(null)}
        />
      )}
    </>
  );
}
