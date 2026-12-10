import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { AnalysisRecord, BeatAnalysis, ModelStatus, SeparationResult, TranscribeResult, analysisList, analysisRun, dettatoStatus, dettatoTranscribe, drumscriptSeparate, drumscriptStatus, drumscriptTranscribe, fsCopyFile, fsDeletePath, fsReadFile, getSetting, scoreImportMidi, separationModelImport, separationModelStatus, separationRun, setSetting, transcribeRun } from "../lib/backend";
import { useNavigate } from "react-router-dom";
import { DrumScore } from "../lib/types";
import { Card, PageHeader } from "../components/ui";

interface SepSnapshot {
  busy: boolean;
  prog: { done: number; total: number } | null;
  result: SeparationResult | null;
  drumsUrl: string | null;
  err: string | null;
}

// module-level store: separation survives page switches (component unmount keeps task + state)
const sepStore: SepSnapshot = { busy: false, prog: null, result: null, drumsUrl: null, err: null };
const sepSubs = new Set<(s: SepSnapshot) => void>();
function sepUpdate(patch: Partial<SepSnapshot>) {
  const next = { ...sepStore, ...patch };
  Object.assign(sepStore, next);
  sepSubs.forEach((f) => f(next));
}
listen<{ done: number; total: number }>("separation://progress", (e) => sepUpdate({ prog: e.payload }));

let sepRunning = false;
async function startSeparation(path: string, shifts: number, overlap: number) {
  if (sepRunning) return;
  sepRunning = true;
  sepUpdate({ busy: true, prog: null, err: null });
  setSetting("separation.shifts", String(shifts)).catch(() => {});
  try {
    const r = await separationRun(path, shifts, overlap);
    const raw = await fsReadFile(r.drumsPath);
    const u8 = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw as number[]);
    if (sepStore.drumsUrl) URL.revokeObjectURL(sepStore.drumsUrl);
    sepUpdate({ result: r, drumsUrl: URL.createObjectURL(new Blob([u8], { type: "audio/wav" })), busy: false });
  } catch (e) {
    sepUpdate({ busy: false, err: String((e as { message?: string })?.message ?? e) });
  } finally {
    sepRunning = false;
  }
}

