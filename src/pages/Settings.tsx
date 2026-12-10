import { useEffect, useState } from "react";
import { AiEndpoint, audioTrigger, defaultMidiExportDir, defaultSeparationExportDir, getSetting, setSetting } from "../lib/backend";
import { SHOW_ANALYSIS } from "../lib/flags";
import { Card, PageHeader } from "../components/ui";

const DRUM_PADS: { name: string; label: string }[] = [
  { name: "kick", label: "底鼓" },
  { name: "snare", label: "军鼓" },
  { name: "snare_strong", label: "军鼓重击" },
  { name: "snare_ghost", label: "边击" },
  { name: "hat_closed", label: "踩镲" },
  { name: "hat_open", label: "开镲" },
  { name: "hat_pedal", label: "镲踏" },
  { name: "tom_high", label: "高通鼓" },
  { name: "tom_mid", label: "中通鼓" },
  { name: "tom_floor", label: "落地鼓" },
  { name: "crash", label: "Crash" },
  { name: "ride", label: "Ride" },
  { name: "ride_bell", label: "Ride 铃" },
  { name: "splash", label: "Splash" },
  { name: "cowbell", label: "牛铃" },
];

export default function Settings() {
  const [bpm, setBpm] = useState("90");
  const [theme, setTheme] = useState("dark");
  const [midiDir, setMidiDir] = useState("");
  const [defDir, setDefDir] = useState("");
  const [sepDir, setSepDir] = useState("");
  const [sepDefDir, setSepDefDir] = useState("");
  const [dsCmd, setDsCmd] = useState("");
  const [dtCmd, setDtCmd] = useState("");
  const [sepShifts, setSepShifts] = useState("1");
  const [endpoints, setEndpoints] = useState<AiEndpoint[]>([]);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      getSetting("metronome.bpm"),
      getSetting("ui.theme"),
      getSetting("midi.export_dir"),
      getSetting("ai.endpoints"),
      getSetting("ai.base_url"),
      getSetting("ai.api_key"),
      getSetting("ai.model"),
      defaultMidiExportDir().catch(() => ""),
      getSetting("separation.export_dir"),
      defaultSeparationExportDir().catch(() => ""),
      getSetting("drumscript.cmd"),
      getSetting("dettato.cmd"),
      getSetting("separation.shifts"),
    ])
      .then(([b, t, md, eps, ab, ak, am, dd, sd, sdd, dc, dt, sh]) => {
        if (b) setBpm(b);
        if (t) setTheme(t);
        setMidiDir(md || "");
        setDefDir(dd || "");
        setSepDir(sd || "");
        setSepDefDir(sdd || "");
        setDsCmd(dc || "");
        setDtCmd(dt || "");
        if (sh) setSepShifts(sh);
        if (eps) {
          try { setEndpoints(JSON.parse(eps) as AiEndpoint[]); } catch { /* ignore */ }
        } else if (ab || ak || am) {
          // one-time migration from legacy single-endpoint keys
          setEndpoints([{ id: 1, name: "默认", baseUrl: ab || "https://api.openai.com/v1", apiKey: ak || "", model: am || "gpt-4o-mini" }]);
        }
      })
      .catch(() => {});
  }, []);

  async function save() {
    try {
      await setSetting("metronome.bpm", bpm);
      await setSetting("ui.theme", theme);
      document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
      await setSetting("midi.export_dir", midiDir);
      await setSetting("separation.export_dir", sepDir);
      await setSetting("drumscript.cmd", dsCmd);
      await setSetting("dettato.cmd", dtCmd);
      await setSetting("separation.shifts", sepShifts);
      await setSetting("ai.endpoints", JSON.stringify(endpoints));
      setSaved("已保存");
    } catch (e) {
      setSaved("保存失败：" + String((e as { message?: string })?.message ?? e));
    }
    setTimeout(() => setSaved(null), 2500);
  }

  return (
    <>
      <PageHeader title="设置" subtitle="偏好与路径" />
      <div className="p-8 space-y-6 max-w-2xl">
        <Card title="节拍器默认值">
          <label className="block text-sm text-zinc-400 mb-1">默认 BPM（30–300）</label>
          <input
            type="number" min={30} max={300} value={bpm}
            onChange={(e) => setBpm(e.target.value)}
            className="w-32 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:border-violet-500 outline-none"
          />
        </Card>

        <Card title="MIDI 导出">
          <label className="block text-sm text-zinc-400 mb-1">默认导出目录（留空使用默认）</label>
          <div className="flex gap-2">
            <input
              value={midiDir}
              onChange={(e) => setMidiDir(e.target.value)}
              placeholder={defDir}
              className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
            />
            <button onClick={() => setMidiDir(defDir)} className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm shrink-0">
              填入默认
            </button>
          </div>
          <p className="text-xs text-zinc-600 mt-2">默认：{defDir || "…"}（不存在时自动创建）</p>
        </Card>

        {SHOW_ANALYSIS && (
          <Card title="分轨导出">
            <label className="block text-sm text-zinc-400 mb-1">分离鼓轨默认存放目录（留空使用默认）</label>
            <div className="flex gap-2">
              <input
                value={sepDir}
                onChange={(e) => setSepDir(e.target.value)}
                placeholder={sepDefDir}
                className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
              />
              <button onClick={() => setSepDir(sepDefDir)} className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm shrink-0">
                填入默认
              </button>
            </div>
            <p className="text-xs text-zinc-600 mt-2">默认：{sepDefDir || "…"}（不存在时自动创建；分离结果 drums_*.wav 写入此目录）</p>
            <label className="block text-sm text-zinc-400 mb-1 mt-4">精度增强 shifts（0–4，每 +1 多一遍偏移推理，越准越慢）</label>
            <input
              type="number"
              min={0}
              max={4}
              value={sepShifts}
              onChange={(e) => setSepShifts(e.target.value)}
              className="w-24 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
            />
          </Card>
        )}

        {SHOW_ANALYSIS && (
          <Card title="DrumScript 集成">
            <label className="block text-sm text-zinc-400 mb-1">DrumScript 命令（留空使用 drumscript）</label>
            <input
              value={dsCmd}
              onChange={(e) => setDsCmd(e.target.value)}
              placeholder="drumscript"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
            />
            <p className="text-xs text-zinc-600 mt-2">需本机 pip install drumscript（Python 3.9–3.13）；不在 PATH 时填可执行文件全路径。</p>
          </Card>
        )}

        {SHOW_ANALYSIS && (
          <Card title="Detatto 集成">
            <label className="block text-sm text-zinc-400 mb-1">Detatto 命令（留空使用 dettato）</label>
            <input
              value={dtCmd}
              onChange={(e) => setDtCmd(e.target.value)}
              placeholder="dettato"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
            />
            <p className="text-xs text-zinc-600 mt-2">需本机 venv 安装 Detatto（Apache-2.0 音频转 MIDI）；建议填 dettato.exe 的绝对路径（如 E:\venvs\dettato\Scripts\dettato.exe）。转录优先 CUDA，失败自动回退 CPU。</p>
          </Card>
        )}

        <Card
          title={
            <span className="flex items-center gap-3">
              AI 教练 API 端点（OpenAI 兼容，可多个）
              <button
                onClick={() => setEndpoints([...endpoints, { id: Date.now(), name: `端点 ${endpoints.length + 1}`, baseUrl: "https://api.openai.com/v1", apiKey: "", model: "gpt-4o-mini" }])}
                className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 font-normal"
              >
                ＋ 添加端点
              </button>
            </span>
          }
        >
          {endpoints.length === 0 ? (
            <p className="text-xs text-zinc-600">尚无端点。添加后在 AI 教练页顶部选择使用哪个。</p>
          ) : (
            <ul className="space-y-3">
              {endpoints.map((ep, idx) => (
                <li key={ep.id} className="border border-zinc-800 rounded-lg p-3 space-y-2">
                  <div className="flex gap-2">
                    <input
                      value={ep.name}
                      onChange={(e) => setEndpoints(endpoints.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                      className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs"
                      placeholder="端点名称"
                    />
                    <input
                      value={ep.model}
                      onChange={(e) => setEndpoints(endpoints.map((x, i) => (i === idx ? { ...x, model: e.target.value } : x)))}
                      className="w-44 shrink-0 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs"
                      placeholder="模型"
                    />
                    <button
                      onClick={() => setEndpoints(endpoints.filter((_, i) => i !== idx))}
                      className="shrink-0 w-8 rounded-lg bg-zinc-800 hover:bg-red-900/50 text-zinc-500 hover:text-red-300"
                      title="删除端点"
                    >
                      ✕
                    </button>
                  </div>
                  <input
                    value={ep.baseUrl}
                    onChange={(e) => setEndpoints(endpoints.map((x, i) => (i === idx ? { ...x, baseUrl: e.target.value } : x)))}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs font-mono"
                    placeholder="Base URL，如 https://api.deepseek.com/v1"
                  />
                  <input
                    type="password"
                    value={ep.apiKey}
                    onChange={(e) => setEndpoints(endpoints.map((x, i) => (i === idx ? { ...x, apiKey: e.target.value } : x)))}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs"
                    placeholder="API Key"
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-zinc-600 mt-2">列：名称 / Base URL / API Key / 模型。Key 仅存本地 SQLite。</p>
        </Card>

        <Card title="外观">
          <label className="block text-sm text-zinc-400 mb-1">主题</label>
          <select value={theme} onChange={(e) => setTheme(e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:border-violet-500 outline-none">
            <option value="dark">深色（默认）</option>
            <option value="light">浅色</option>
          </select>
        </Card>

        <Card title="鼓件试听（鼓组采样）">
          <div className="grid grid-cols-5 gap-2">
            {DRUM_PADS.map((d) => (
              <button
                key={d.name}
                onMouseDown={() => audioTrigger(d.name).catch(() => {})}
                className="py-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500 hover:bg-violet-500/10 text-xs text-zinc-300 transition-colors"
              >
                {d.label}
              </button>
            ))}
          </div>
        </Card>

        <div className="flex items-center gap-3">
          <button onClick={save} className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-sm font-medium">保存设置</button>
          {saved && <span className="text-xs text-emerald-400">{saved}</span>}
        </div>
      </div>
    </>
  );
}
