import { useEffect, useRef, useState } from "react";
import {
  CaptureStatus,
  MidiPortInfo,
  midiCaptureStart,
  midiCaptureStatus,
  midiCaptureStop,
  midiClose,
  midiListInputs,
  midiOpen,
  practiceLog,
} from "../lib/backend";
import Switch from "../components/Switch";
import { Card, PageHeader } from "../components/ui";

const GM_TABLE: [string, string][] = [
  ["35/36", "底鼓"], ["37", "边击"], ["38/40", "军鼓"],
  ["42", "踩镲"], ["44", "镲踏"], ["46", "开镲"],
  ["41/43/45", "落地鼓"], ["47/48", "中通鼓"], ["50", "高通鼓"],
  ["49/52/57", "Crash"], ["51/59", "Ride"], ["53", "Ride 铃"],
  ["55", "Splash"], ["56", "牛铃"],
];

export default function Midi() {
  const [ports, setPorts] = useState<MidiPortInfo[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [thru, setThru] = useState(true);
  const [openPort, setOpenPort] = useState<string | null>(null);
  const [status, setStatus] = useState<CaptureStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));
  const show = (m: string) => { setToast(m); setTimeout(() => setToast(null), 2200); };

  function refreshPorts() {
    midiListInputs().then((p) => { setPorts(p); setErr(null); }).catch(fail);
  }

  useEffect(() => {
    refreshPorts();
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
      midiClose().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (openPort) {
      pollRef.current = window.setInterval(() => {
        midiCaptureStatus().then(setStatus).catch(() => {});
      }, 250);
    }
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, [openPort]);

  async function connect() {
    if (selected === null) return;
    setErr(null);
    try {
      await midiOpen(selected, thru);
      setOpenPort(ports.find((p) => p.port === selected)?.name ?? `port ${selected}`);
      show("已连接");
    } catch (e) { fail(e); }
  }

  async function disconnect() {
    await midiClose().catch(() => {});
    setOpenPort(null);
    setStatus(null);
  }

  async function toggleCapture() {
    setErr(null);
    if (status?.capturing) {
      try {
        const r = await midiCaptureStop();
        const minutes = r.duration / 60;
        if (minutes >= 0.05) {
          await practiceLog("midi", `${r.hits.length} 次击打`, null, Math.round(minutes * 10) / 10);
        }
        show(`已记录：${r.hits.length} 次击打 / ${r.duration.toFixed(1)} 秒（已写入练习记录）`);
      } catch (e) { fail(e); }
    } else {
      try {
        await midiCaptureStart();
      } catch (e) { fail(e); }
    }
  }

  return (
    <>
      <PageHeader title="MIDI 电子鼓" subtitle="Windows MIDI 输入 · GM 鼓映射 · 击打实时触发音源与记录" />
      <div className="p-8 space-y-6 max-w-5xl">
        {err && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
          </div>
        )}

        <Card title="1 · 设备连接">
          <div className="flex items-center gap-3 flex-wrap">
            <select
              value={selected ?? ""}
              onChange={(e) => setSelected(e.target.value === "" ? null : +e.target.value)}
              disabled={!!openPort}
              className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm min-w-64"
            >
              <option value="" disabled>选择 MIDI 输入设备…</option>
              {ports.map((p) => (
                <option key={p.port} value={p.port}>{p.name}</option>
              ))}
            </select>
            <button onClick={refreshPorts} disabled={!!openPort} className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-sm">刷新</button>
            <Switch checked={thru} onChange={setThru} disabled={!!openPort} label="击打触发音源（thru）" />
            <div className="flex-1" />
            {openPort ? (
              <button onClick={disconnect} className="px-4 py-2 rounded-lg bg-red-600/80 hover:bg-red-500 text-sm text-white">断开（{openPort}）</button>
            ) : (
              <button onClick={connect} disabled={selected === null} className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-sm text-white">连接</button>
            )}
          </div>
          {ports.length === 0 && (
            <p className="text-xs text-zinc-600 mt-2">未检测到 MIDI 输入设备。连接电子鼓（USB MIDI）后点「刷新」。</p>
          )}
        </Card>

        {openPort && (
          <Card title="2 · 击打捕捉">
            <div className="flex items-center gap-4">
              <button
                onClick={toggleCapture}
                className={`px-5 py-2.5 rounded-lg text-sm font-semibold ${status?.capturing ? "bg-red-600 hover:bg-red-500" : "bg-violet-600 hover:bg-violet-500"} text-white`}
              >
                {status?.capturing ? "■ 停止并记录" : "● 开始捕捉"}
              </button>
              <div className="text-sm text-zinc-400">
                击打 <span className="text-violet-300 font-bold text-lg tabular-nums">{status?.hitCount ?? 0}</span>
                <span className="mx-2 text-zinc-700">|</span>
                时长 <span className="tabular-nums">{(status?.elapsed ?? 0).toFixed(1)}s</span>
              </div>
            </div>

            <div className="mt-4">
              <div className="text-xs text-zinc-500 mb-2">最近击打</div>
              <div className="flex flex-wrap gap-2 min-h-10">
                {(status?.recent ?? []).map((h, i) => (
                  <span
                    key={`${h.time}-${i}`}
                    className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-xs"
                    style={{ opacity: Math.max(0.35, 1 - i * 0.06) }}
                  >
                    <span className="text-sky-300">{h.label}</span>
                    <span className="text-zinc-600 ml-1.5">v{h.velocity} · {h.time.toFixed(2)}s</span>
                  </span>
                ))}
                {!status?.recent.length && <span className="text-xs text-zinc-600">开始捕捉后敲击鼓面即可看到事件</span>}
              </div>
            </div>
            <p className="text-xs text-zinc-600 mt-3">
              停止捕捉后自动写入练习记录（类型：MIDI）。节奏准确性对照分析（与鼓谱网格比较）为后续增强项。
            </p>
          </Card>
        )}

        <Card title="GM 鼓映射表（内置）">
          <div className="grid grid-cols-4 gap-2">
            {GM_TABLE.map(([notes, label]) => (
              <div key={notes} className="flex justify-between text-xs bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5">
                <span className="text-zinc-400 font-mono">{notes}</span>
                <span className="text-zinc-300">{label}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-zinc-600 mt-2">力度映射：velocity → 采样增益 0.4–1.0。未映射音符不触发音源但仍计入捕捉记录。</p>
        </Card>
      </div>
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl">
          {toast}
        </div>
      )}
    </>
  );
}