export default function Analysis() {
  const navigate = useNavigate();
  const [model, setModel] = useState<ModelStatus | null>(null);
  const [sepPath, setSepPath] = useState<string | null>(null);
  const [sepState, setSepState] = useState<SepSnapshot>(sepStore);
  const [savedDrum, setSavedDrum] = useState(false);
  const [dsStatus, setDsStatus] = useState<import("../lib/backend").DrumscriptStatus | null>(null);
  const [dsSepSource, setDsSepSource] = useState<"onnx" | "ds" | "file">("onnx");
  const [dsSong, setDsSong] = useState<string | null>(null);
  const [dsSepBusy, setDsSepBusy] = useState(false);
  const [dsSepResult, setDsSepResult] = useState<import("../lib/backend").DrumscriptSeparateResult | null>(null);
  const [dsFileStem, setDsFileStem] = useState<string | null>(null);
  const [dsTempoMode, setDsTempoMode] = useState<"auto" | "manual" | "ds">("auto");
  const [dsBpmManual, setDsBpmManual] = useState(120);
  const [dsTrBusy, setDsTrBusy] = useState(false);
  const [dsTrResult, setDsTrResult] = useState<import("../lib/backend").DrumscriptTranscribeResult | null>(null);
  const dsDrums = dsSepSource === "onnx" ? sepState.result?.drumsPath ?? null : dsSepSource === "file" ? dsFileStem : dsSepResult?.drumsPath ?? null;
  const dsMix = dsSepSource === "onnx" ? sepState.result?.mixPath ?? null : dsSepSource === "ds" ? dsSong : null;
  const [dtStatus, setDtStatus] = useState<import("../lib/backend").DetattoStatus | null>(null);
  const [dtFile, setDtFile] = useState<string | null>(null);
  const [dtBusy, setDtBusy] = useState(false);
  const [dtResult, setDtResult] = useState<import("../lib/backend").DetattoTranscribeResult | null>(null);
  const [normMode, setNormMode] = useState("external");
  const dtDrums = dtFile ?? sepState.result?.drumsPath ?? null;
  const [sepShifts, setSepShifts] = useState(1);
  const [sepOverlap, setSepOverlap] = useState(0.75);
  const [trSource, setTrSource] = useState<"sep" | "file" | "ds">("sep");
  const [trPath, setTrPath] = useState<string | null>(null);
  const [trBusy, setTrBusy] = useState(false);
  const [trResult, setTrResult] = useState<TranscribeResult | null>(null);
  const [trSigma, setTrSigma] = useState(1.6);
  const [trShare, setTrShare] = useState(0.4);
  const [trGap, setTrGap] = useState(70);
  const [trGrid, setTrGrid] = useState(16);
  const drumsAudio = useRef<HTMLAudioElement | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [result, setResult] = useState<BeatAnalysis | null>(null);
  const [history, setHistory] = useState<AnalysisRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    analysisList().then(setHistory).catch(() => {});
    separationModelStatus().then(setModel).catch(() => {});
    drumscriptStatus().then(setDsStatus).catch(() => {});
    dettatoStatus().then(setDtStatus).catch(() => {});
    getSetting("separation.model_norm").then((v) => v && setNormMode(v)).catch(() => {});
    getSetting("separation.shifts").then((v) => v && setSepShifts(Math.max(0, Math.min(4, +v || 0)))).catch(() => {});
    sepSubs.add(setSepState);
    return () => {
      sepSubs.delete(setSepState);
    };
  }, []);

  async function pickFile() {
    setErr(null);
    const picked = await open({
      multiple: false,
      filters: [{ name: "音频文件", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }],
    });
    if (typeof picked === "string") setFilePath(picked);
  }

  async function run() {
    if (!filePath) return;
    setBusy(true);
    setErr(null);
    setResult(null);
    const t0 = performance.now();
    try {
      const r = await analysisRun(filePath);
      setResult(r);
      setElapsed((performance.now() - t0) / 1000);
      analysisList().then(setHistory).catch(() => {});
    } catch (e) {
      setErr(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  function exportResult() {
    if (!result || !filePath) return;
    const payload = {
      file: filePath,
      model: "beat_this/small0.onnx",
      exportedAt: new Date().toISOString(),
      bpm: result.bpm,
      duration: result.duration,
      beats: result.beats,
      downbeats: result.downbeats,
      note: "beat/downbeat 时间戳（秒），非鼓件音符",
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${filePath.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "")}-beats.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const fileName = filePath?.replace(/^.*[\\/]/, "");

  return (
    <>
      <PageHeader
        title="音频分析"
        subtitle="Beat This 模型 · 本机 ONNX 推理 · 输出节拍/强拍时间轴（非鼓件音符）"
      />
      <div className="p-8 space-y-6 max-w-5xl">
        {(err || sepState.err) && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err || sepState.err}
          </div>
        )}

        <Card title="1 · 选择本地音频">
          <div className="flex items-center gap-3">
            <button onClick={pickFile} className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">
              浏览…
            </button>
            <span className="text-sm text-zinc-400 truncate">{fileName ?? "未选择文件（WAV / MP3 / FLAC / OGG / M4A）"}</span>
            <div className="flex-1" />
            <button
              onClick={run}
              disabled={!filePath || busy}
              className="px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm font-semibold text-white"
            >
              {busy ? "分析中…（10 秒音频约 3 秒）" : "▶ 开始分析"}
            </button>
          </div>
          
        </Card>

        {result && (
          <Card title="2 · 分析结果">
            <div className="grid grid-cols-4 gap-4 mb-4">
              <div>
                <div className="text-2xl font-bold text-violet-300">{result.bpm ? result.bpm.toFixed(1) : "—"}</div>
                <div className="text-xs text-zinc-500">估计 BPM（中位 IBI）</div>
              </div>
              <div>
                <div className="text-2xl font-bold">{result.beats.length}</div>
                <div className="text-xs text-zinc-500">节拍数</div>
              </div>
              <div>
                <div className="text-2xl font-bold">{result.downbeats.length}</div>
                <div className="text-xs text-zinc-500">强拍数</div>
              </div>
              <div>
                <div className="text-2xl font-bold">{result.duration.toFixed(1)}s</div>
                <div className="text-xs text-zinc-500">时长{elapsed ? ` · 分析耗时 ${elapsed.toFixed(1)}s` : ""}</div>
              </div>
            </div>

            {/* timeline */}
            <div className="relative h-16 bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden">
              {result.beats.map((b, i) => (
                <div
                  key={i}
                  className="absolute top-3 bottom-3 w-px bg-sky-400/70"
                  style={{ left: `${(b / result.duration) * 100}%` }}
                  title={`beat ${b.toFixed(3)}s`}
                />
              ))}
              {result.downbeats.map((d, i) => (
                <div
                  key={i}
                  className="absolute top-1 bottom-1 w-0.5 bg-amber-400"
                  style={{ left: `${(d / result.duration) * 100}%` }}
                  title={`downbeat ${d.toFixed(3)}s`}
                />
              ))}
              <div className="absolute bottom-0 left-1 text-[9px] text-zinc-600">0s</div>
              <div className="absolute bottom-0 right-1 text-[9px] text-zinc-600">{result.duration.toFixed(1)}s</div>
            </div>
            <p className="text-[11px] text-zinc-600 mt-1.5">
              <span className="text-amber-400">▎</span> 强拍（downbeat） · <span className="text-sky-400">▏</span> 节拍（beat）
            </p>

            <div className="flex gap-3 mt-4">
              <button onClick={exportResult} className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">
                导出 JSON（beats/downbeats/bpm）
              </button>
            </div>
          </Card>
        )}

        <Card title="分轨（Demucs ONNX · 实验功能）">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              shifts
              <select value={sepShifts} onChange={(e) => setSepShifts(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs">
                {[0, 1, 2, 3, 4].map((v) => (
                  <option key={v} value={v}>{v}（{v + 1} 遍）</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              重叠
              <select value={sepOverlap} onChange={(e) => setSepOverlap(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs">
                <option value={0.5}>50%</option>
                <option value={0.75}>75%</option>
                <option value={0.875}>87.5%</option>
              </select>
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              归一化
              <select
                value={normMode}
                onChange={(e) => { setNormMode(e.target.value); setSetting("separation.model_norm", e.target.value).catch(() => {}); }}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs"
                title="MrCitron 导出需在模型外做 mean/std 归一化；StemSplitio htdemucs_ft 导出已内置，须选「模型内置」避免双重归一化"
              >
                <option value="external">外部（MrCitron htdemucs）</option>
                <option value="builtin">模型内置（StemSplitio ft）</option>
              </select>
            </label>
            <span className="text-[10px] text-zinc-600">越高越准、越慢</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-zinc-500">
              分离模型：{model?.present ? `已导入（输入 ${model.inputShape?.join("×") ?? "?"}）` : "未导入"}
            </span>
            <button
              onClick={async () => {
                const picked = await open({ multiple: false, filters: [{ name: "ONNX 模型", extensions: ["onnx"] }] });
                if (typeof picked === "string") {
                  separationModelImport(picked).then(setModel).catch((e) => setErr(String(e?.message ?? e)));
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
            >
              导入 Demucs ONNX…
            </button>
            <button
              onClick={async () => {
                const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }] });
                if (typeof picked === "string") setSepPath(picked);
              }}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
            >
              选择歌曲…
            </button>
            <span className="text-xs text-zinc-400 truncate max-w-56">{sepPath?.replace(/^.*[\/]/, "") ?? "未选择"}</span>
            <button
              onClick={() => {
                if (sepPath) startSeparation(sepPath, sepShifts, sepOverlap);
              }}
              disabled={!sepPath || sepState.busy || !model?.present}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
            >
              {sepState.busy ? (sepState.prog && sepState.prog.total > 0 ? `分离中… ${Math.min(99, Math.round((sepState.prog.done / sepState.prog.total) * 100))}%` : "分离中…（可能数分钟）") : "▶ 分离鼓轨"}
            </button>
          </div>
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => setSepPath(null)}
              disabled={!sepPath}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs"
              title="清除导入的歌曲选择（不删除文件）"
            >
              清除导入
            </button>
            <button
              onClick={async () => {
                const r = sepState.result;
                if (!r) return;
                await fsDeletePath(r.drumsPath).catch(() => {});
                await fsDeletePath(r.mixPath).catch(() => {});
                if (sepState.drumsUrl) URL.revokeObjectURL(sepState.drumsUrl);
                sepUpdate({ result: null, drumsUrl: null });
              }}
              disabled={!sepState.result}
              className="px-3 py-1.5 rounded-lg bg-red-900/40 hover:bg-red-800/60 text-red-300 disabled:opacity-40 text-xs"
              title="删除生成的 drums/mix wav"
            >
              清除生成
            </button>
          </div>
          {sepState.result && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-zinc-400">
                鼓轨：{sepState.result.drumsPath.replace(/^.*[\/]/, "")} · {sepState.result.duration.toFixed(1)}s
              </p>
              {sepState.drumsUrl && (
                <audio ref={drumsAudio} src={sepState.drumsUrl} controls className="w-full h-9" />
              )}
              <div className="flex gap-2 flex-wrap">
                <button
                  onClick={async () => {
                    const r = sepState.result;
                    if (!r) return;
                    const dest = await save({
                      defaultPath: r.drumsPath.replace(/^.*[\\/]/, ""),
                      filters: [{ name: "WAV 音频", extensions: ["wav"] }],
                    });
                    if (typeof dest === "string") {
                      try {
                        await fsCopyFile(r.drumsPath, dest);
                        setSavedDrum(true);
                        setTimeout(() => setSavedDrum(false), 2000);
                      } catch (e) {
                        sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                      }
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
                >
                  {savedDrum ? "已保存 ✓" : "鼓轨另存为…"}
                </button>
              </div>
            </div>
          )}
          <p className="text-[11px] text-zinc-600 mt-2">
            实验功能：需自行导入 Demucs 系 ONNX 权重（如 hf-mirror.com 的 MrCitron/demucs-v4-onnx）；分离=归一化 + 分段重叠相加 + shifts 多遍平均；全程本机运行。分离完成后到下方「转录」生成草稿鼓谱。
          </p>
        </Card>

        <Card title="转录（草稿鼓谱 · 实验功能）">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-xs text-zinc-500">茎来源</span>
            <button
              onClick={() => setTrSource("sep")}
              disabled={!sepState.result}
              className={`px-3 py-1 rounded-lg text-xs border ${trSource === "sep" ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"} disabled:opacity-40`}
            >
              上次分离结果
            </button>
            <button
              onClick={() => setTrSource("file")}
              className={`px-3 py-1 rounded-lg text-xs border ${trSource === "file" ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"}`}
            >
              上传茎文件
            </button>
            <button
              onClick={() => setTrSource("ds")}
              disabled={!dsSepResult?.drumsPath}
              className={`px-3 py-1 rounded-lg text-xs border ${trSource === "ds" ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"} disabled:opacity-40`}
            >
              DrumScript 分离
            </button>
            {trSource === "file" && (
              <>
                <button
                  onClick={async () => {
                    const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: ["wav", "mp3", "flac", "ogg"] }] });
                    if (typeof picked === "string") setTrPath(picked);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
                >
                  选择鼓轨/茎文件…
                </button>
                <span className="text-xs text-zinc-400 truncate max-w-56">{trPath?.replace(/^.*[\/]/, "") ?? "未选择"}</span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              阈值 σ
              <input type="number" min={0.8} max={4} step={0.1} value={trSigma} onChange={(e) => setTrSigma(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs w-16" />
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              主导占比
              <input type="number" min={0.2} max={0.7} step={0.05} value={trShare} onChange={(e) => setTrShare(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs w-16" />
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              最小间隔 ms
              <input type="number" min={20} max={200} step={10} value={trGap} onChange={(e) => setTrGap(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs w-16" />
            </label>
            <label className="text-xs text-zinc-500 flex items-center gap-1.5">
              吸附网格
              <select value={trGrid} onChange={(e) => setTrGrid(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs">
                <option value={8}>八分</option>
                <option value={16}>十六分</option>
                <option value={32}>三十二分</option>
              </select>
            </label>
            <span className="text-[10px] text-zinc-600">σ/占比/间隔越大音符越少</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={async () => {
                const drumsSrc = trSource === "sep" ? sepState.result?.drumsPath ?? null : trSource === "ds" ? dsSepResult?.drumsPath ?? null : trPath;
                const mixSrc = trSource === "sep" ? sepState.result?.mixPath ?? null : trSource === "ds" ? dsSong : null;
                if (!drumsSrc || trBusy) return;
                setTrBusy(true);
                setTrResult(null);
                setErr(null);
                try {
                  setTrResult(await transcribeRun(drumsSrc, mixSrc, trSigma, trShare, trGap, trGrid));
                } catch (e) {
                  setErr(String((e as { message?: string })?.message ?? e));
                } finally {
                  setTrBusy(false);
                }
              }}
              disabled={trBusy || (trSource === "sep" ? !sepState.result : trSource === "ds" ? !dsSepResult?.drumsPath : !trPath)}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
            >
              {trBusy ? "转录中…" : "▶ 转录草稿鼓谱"}
            </button>
            {trResult && (
              <span className="text-xs text-zinc-400">
                检出 {trResult.beats} 拍 · BPM≈{trResult.bpm?.toFixed(1) ?? "—"} · 草稿音符 {trResult.onsets} 个
              </span>
            )}
          </div>
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => setTrPath(null)}
              disabled={!trPath}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs"
              title="清除上传的茎选择（不删除文件）"
            >
              清除导入
            </button>
            <button
              onClick={() => setTrResult(null)}
              disabled={!trResult}
              className="px-3 py-1.5 rounded-lg bg-red-900/40 hover:bg-red-800/60 text-red-300 disabled:opacity-40 text-xs"
              title="清除生成的草稿结果"
            >
              清除生成
            </button>
          </div>
          {trResult && (
            <div className="mt-3">
              <button
                onClick={() => navigate("/scores", { state: { score: trResult.draft as DrumScore } })}
                className="px-4 py-1.5 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 text-xs text-white"
              >
                在工作台打开草稿鼓谱（人工校正）
              </button>
            </div>
          )}
          <p className="text-[11px] text-zinc-600 mt-2">
            节拍网格优先取上次分离保留的原曲混合（mix_*.wav）；上传茎文件时无混合则用茎自身估计。草稿=三频段 onset 分类吸附网格，**精度有限，必须人工校正**。
          </p>
        </Card>

        <Card title="DrumScript 精确引擎（外部 Python · 两段式）">
          <div className="text-xs text-zinc-500 mb-2">
            {dsStatus ? (dsStatus.available ? `已检测到：${dsStatus.cmd}` : `未检测到：${dsStatus.cmd}（${dsStatus.detail.slice(0, 60)}）`) : "检测中…"}
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-xs text-zinc-500">段1 茎来源</span>
            {([
              ["onnx", "复用 ONNX 分离"],
              ["ds", "DrumScript 分离原曲"],
              ["file", "上传茎文件"],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setDsSepSource(k)}
                className={`px-3 py-1 rounded-lg text-xs border ${dsSepSource === k ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {dsSepSource === "ds" && (
            <div className="flex flex-wrap items-center gap-3 mb-2">
              <button
                onClick={async () => {
                  const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }] });
                  if (typeof picked === "string") setDsSong(picked);
                }}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
              >
                选择歌曲…
              </button>
              <span className="text-xs text-zinc-400 truncate max-w-56">{dsSong?.replace(/^.*[\\/]/, "") ?? "未选择"}</span>
              <button
                onClick={async () => {
                  if (!dsSong || dsSepBusy) return;
                  setDsSepBusy(true);
                  setDsSepResult(null);
                  setDsTrResult(null);
                  sepUpdate({ err: null });
                  try {
                    setDsSepResult(await drumscriptSeparate(dsSong));
                  } catch (e) {
                    sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                  } finally {
                    setDsSepBusy(false);
                  }
                }}
                disabled={!dsSong || dsSepBusy || !dsStatus?.available}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
              >
                {dsSepBusy ? "DrumScript 分离中…（可能数分钟）" : "▶ DrumScript 分离"}
              </button>
              {dsSepResult && (
                <span className="text-xs text-zinc-400">茎 {dsSepResult.stems.length} 个 · 鼓轨 {dsSepResult.drumsPath?.replace(/^.*[\\/]/, "") ?? "无"}</span>
              )}
            </div>
          )}
          {dsSepSource === "onnx" && (
            <p className="text-xs text-zinc-400 mb-2">
              {sepState.result ? `当前 ONNX 鼓轨：${sepState.result.drumsPath.replace(/^.*[\\/]/, "")}` : "尚无上轮 ONNX 分离结果——先在上「分轨」卡分离，或切换茎来源。"}
            </p>
          )}
          {dsSepSource === "file" && (
            <div className="flex flex-wrap items-center gap-3 mb-2">
              <button
                onClick={async () => {
                  const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: ["wav", "mp3", "flac", "ogg"] }] });
                  if (typeof picked === "string") setDsFileStem(picked);
                }}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
              >
                选择茎文件…
              </button>
              <span className="text-xs text-zinc-400 truncate max-w-56">{dsFileStem?.replace(/^.*[\\/]/, "") ?? "未选择"}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 mb-2">
            <span className="text-xs text-zinc-500">段2 tempo 源</span>
            {([
              ["auto", "Beat This 仲裁"],
              ["manual", "手动 BPM"],
              ["ds", "DrumScript 原值"],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setDsTempoMode(k)}
                className={`px-3 py-1 rounded-lg text-xs border ${dsTempoMode === k ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"}`}
              >
                {label}
              </button>
            ))}
            {dsTempoMode === "manual" && (
              <input
                type="number" min={40} max={240} value={dsBpmManual}
                onChange={(e) => setDsBpmManual(+e.target.value)}
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-xs w-20"
              />
            )}
            <button
              onClick={async () => {
                const drums = dsDrums;
                if (!drums || dsTrBusy) return;
                setDsTrBusy(true);
                setDsTrResult(null);
                sepUpdate({ err: null });
                try {
                  setDsTrResult(await drumscriptTranscribe(
                    drums,
                    dsMix,
                    dsTempoMode,
                    dsTempoMode === "manual" ? dsBpmManual : undefined,
                    result && [sepPath, dsSong, dsFileStem].includes(filePath) ? result.bpm ?? undefined : undefined,
                  ));
                } catch (e) {
                  sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                } finally {
                  setDsTrBusy(false);
                }
              }}
              disabled={!dsDrums || dsTrBusy || !dsStatus?.available}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
            >
              {dsTrBusy ? "DrumScript 转录中…" : "▶ DrumScript 转录"}
            </button>
          </div>
          {dsTrResult && (
            <div className="mt-2 space-y-2 text-xs text-zinc-400">
              <p>
                最终 BPM {dsTrResult.bpmFinal.toFixed(1)}（DS 原值 {dsTrResult.bpmDs.toFixed(1)} · 参考 {dsTrResult.refBpm?.toFixed(1) ?? "无"}）· onset {dsTrResult.onsets} 个
              </p>
              <button
                onClick={async () => {
                  try {
                    const s = (await scoreImportMidi(dsTrResult.midiPath, 4)) as DrumScore;
                    navigate("/scores", { state: { score: s } });
                  } catch (e) {
                    sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 text-xs text-white"
              >
                导入 MIDI 并在工作台打开
              </button>
            </div>
          )}
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => {
                setDsSong(null);
                setDsFileStem(null);
              }}
              disabled={!dsSong && !dsFileStem}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs"
              title="清除导入的歌曲/茎选择（不删除文件）"
            >
              清除导入
            </button>
            <button
              onClick={async () => {
                if (dsSepResult) await fsDeletePath(dsSepResult.workDir).catch(() => {});
                if (dsTrResult) await fsDeletePath(dsTrResult.midiPath.replace(/[\\/][^\\/]*$/, "")).catch(() => {});
                setDsSepResult(null);
                setDsTrResult(null);
              }}
              disabled={!dsSepResult && !dsTrResult}
              className="px-3 py-1.5 rounded-lg bg-red-900/40 hover:bg-red-800/60 text-red-300 disabled:opacity-40 text-xs"
              title="删除生成的茎/转录工作目录"
            >
              清除生成
            </button>
          </div>
          <p className="text-[11px] text-zinc-600 mt-2">
            两段式：段1 茎来源三选（DrumScript 分离 / 复用 ONNX 分离 / 上传茎），段2 转录 tempo 三源（Beat This 倍频仲裁 / 手动 / DS 原值）。driver 随应用内置（tools/ds_driver.py），drumscript 重装不丢；需本机 venv 安装 DrumScript（命令可在设置配置）。
          </p>
        </Card>

        <Card title="Detatto 转录引擎（外部 CLI · 纯鼓轨 → MIDI）">
          <div className="text-xs text-zinc-500 mb-2">
            {dtStatus ? (dtStatus.available ? `已检测到：${dtStatus.cmd}` : `未检测到：${dtStatus.cmd}（${dtStatus.detail.slice(0, 60)}）`) : "检测中…"}
          </div>
          <div className="flex flex-wrap items-center gap-3 mb-2">
            <span className="text-xs text-zinc-500">鼓轨来源</span>
            <span className="text-xs text-zinc-400 truncate max-w-72">
              {dtFile ? `上传：${dtFile.replace(/^.*[\\/]/, "")}` : sepState.result ? `复用 ONNX 分离：${sepState.result.drumsPath.replace(/^.*[\\/]/, "")}` : "未选择（先分离或上传鼓轨）"}
            </span>
            <button
              onClick={async () => {
                const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: ["wav", "mp3", "flac", "ogg"] }] });
                if (typeof picked === "string") setDtFile(picked);
              }}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs"
            >
              上传鼓轨…
            </button>
            {dtFile && (
              <button onClick={() => setDtFile(null)} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">
                清除上传
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={async () => {
                const drums = dtDrums;
                if (!drums || dtBusy) return;
                setDtBusy(true);
                setDtResult(null);
                sepUpdate({ err: null });
                try {
                  setDtResult(await dettatoTranscribe(drums));
                } catch (e) {
                  sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                } finally {
                  setDtBusy(false);
                }
              }}
              disabled={!dtDrums || dtBusy || !dtStatus?.available}
              className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
            >
              {dtBusy ? "Detatto 转录中…（可能数分钟）" : "▶ Detatto 转录"}
            </button>
            {dtResult && (
              <span className="text-xs text-zinc-400">
                设备 {dtResult.device.toUpperCase()} · 输出 {dtResult.midiPath.replace(/^.*[\\/]/, "")}
              </span>
            )}
          </div>
          {dtResult && (
            <div className="flex gap-2 mt-2">
              <button
                onClick={async () => {
                  try {
                    const s = (await scoreImportMidi(dtResult.midiPath, 32)) as DrumScore;
                    navigate("/scores", { state: { score: s } });
                  } catch (e) {
                    sepUpdate({ err: String((e as { message?: string })?.message ?? e) });
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 text-xs text-white"
              >
                导入 MIDI 并在工作台打开
              </button>
              <button
                onClick={async () => {
                  await fsDeletePath(dtResult.workDir).catch(() => {});
                  setDtResult(null);
                }}
                className="px-3 py-1.5 rounded-lg bg-red-900/40 hover:bg-red-800/60 text-red-300 text-xs"
                title="删除本次 Detatto 工作目录"
              >
                清除生成
              </button>
            </div>
          )}
          <p className="text-[11px] text-zinc-600 mt-2">
            推荐链路：上「分轨」卡用 htdemucs_ft drums 专家模型（归一化选「模型内置」）分离出纯鼓轨，再喂给 Detatto。CUDA 优先、失败自动回退 CPU；输出 MIDI 的 tempo 由导入端按 onset 网格推断。命令路径可在设置配置。
          </p>
        </Card>

        <Card title="分析历史（本机 SQLite）">
          {history.length === 0 ? (
            <p className="text-sm text-zinc-600">暂无记录</p>
          ) : (
            <ul className="space-y-1">
              {history.map((h) => (
                <li key={h.id} className="flex justify-between text-sm border-b border-zinc-800/60 py-1.5">
                  <span className="truncate text-zinc-300">{h.filePath}</span>
                  <span className="text-zinc-600 text-xs shrink-0 ml-3">{new Date(h.createdAt).toLocaleString()}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
