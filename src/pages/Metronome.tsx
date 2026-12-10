import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AudioStatus,
  BeatEvent,
  MetroConfig,
  MetroMode,
  audioStatus,
  metroSetBpm,
  metroSetProgram,
  metroStart,
  metroStop,
  metroUpdate,
  practiceLog,
} from "../lib/backend";
import { TempoProgram } from "../lib/types";
import TempoProgramCard from "../components/TempoProgramCard";
import Switch from "../components/Switch";
import { Card, PageHeader } from "../components/ui";

const SUBDIVISIONS = [
  { value: 1, label: "四分" },
  { value: 2, label: "八分" },
  { value: 3, label: "三连音" },
  { value: 4, label: "十六分" },
];

const MODES: { value: MetroMode; label: string }[] = [
  { value: "electronic", label: "电子提示音" },
  { value: "timer_sample", label: "原节拍器采样" },
  { value: "voice_man", label: "男声数拍" },
  { value: "voice_woman", label: "女声数拍" },
];

export default function Metronome() {
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [bpm, setBpm] = useState(90);
  const [beats, setBeats] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [accentFirst, setAccentFirst] = useState(true);
  const [mode, setMode] = useState<MetroMode>("timer_sample");
  const [tickSub, setTickSub] = useState(true);
  const [displacement, setDisplacement] = useState(0);
  const [muteOn, setMuteOn] = useState(0);
  const [muteOff, setMuteOff] = useState(0);
  const [program, setProgram] = useState<TempoProgram | null>(null);
  const [running, setRunning] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [activeBeat, setActiveBeat] = useState(-1);
  const [err, setErr] = useState<string | null>(null);
  const startedAt = useRef<number | null>(null);

  useEffect(() => {
    audioStatus().then(setStatus).catch((e) => setErr(String(e?.message ?? e)));
    const un = listen<BeatEvent>("metro://beat", (ev) => {
      setActiveBeat(ev.payload.beat);
      setBpm((prev) => {
        const live = Math.round(ev.payload.bpm * 100) / 100;
        return Math.abs(prev - live) > 0.001 ? live : prev;
      });
    });
    return () => {
      un.then((f) => f());
      metroStop().catch(() => {});
    };
  }, []);

  useEffect(() => {
    metroSetProgram(program).catch(() => {});
  }, [program]);

  useEffect(() => {
    if (running) metroUpdate(config()).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beats, subdivision, accentFirst, mode, tickSub, displacement, muteOn, muteOff]);

  function config(): MetroConfig {
    return {
      bpm,
      beats,
      subdivision,
      accentFirst,
      mode,
      tickSubdivisions: tickSub,
      displacement,
      muteOnMeasures: muteOn,
      muteOffMeasures: muteOff,
    };
  }

  async function toggle() {
    setErr(null);
    if (toggleBusy) return;
    setToggleBusy(true);
    try {
      if (running) {
        const minutes = startedAt.current ? (performance.now() - startedAt.current) / 60000 : 0;
        await metroStop();
        setRunning(false);
        setActiveBeat(-1);
        startedAt.current = null;
        if (minutes >= 0.1) {
          practiceLog("metronome", `${bpm} BPM · ${beats}/${subdivision === 3 ? "三连音" : "x" + subdivision}`, bpm, Math.round(minutes * 10) / 10).catch(() => {});
        }
      } else {
        try {
          await metroStart(config());
          setRunning(true);
          startedAt.current = performance.now();
        } catch (e) {
          setErr(String((e as { message?: string })?.message ?? e));
        }
      }
    } finally {
      setToggleBusy(false);
    }
  }

  async function changeBpm(v: number) {
    const next = Math.max(30, Math.min(300, Math.round(v)));
    setBpm(next);
    if (running) await metroSetBpm(next).catch(() => {});
  }

  return (
    <>
      <PageHeader
        title="节拍器"
        subtitle={status?.available ? `Rust 音频线程调度 · ${status.device} @ ${status.sampleRate} Hz` : "音频引擎不可用"}
      />
      <div className="p-6 space-y-4 max-w-5xl">
        {err && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
          </div>
        )}

        {/* Row 1: beat lights + start */}
        <div className="flex items-center gap-5 bg-zinc-900 border border-zinc-800 rounded-xl px-5 py-4">
          <div className="flex gap-3 flex-1 justify-center">
            {Array.from({ length: beats }, (_, i) => (
              <div
                key={i}
                className={`w-12 h-12 rounded-full border-2 flex items-center justify-center text-sm font-semibold transition-all duration-75 ${
                  activeBeat === i
                    ? i === 0 && accentFirst
                      ? "border-violet-400 bg-violet-500/40 text-white scale-110"
                      : "border-sky-400 bg-sky-500/30 text-white scale-110"
                    : "border-zinc-800 bg-zinc-950 text-zinc-600"
                }`}
              >
                {i + 1}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={toggle}
              disabled={toggleBusy}
              className={`px-10 py-4 rounded-xl text-lg font-bold transition-colors disabled:opacity-50 ${
                running ? "bg-red-600/80 hover:bg-red-500 text-white" : "bg-violet-600 hover:bg-violet-500 text-white"
              }`}
            >
              {running ? "■ 停止" : "▶ 开始"}
            </button>
          </div>
        </div>

        {/* Row 2: tempo and beats/subdivision */}
        <Card title="速度与拍 / 细分">
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
            <div className="flex items-center gap-4 shrink-0">
              <div className="text-5xl font-bold tabular-nums w-28 text-center text-violet-300">{Math.round(bpm * 100) / 100}</div>
              <div className="space-y-2">
                <input type="range" min={30} max={300} value={bpm} onChange={(e) => changeBpm(+e.target.value)} className="w-56 accent-violet-500 block" />
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button onClick={() => changeBpm(bpm - 1)} className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">−1</button>
                  <input type="number" value={Math.round(bpm * 100) / 100} min={30} max={300} onChange={(e) => changeBpm(+e.target.value)} className="w-16 bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 text-xs text-center" />
                  <button onClick={() => changeBpm(bpm + 1)} className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">+1</button>
                  {[60, 80, 100, 120, 160].map((p) => (
                    <button key={p} onClick={() => changeBpm(p)} className="px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-[10px] text-zinc-400">
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div>
              <label className="text-xs text-zinc-500 block mb-1.5">每小节拍数</label>
              <div className="flex gap-1.5 flex-wrap">
                {[2, 3, 4, 5, 6, 7].map((b) => (
                  <button
                    key={b}
                    onClick={() => setBeats(b)}
                    className={`w-9 h-9 rounded-lg text-sm font-medium border ${
                      beats === b ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="text-xs text-zinc-500 block mb-1.5">节奏细分</label>
              <div className="flex gap-1.5">
                {SUBDIVISIONS.map((sd) => (
                  <button
                    key={sd.value}
                    onClick={() => setSubdivision(sd.value)}
                    className={`px-3 h-9 rounded-lg text-xs border whitespace-nowrap ${
                      subdivision === sd.value ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"
                    }`}
                  >
                    {sd.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-2.5 pt-1 shrink-0 ml-auto">
              <Switch checked={accentFirst} onChange={setAccentFirst} label="首拍重音" />
              <Switch checked={tickSub} onChange={setTickSub} label="细分发声" />
            </div>
          </div>
        </Card>

        {/* Row 3: auto tempo program + tasks */}
        <Card title="自动变速程序">
          <TempoProgramCard value={program} onChange={setProgram} />
        </Card>

        {/* Row 4: advanced training */}
        <Card title="进阶训练（位移 / 间歇静音）">
          <div className="grid grid-cols-3 gap-4">
            <label className="text-xs text-zinc-500">位移（细分格数）
              <input type="number" min={0} max={48} value={displacement} onChange={(e) => setDisplacement(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs text-zinc-500">间歇静音·发声小节
              <input type="number" min={0} max={32} value={muteOn} onChange={(e) => setMuteOn(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
            </label>
            <label className="text-xs text-zinc-500">静音小节
              <input type="number" min={0} max={32} value={muteOff} onChange={(e) => setMuteOff(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
            </label>
          </div>
          <p className="text-[11px] text-zinc-600 mt-2">
            位移=重音/点击整体后移 N 细分格；间歇静音：静音小节&gt;0 即启用（发声小节为 0 时按 1 计）。
          </p>
        </Card>

        {/* Row 5: timbre */}
        <Card title="音色">
          <div className="flex gap-2 flex-wrap">
            {MODES.map((m) => (
              <button
                key={m.value}
                onClick={() => setMode(m.value)}
                className={`px-4 py-2 rounded-lg text-sm border ${
                  mode === m.value ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </Card>
      </div>
    </>
  );
}
