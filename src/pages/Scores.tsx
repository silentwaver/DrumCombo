import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import ConfirmDialog from "../components/ConfirmDialog";
import Popover from "../components/Popover";
import PromptDialog from "../components/PromptDialog";
import Switch from "../components/Switch";
import StaffNotation, { STAFF_LEGEND } from "../components/StaffNotation";
import TempoProgramCard from "../components/TempoProgramCard";
import {
  analysisSync,
  audioSetAccompGain,
  courseCatList,
  courseItemList,
  libFolderList,
  libItemList,
  loadCourseCatalog,
  practiceLog,
  progressSet,
  recentScoreAdd,
  recentScoreDelete,
  recentScoreList,
  scoreImportMidi,
  scoreList,
  scoreLoad,
  scoreParse,
  scorePlay,
  scoreSave,
  scoreStop,
  scoreToQuery,
  taskReport,
} from "../lib/backend";
import type { CourseCategory, CourseItem, LibFolder, LibItem } from "../lib/backend";
import { t } from "../i18n/content";
import {
  Articulation,
  DrumEvent,
  DrumScore,
  HAND_CLS,
  HAND_GLYPH,
  HAND_LABEL,
  INSTRUMENT_LABELS,
  Instrument,
  ROW_ORDER,
  ScoreMeta,
  ScorePositionEvent,
  TempoProgram,
  cellsPerMeasure,
  handMapOf,
  totalCells,
} from "../lib/types";
import { Card } from "../components/ui";

const ART_CYCLE: Articulation[] = ["normal", "accent"];
const ART_CYCLE_SNARE: Articulation[] = ["normal", "accent", "flam"];

function noteStyle(inst: Instrument, art: Articulation): { glyph: string; cls: string } {
  const accent = art === "accent";
  const flam = art === "flam";
  switch (inst) {
    case "crash":
    case "splash":
      return { glyph: "✕", cls: accent ? "text-amber-300" : "text-amber-400/90" };
    case "ride":
      return { glyph: "◎", cls: "text-sky-300" };
    case "ride_bell":
      return { glyph: "◉", cls: "text-sky-200" };
    case "hi_hat_open":
      return { glyph: "⊙", cls: "text-teal-300" };
    case "hi_hat_closed":
    case "hi_hat_pedal":
      return { glyph: accent ? "●" : "•", cls: accent ? "text-amber-300" : "text-zinc-200" };
    case "cowbell":
      return { glyph: "▣", cls: "text-orange-300" };
    case "snare":
      if (flam) return { glyph: "◍", cls: "text-pink-400" };
      return { glyph: "●", cls: accent ? "text-amber-300" : "text-zinc-100" };
    case "kick":
      return { glyph: "●", cls: accent ? "text-amber-300 text-[15px]" : "text-lime-300 text-[13px]" };
    default:
      return { glyph: "●", cls: accent ? "text-amber-300" : "text-zinc-100" };
  }
}

type PopKey = null | "tempo" | "measures" | "adv" | "audio" | "save";

export default function Scores() {
  const [score, setScore] = useState<DrumScore>(DEFAULT_SCORE());
  const [queryText, setQueryText] = useState("");
  const [recents, setRecents] = useState<import("../lib/backend").RecentScore[]>([]);
  const [delConfirm, setDelConfirm] = useState<{ id: number; stale: boolean } | null>(null);
  const [saved, setSaved] = useState<ScoreMeta[]>([]);
  const [liveTempo, setLiveTempo] = useState<number | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [conflict, setConflict] = useState<{ name: string; id: number } | null>(null);
  const [viewMode, setViewMode] = useState<"grid" | "staff">("grid");
  const [longMode, setLongMode] = useState(false);
  const [measureDelta, setMeasureDelta] = useState(1);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [audioOffset, setAudioOffset] = useState(0);
  const [audioGain, setAudioGain] = useState(0.8);
  const [useAudio, setUseAudio] = useState(false);
  const [playBusy, setPlayBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [opBusy, setOpBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [looping, setLooping] = useState(true);
  const [metroOverlay, setMetroOverlay] = useState(false);
  const [playhead, setPlayhead] = useState(-1);
  const [posM, setPosM] = useState(1);
  const [posC, setPosC] = useState(1);
  const [pendingStart, setPendingStart] = useState<number | null>(null);
  const pausedTickRef = useRef(0);
  const posBufRef = useRef<ScorePositionEvent | null>(null);
  const rafRef = useRef(0);
  const posMRef = useRef<HTMLInputElement>(null);
  const posCRef = useRef<HTMLInputElement>(null);
  const posDirtyRef = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pop, setPop] = useState<PopKey>(null);
  const [advTab, setAdvTab] = useState<"ab" | "prog" | "mute">("ab");
  const [abAM, setAbAM] = useState(1);
  const [abAC, setAbAC] = useState(1);
  const [abBM, setAbBM] = useState(1);
  const [abBC, setAbBC] = useState(2);
  const [abOn, setAbOn] = useState(false);
  const [scMuteOn, setScMuteOn] = useState(0);
  const [scMuteOff, setScMuteOff] = useState(0);
  const [scDisp, setScDisp] = useState(0);
  const [scoreProgram, setScoreProgram] = useState<TempoProgram | null>(null);
  const [catalog, setCatalog] = useState<any>(null);
  const [loadTab, setLoadTab] = useState<"course" | "library">("course");
  const [cBranch, setCBranch] = useState<"builtin" | "custom" | null>(null);
  const [cCourse, setCCourse] = useState<{ setTitle: string; course: any } | null>(null);
  const [cCatId, setCCatId] = useState<number | null>(null);
  const [selSection, setSelSection] = useState<{ label: string; query: string; sectionId: string } | null>(null);
  const [selItem, setSelItem] = useState<CourseItem | null>(null);
  const [libFolderId, setLibFolderId] = useState<number | null>(null);
  const [selLib, setSelLib] = useState<{ scoreId: number; title: string } | null>(null);
  const [cats, setCats] = useState<CourseCategory[]>([]);
  const [cItems, setCItems] = useState<CourseItem[]>([]);
  const [libFolders, setLibFolders] = useState<LibFolder[]>([]);
  const [libItems, setLibItems] = useState<LibItem[]>([]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewW, setViewW] = useState(900);
  const scoreRef = useRef(score);
  scoreRef.current = score;
  const courseRef = useRef<string | null>(null);
  const taskRef = useRef<{ id: number; startBpm: number | null; label: string } | null>(null);
  const playStartedAt = useRef<number | null>(null);
  const location = useLocation();

  const CELL_W = longMode ? 26 : 32;
  const CELL_H = 34;
  const LABEL_W = 88;
  const maxMeasures = longMode ? 512 : 32;

  function DEFAULT_SCORE(): DrumScore {
    return { title: "新鼓谱", tempo: 90, timeSignature: [4, 4], measures: 2, resolution: 4, tracks: [] };
  }

  const showToast = (t: string) => {
    setToast(t);
    setTimeout(() => setToast(null), 2200);
  };
  const fail = (e: unknown) => setErr(String((e as { message?: string })?.message ?? e));

  function logPlay() {
    const minutes = playStartedAt.current ? (performance.now() - playStartedAt.current) / 60000 : 0;
    playStartedAt.current = null;
    if (minutes < 0.05) return;
    const s = scoreRef.current;
    practiceLog(courseRef.current ? "course" : "score", s.title, Math.round(s.tempo), Math.round(minutes * 10) / 10).catch(() => {});
    if (courseRef.current) progressSet(courseRef.current, "done", Math.round(s.tempo)).catch(() => {});
    // a finished calendar task is reported once; task completion stays separate from score mastery
    const task = taskRef.current;
    if (task) {
      taskRef.current = null;
      taskReport(task.id, Math.round(s.tempo), Math.round(minutes * 10) / 10).catch(() => {});
    }
  }

  function refreshSaved() {
    scoreList().then((l) => setSaved(l as ScoreMeta[])).catch(() => {});
    recentScoreList().then(setRecents).catch(() => {});
    libFolderList().then(setLibFolders).catch(() => {});
    libItemList().then(setLibItems).catch(() => {});
    courseCatList().then(setCats).catch(() => {});
    courseItemList().then(setCItems).catch(() => {});
  }

  useEffect(() => {
    refreshSaved();
    loadCourseCatalog().then(setCatalog).catch(() => {});
    courseCatList().then(setCats).catch(() => {});
    courseItemList().then(setCItems).catch(() => {});
    libFolderList().then(setLibFolders).catch(() => {});
    libItemList().then(setLibItems).catch(() => {});
    const unPos = listen<ScorePositionEvent>("score://position", (ev) => {
      // coalesce to one render per animation frame: at fine subdivisions ticks
      // arrive faster than the UI can re-render the grid
      posBufRef.current = ev.payload;
      if (rafRef.current === 0) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = 0;
          const p = posBufRef.current;
          if (p) { setPlayhead(p.tick); setLiveTempo(p.tempo); }
        });
      }
    });
    const unEnd = listen("score://end", () => {
      setPlaying(false);
      setPlayhead(-1);
      setPendingStart(null);
      logPlay();
    });
    return () => {
      unPos.then((f) => f());
      unEnd.then((f) => f());
      if (rafRef.current !== 0) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      scoreStop().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, [viewMode]);

  useLayoutEffect(() => {
    // grid container remounts on view switch with scrollLeft reset to 0
    if (viewMode === "grid") setScrollLeft(scrollRef.current?.scrollLeft ?? 0);
  }, [viewMode]);

  useEffect(() => {
    const state = location.state as {
      query?: string;
      title?: string;
      sectionId?: string;
      loadScoreId?: number;
      score?: DrumScore;
      taskId?: number;
      taskLabel?: string;
      startBpm?: number | null;
    } | null;
    if (state?.score) {
      stopPlayback();
      setScore(state.score);
      courseRef.current = null;
      window.history.replaceState({}, "");
      return;
    }
    if (state?.loadScoreId) {
      loadSavedScore(
        state.loadScoreId,
        state.taskId ? { id: state.taskId, startBpm: state.startBpm ?? null, label: state.taskLabel ?? "" } : null,
      );
      window.history.replaceState({}, "");
      return;
    }
    if (state?.query) {
      setQueryText(state.query);
      courseRef.current = state.sectionId ?? null;
      scoreParse(state.query)
        .then((s) => {
          const parsed = s as DrumScore;
          parsed.title = state.title || parsed.title || "课程鼓谱";
          stopPlayback();
          setScore(parsed);
          recentScoreAdd("course", null, state.sectionId ?? null, parsed.title, state.query ?? null).catch(() => {});
          refreshSaved();
        })
        .catch((e) => setErr(String((e as { message?: string })?.message ?? e)));
      window.history.replaceState({}, "");
    }
  }, [location.state]);

  const cells = cellsPerMeasure(score);
  const total = totalCells(score);
  const abATick = (abAM - 1) * cells + (abAC - 1);
  const abBTick = (abBM - 1) * cells + (abBC - 1);

  useEffect(() => {
    scoreSetAbSafe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abATick, abBTick, abOn]);

  function scoreSetAbSafe() {
    import("../lib/backend").then((m) => m.scoreSetAb(abATick, abBTick, abOn && abBTick > abATick)).catch(() => {});
  }

  useEffect(() => {
    import("../lib/backend").then((m) => m.scoreSetTraining(scMuteOn, scMuteOff, scDisp)).catch(() => {});
  }, [scMuteOn, scMuteOff, scDisp]);

  useEffect(() => {
    import("../lib/backend").then((m) => m.scoreSetProgram(scoreProgram)).catch(() => {});
  }, [scoreProgram]);

  function stopPlayback() {
    if (playing || playStartedAt.current) {
      scoreStop().catch(() => {});
      setPlaying(false);
      setPlayhead(-1);
      logPlay();
    }
  }

  async function parseQuery() {
    if (opBusy) return;
    setOpBusy(true);
    setErr(null);
    try {
      const s = (await scoreParse(queryText)) as DrumScore;
      s.title = s.title || score.title || "解析鼓谱";
      courseRef.current = null;
      stopPlayback();
      setScore(s);
      if (s.measures > maxMeasures && !longMode) setLongMode(true);
      setPop(null);
      showToast(`解析成功：${s.tracks.length} 轨 / ${s.measures} 小节`);
    } catch (e) {
      fail(e);
    } finally {
      setOpBusy(false);
    }
  }

  const rows = useMemo(() => {
    const present = new Set(score.tracks.map((t) => t.instrument));
    const base: Instrument[] = ["crash", "hi_hat_open", "hi_hat_closed", "ride", "tom1", "tom2", "tom3", "snare", "kick"];
    const set = new Set<Instrument>([...base, ...present]);
    return ROW_ORDER.filter((i) => set.has(i));
  }, [score]);

  const handMap = useMemo(() => handMapOf(score), [score]);
  const currentHand = playing && playhead >= 0 ? handMap.get(playhead) : undefined;

  const buffer = 8;
  const startCol = Math.max(0, Math.floor(scrollLeft / CELL_W) - buffer);
  const endCol = Math.min(total, Math.ceil((scrollLeft + viewW) / CELL_W) + buffer);
  const colRange = useMemo(() => {
    const arr: number[] = [];
    for (let i = startCol; i < endCol; i++) arr.push(i);
    return arr;
  }, [startCol, endCol]);

  const eventsAt = useCallback(
    (inst: Instrument): Map<number, DrumEvent> => {
      const m = new Map<number, DrumEvent>();
      for (const t of score.tracks) if (t.instrument === inst) for (const e of t.events) m.set(e.position, e);
      return m;
    },
    [score],
  );

  function modifyTrack(inst: Instrument, fn: (events: DrumEvent[]) => DrumEvent[]) {
    setScore((prev) => {
      const tracks = [...prev.tracks];
      const idx = tracks.findIndex((t) => t.instrument === inst);
      if (idx >= 0) {
        const events = fn(tracks[idx].events);
        if (events.length === 0) tracks.splice(idx, 1);
        else tracks[idx] = { ...tracks[idx], events };
      } else {
        const events = fn([]);
        if (events.length > 0) tracks.push({ instrument: inst, events });
      }
      tracks.sort((a, b) => ROW_ORDER.indexOf(a.instrument) - ROW_ORDER.indexOf(b.instrument));
      return { ...prev, tracks };
    });
  }

  function onCellClick(inst: Instrument, pos: number, remove: boolean) {
    if (playing) return;
    modifyTrack(inst, (events) => {
      const list = events.filter((e) => e.position !== pos);
      const existing = events.find((e) => e.position === pos);
      if (remove) return list;
      if (!existing) {
        return [...list, { position: pos, velocity: 0.75, articulation: "normal" as Articulation }].sort((a, b) => a.position - b.position);
      }
      const cycle = inst === "snare" ? ART_CYCLE_SNARE : ART_CYCLE;
      const nextIdx = (cycle.indexOf(existing.articulation) + 1) % cycle.length;
      const art = cycle[nextIdx];
      return [...list, { position: pos, velocity: art === "accent" ? 1.0 : art === "flam" ? 0.9 : 0.75, articulation: art, sticking: existing.sticking }].sort((a, b) => a.position - b.position);
    });
  }

  useEffect(() => {
    if (playhead < 0) return;
    const tpm = cellsPerMeasure(score);
    if (document.activeElement !== posMRef.current && document.activeElement !== posCRef.current) {
      posDirtyRef.current = false;
      setPosM(Math.floor(playhead / tpm) + 1);
      setPosC((playhead % tpm) + 1);
    }
  }, [playhead, score]);

  useEffect(() => {
    setPendingStart(null);
    posDirtyRef.current = false;
    pausedTickRef.current = 0;
    setPosM(1);
    setPosC(1);
  }, [score.id, score.title]);

  async function commitPos() {
    const tpm = cellsPerMeasure(score);
    const t = Math.max(0, Math.min(totalCells(score) - 1, (posM - 1) * tpm + (posC - 1)));
    setPendingStart(t);
    setPosM(Math.floor(t / tpm) + 1);
    setPosC((t % tpm) + 1);
    if (playing) {
      await scoreStop();
      await scorePlay(score, looping, metroOverlay, useAudio && audioPath ? { path: audioPath, offset: audioOffset, gain: audioGain } : null, t);
    }
  }

  // highest-fidelity source for subdivision switches: stays valid while the
  // tracks array is the exact output of the last changeResolution (any edit or
  // score load replaces the array reference and invalidates it)
  const resMasterRef = useRef<{ tracks: DrumScore["tracks"]; resolution: number; out: unknown } | null>(null);

  function changeResolution(next: number) {
    const prev = score.resolution;
    if (next === prev || prev < 1) return;
    const m = resMasterRef.current;
    const fromMaster = !!m && m.out === score.tracks;
    const srcTracks = fromMaster ? m!.tracks : score.tracks;
    const srcRes = fromMaster ? m!.resolution : prev;
    const sc = (v: number) => Math.max(0, Math.round((v * next) / srcRes));
    const tracks = srcTracks.map((tr) => {
      const seen = new Set<number>();
      const events = tr.events
        .slice()
        .sort((a, b) => a.position - b.position)
        .filter((e) => {
          const p = sc(e.position);
          if (seen.has(p)) return false;
          seen.add(p);
          return true;
        })
        .map((e) => ({ ...e, position: sc(e.position) }));
      return { ...tr, events };
    });
    const newScore = { ...score, resolution: next, tracks };
    setScore(newScore);
    resMasterRef.current = { tracks: srcTracks, resolution: srcRes, out: newScore.tracks };
    const tpm = cellsPerMeasure(newScore);
    const ratio = next / prev;
    const scUI = (v: number) => Math.round(v * ratio);
    setAbAC((v) => Math.max(1, Math.min(tpm, scUI(v - 1) + 1)));
    setAbBC((v) => Math.max(1, Math.min(tpm, scUI(v - 1) + 1)));
    setScDisp((v) => Math.max(0, scUI(v)));
    setPosC((v) => Math.max(1, Math.min(tpm, scUI(v - 1) + 1)));
    if (pendingStart !== null) setPendingStart(Math.max(0, scUI(pendingStart)));
    pausedTickRef.current = Math.max(0, scUI(pausedTickRef.current));
  }

  async function togglePlay() {
    setErr(null);
    if (playBusy) return;
    setPlayBusy(true);
    try {
      if (playing) {
        if (playhead >= 0) pausedTickRef.current = playhead;
        await scoreStop();
        setPlaying(false);
        setPlayhead(-1);
        logPlay();
      } else {
        const start = pendingStart ?? pausedTickRef.current;
        setPendingStart(null);
        await scorePlay(score, looping, metroOverlay, useAudio && audioPath ? { path: audioPath, offset: audioOffset, gain: audioGain } : null, start);
        setPlaying(true);
        playStartedAt.current = performance.now();
      }
    } catch (e) {
      fail(e);
    } finally {
      setPlayBusy(false);
    }
  }

  async function playFromStart() {
    setErr(null);
    if (playBusy) return;
    setPlayBusy(true);
    try {
      if (playing) await scoreStop();
      pausedTickRef.current = 0;
      posDirtyRef.current = false;
      setPendingStart(null);
      setPosM(1);
      setPosC(1);
      await scorePlay(score, looping, metroOverlay, useAudio && audioPath ? { path: audioPath, offset: audioOffset, gain: audioGain } : null, 0);
      setPlaying(true);
      playStartedAt.current = performance.now();
    } catch (e) {
      fail(e);
    } finally {
      setPlayBusy(false);
    }
  }

  async function doSave(name: string, overwriteId: number | null) {
    const id = await scoreSave(overwriteId ?? score.id ?? null, name, { ...score, title: name });
    setScore((sc) => ({ ...sc, id, title: name }));
    refreshSaved();
    showToast("已保存");
  }

  async function requestSave(name: string) {
    const conflict = saved.find((x) => x.title === name && x.id !== score.id);
    if (conflict) {
      setSaveOpen(false);
      setConflict({ name, id: conflict.id });
      return;
    }
    await doSave(name, null);
    setSaveOpen(false);
  }

  async function requestSaveCopy(name: string) {
    let candidate = `${name} 副本`;
    let i = 2;
    while (saved.some((x) => x.title === candidate)) candidate = `${name} 副本 ${i++}`;
    const id = await scoreSave(null, candidate, { ...score, title: candidate });
    setScore((sc) => ({ ...sc, id, title: candidate }));
    refreshSaved();
    setSaveOpen(false);
    showToast(`已保存为新副本：${candidate}`);
  }

  async function loadSavedScore(id: number, task?: { id: number; startBpm: number | null; label: string } | null) {
    try {
      const s = (await scoreLoad(id)) as DrumScore;
      stopPlayback();
      taskRef.current = task ?? null;
      if (task?.startBpm) s.tempo = Math.min(300, Math.max(30, task.startBpm));
      setScore(s);
      courseRef.current = null;
      if (s.measures > 32) setLongMode(true);
      recentScoreAdd("score", id, null, s.title, null).catch(() => {});
      refreshSaved();
      if (task) showToast(`日历任务：${task.label || s.title} · 练习停止后自动更新任务状态`);
    } catch (e) {
      fail(e);
    }
  }

  async function loadSelection() {
    if (loadTab === "course") {
      if (selSection) {
        setQueryText(selSection.query);
        courseRef.current = selSection.sectionId;
        const s = (await scoreParse(selSection.query)) as DrumScore;
        s.title = selSection.label;
        stopPlayback();
        setScore(s);
        recentScoreAdd("course", null, selSection.sectionId, selSection.label, selSection.query).catch(() => {});
        refreshSaved();
        showToast("课程鼓谱已加载");
      } else if (selItem) {
        await loadSavedScore(selItem.scoreId);
      }
    } else if (selLib) {
      await loadSavedScore(selLib.scoreId);
    }
  }

  interface BrowserRow { key: string; label: string; sub?: string; dir: boolean; selected?: boolean; onClick: () => void }

  function browserCrumbs(): { label: string; go?: () => void }[] {
    if (loadTab === "library") {
      const chain: LibFolder[] = [];
      for (let cur = libFolderId; cur !== null; ) {
        const f = libFolders.find((x) => x.id === cur);
        if (!f) break;
        chain.unshift(f);
        cur = f.parentId;
      }
      return [
        { label: "鼓谱库", go: () => { setLibFolderId(null); setSelLib(null); } },
        ...chain.map((f) => ({ label: f.name, go: () => { setLibFolderId(f.id); setSelLib(null); } })),
      ];
    }
    const head = { label: "课程", go: () => { setCBranch(null); setCCourse(null); setCCatId(null); setSelSection(null); setSelItem(null); } };
    if (cBranch === null) return [head];
    if (cBranch === "builtin") {
      const b = { label: "内置课程", go: () => { setCCourse(null); setSelSection(null); } };
      return cCourse ? [head, b, { label: t(cCourse.course.title) || cCourse.course.id }] : [head, b];
    }
    const chain: CourseCategory[] = [];
    for (let cur = cCatId; cur !== null; ) {
      const c = cats.find((x) => x.id === cur);
      if (!c) break;
      chain.unshift(c);
      cur = c.parentId;
    }
    return [
      head,
      { label: "自定义课程", go: () => { setCCatId(null); setSelItem(null); } },
      ...chain.map((c) => ({ label: c.name, go: () => { setCCatId(c.id); setSelItem(null); } })),
    ];
  }

  function browserRows(): BrowserRow[] {
    if (loadTab === "library") {
      const dirs = libFolders.filter((f) => f.parentId === libFolderId).map((f) => ({
        key: "f" + f.id, label: f.name, dir: true,
        onClick: () => { setLibFolderId(f.id); setSelLib(null); },
      }));
      const files = libFolderId === null
        ? saved.filter((s) => !libItems.some((i) => i.scoreId === s.id)).map((s) => ({ id: s.id, title: s.title }))
        : libItems.filter((i) => i.folderId === libFolderId).map((i) => ({ id: i.scoreId, title: i.title }));
      return [
        ...dirs,
        ...files.map((x) => ({
          key: "s" + x.id, label: x.title, dir: false, selected: selLib?.scoreId === x.id,
          onClick: () => setSelLib(selLib?.scoreId === x.id ? null : { scoreId: x.id, title: x.title }),
        })),
      ];
    }
    if (cBranch === null) {
      return [
        { key: "builtin", label: "内置课程", sub: `${builtinCourses.length} 门课程`, dir: true, onClick: () => { setCBranch("builtin"); setCCourse(null); setSelSection(null); } },
        { key: "custom", label: "自定义课程", sub: `${cats.filter((c) => c.parentId === null).length} 个类别`, dir: true, onClick: () => { setCBranch("custom"); setCCatId(null); setSelItem(null); } },
      ];
    }
    if (cBranch === "builtin") {
      if (!cCourse) {
        return builtinCourses.map((bc, i) => ({
          key: "c" + i, label: t(bc.course.title) || bc.course.id, sub: `${bc.setTitle} · ${bc.course.sections.length} 节`, dir: true,
          onClick: () => { setCCourse(bc); setSelSection(null); },
        }));
      }
      return (cCourse.course.sections as any[]).map((sec, i) => ({
        key: String(sec.sectionId), label: `第 ${sec.displayNumber ?? i + 1} 节`, dir: false,
        selected: selSection?.sectionId === sec.sectionId,
        onClick: () => setSelSection(
          selSection?.sectionId === sec.sectionId
            ? null
            : { label: `${t(cCourse.course.title) || cCourse.course.id} · 第 ${sec.displayNumber ?? i + 1} 节`, query: sec.scoreQuery, sectionId: sec.sectionId },
        ),
      }));
    }
    const dirs = cats.filter((c) => c.parentId === cCatId).map((c) => ({
      key: "c" + c.id, label: c.name, dir: true,
      onClick: () => { setCCatId(c.id); setSelItem(null); },
    }));
    const files = cItems.filter((i) => i.categoryId === cCatId).map((i) => ({
      key: "i" + i.id, label: i.title, sub: i.scoreTitle && i.scoreTitle !== i.title ? i.scoreTitle : undefined, dir: false,
      selected: selItem?.id === i.id,
      onClick: () => setSelItem(selItem?.id === i.id ? null : i),
    }));
    return [...dirs, ...files];
  }

  async function exportQuery() {
    if (opBusy) return;
    setOpBusy(true);
    try {
      const q = await scoreToQuery(score);
      setQueryText(q);
      await navigator.clipboard.writeText(q).catch(() => {});
      showToast("已导出 scoreQuery 并复制");
    } catch (e) {
      fail(e);
    } finally {
      setOpBusy(false);
    }
  }

  function addMeasures(n: number) {
    setScore((prev) => {
      const next = Math.min(maxMeasures, prev.measures + n);
      if (next === prev.measures) showToast(`已达上限 ${maxMeasures} 小节${longMode ? "" : "（可开启超长模式）"}`);
      return { ...prev, measures: next };
    });
  }

  function removeMeasures(n: number) {
    setScore((prev) => {
      const next = Math.max(1, prev.measures - n);
      if (next === prev.measures) return prev;
      const newTotal = next * cellsPerMeasure(prev);
      return {
        ...prev,
        measures: next,
        tracks: prev.tracks.map((t) => ({ ...t, events: t.events.filter((e) => e.position < newTotal) })).filter((t) => t.events.length > 0),
      };
    });
    showToast(`已删除末尾 ${n} 小节`);
  }

  async function importMidi() {
    if (opBusy) return;
    setOpBusy(true);
    const picked = await open({ multiple: false, filters: [{ name: "MIDI 文件", extensions: ["mid", "midi"] }] });
    if (typeof picked !== "string") {
      setOpBusy(false);
      return;
    }
    try {
      // always import at the finest grid (128 分) so no timing detail is quantized away
      const s = (await scoreImportMidi(picked, 32)) as DrumScore;
      s.title = s.title || picked.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
      courseRef.current = null;
      stopPlayback();
      setScore(s);
      if (s.measures > 32) setLongMode(true);
      refreshSaved();
      showToast(`MIDI 导入：${s.tracks.length} 轨 / ${s.measures} 小节`);
    } catch (e) {
      fail(e);
    } finally {
      setOpBusy(false);
    }
  }

  async function pickAudio() {
    const picked = await open({ multiple: false, filters: [{ name: "音频文件", extensions: ["wav", "mp3", "flac", "ogg", "m4a"] }] });
    if (typeof picked === "string") {
      setAudioPath(picked);
      setUseAudio(true);
    }
  }

  async function autoSync() {
    if (!audioPath || syncBusy) return;
    setSyncBusy(true);
    setErr(null);
    try {
      const r = await analysisSync(audioPath, score);
      setAudioOffset(Math.round(r.offsetSec * 1000) / 1000);
      const bpmNote = r.detectedBpm && Math.abs(r.detectedBpm - score.tempo) > 2 ? `（音频 BPM≈${r.detectedBpm.toFixed(1)} 与鼓谱 ${score.tempo} 不一致）` : "";
      showToast(`同步点 ${r.offsetSec.toFixed(2)}s · 匹配 ${r.matched} 拍 · 置信 ${(r.confidence * 100).toFixed(0)}%${bpmNote}`);
    } catch (e) {
      fail(e);
    } finally {
      setSyncBusy(false);
    }
  }

  useEffect(() => {
    if (playhead >= 0 && scrollRef.current && viewMode === "grid") {
      const target = playhead * CELL_W - viewW / 2;
      // instant, not smooth: a smooth animation re-triggered every tick stalls the UI
      scrollRef.current.scrollTo({ left: Math.max(0, target) });
    }
  }, [playhead, CELL_W, viewW, viewMode]);

  const builtinCourses = useMemo(() => {
    if (!catalog) return [] as { setTitle: string; course: any }[];
    return (catalog.sets as any[]).flatMap((set) =>
      (set.courses as any[]).map((course) => ({ setTitle: t(set.title) || set.id, course })),
    );
  }, [catalog]);

  const advActive = abOn || !!scoreProgram || scMuteOff > 0 || scDisp > 0;
  const gridWidth = LABEL_W + total * CELL_W;

  const toolBtn = (active: boolean, dot: boolean) =>
    `relative w-11 h-11 rounded-lg border flex items-center justify-center text-base transition-colors ${
      active ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-500"
    } ${dot ? "after:content-[''] after:absolute after:top-1 after:right-1 after:w-1.5 after:h-1.5 after:rounded-full after:bg-violet-400" : ""}`;

  return (
    <>
      <div className="px-8 pt-5 pb-2 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">鼓谱工作台</h1>
        </div>
        <span className="text-[11px] text-zinc-600">
          {score.measures} 小节 × {cells} 格 = {total} 步{longMode ? " · 超长模式" : ""}
          {playing && playhead >= 0 ? ` · 播放中 §${Math.floor(playhead / cells) + 1}` : ""}
          {currentHand && <span className={`ml-1 font-semibold ${HAND_CLS[currentHand]}`}>· 当前 {HAND_LABEL[currentHand]}</span>}
        </span>
      </div>

      <div className="px-8 space-y-4 pb-24">
        {err && (
          <div className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm rounded-lg px-4 py-2">
            {err} <button className="underline ml-2" onClick={() => setErr(null)}>关闭</button>
          </div>
        )}

        {/* 顶行：渲染卡片 */}
        <Card>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-zinc-300 truncate">{score.title}</span>
            <div className="flex rounded-lg border border-zinc-700 overflow-hidden shrink-0">
              <button onClick={() => setViewMode("grid")} className={`px-3 py-1.5 text-xs ${viewMode === "grid" ? "bg-violet-600 text-white" : "bg-zinc-950 text-zinc-400 hover:bg-zinc-800"}`}>
                网格
              </button>
              <button onClick={() => setViewMode("staff")} className={`px-3 py-1.5 text-xs ${viewMode === "staff" ? "bg-violet-600 text-white" : "bg-zinc-950 text-zinc-400 hover:bg-zinc-800"}`}>
                五线谱
              </button>
            </div>
          </div>

          {viewMode === "staff" ? (
            <div className="space-y-2">
              <StaffNotation score={score} playhead={playhead} />
              <p className="text-[11px] text-zinc-600">{STAFF_LEGEND}</p>
            </div>
          ) : (
            <>
              <div ref={scrollRef} onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)} className="overflow-x-auto overflow-y-hidden pb-2">
                <div style={{ width: gridWidth, position: "relative" }}>
                  <div className="flex" style={{ height: 34 }}>
                    <div style={{ width: LABEL_W }} className="shrink-0" />
                    <div style={{ width: startCol * CELL_W }} className="shrink-0" />
                    {colRange.map((pos) => {
                      const measureStart = pos % cells === 0;
                      const beatStart = pos % score.resolution === 0;
                      return (
                        <div
                          key={pos}
                          style={{ width: CELL_W }}
                          className={`shrink-0 flex flex-col items-center justify-end pb-0.5 leading-none ${
                            measureStart ? "border-l-2 border-zinc-500" : beatStart ? "border-l border-zinc-700" : ""
                          }`}
                        >
                          {measureStart ? (
                            <>
                              <span className={`text-[10px] font-bold ${playing && Math.floor(playhead / cells) === pos / cells ? "text-violet-200" : "text-violet-300"}`}>
                                小节 {pos / cells + 1}
                              </span>
                              <span className="text-[9px] text-zinc-600">1</span>
                            </>
                          ) : beatStart ? (
                            <span className={`text-[9px] ${playing && playhead === pos ? "text-violet-200 font-bold" : "text-zinc-500"}`}>
                              {(pos % cells) / score.resolution + 1}
                            </span>
                          ) : playing && playhead === pos ? (
                            <span className="text-[9px] text-violet-300">▸</span>
                          ) : null}
                        </div>
                      );
                    })}
                    <div style={{ width: Math.max(0, (total - endCol) * CELL_W) }} className="shrink-0" />
                  </div>

                  <div className="flex items-center" style={{ height: 24 }}>
                    <div style={{ width: LABEL_W }} className="shrink-0 text-right pr-2.5 text-[11px] text-zinc-500 select-none sticky left-0 bg-zinc-900 z-10 h-full flex items-center justify-end">
                      手法
                    </div>
                    <div style={{ width: startCol * CELL_W }} className="shrink-0" />
                    {colRange.map((pos) => {
                      const hand = handMap.get(pos);
                      const measureStart = pos % cells === 0;
                      const isPlayhead = playing && playhead === pos;
                      return (
                        <div
                          key={pos}
                          style={{ width: CELL_W }}
                          className={`shrink-0 h-full flex items-center justify-center ${measureStart ? "border-l-2 border-zinc-500" : ""} ${isPlayhead ? "bg-violet-500/25" : ""}`}
                        >
                          {hand && (
                            <span className={`leading-none ${HAND_CLS[hand]} ${isPlayhead ? "text-xs font-bold" : "text-[11px] font-semibold"}`}>
                              {HAND_GLYPH[hand]}
                            </span>
                          )}
                        </div>
                      );
                    })}
                    <div style={{ width: Math.max(0, (total - endCol) * CELL_W) }} className="shrink-0" />
                  </div>

                  {rows.map((inst) => {
                    const evMap = eventsAt(inst);
                    return (
                      <div key={inst} className="flex items-center" style={{ height: CELL_H }}>
                        <div style={{ width: LABEL_W }} className="shrink-0 text-right pr-2.5 text-xs text-zinc-400 select-none sticky left-0 bg-zinc-900 z-10 h-full flex items-center justify-end">
                          {INSTRUMENT_LABELS[inst]}
                        </div>
                        <div style={{ width: startCol * CELL_W }} className="shrink-0" />
                        {colRange.map((pos) => {
                          const ev = evMap.get(pos);
                          const measureStart = pos % cells === 0;
                          const beatStart = pos % score.resolution === 0;
                          const isPlayhead = playing && playhead === pos;
                          const ns = ev ? noteStyle(inst, ev.articulation) : null;
                          return (
                            <div key={pos} style={{ width: CELL_W }} className="shrink-0 px-[2px] h-full">
                              <button
                                onClick={() => onCellClick(inst, pos, false)}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  onCellClick(inst, pos, true);
                                }}
                                title={`${INSTRUMENT_LABELS[inst]} · 小节 ${Math.floor(pos / cells) + 1} 第 ${(pos % cells) + 1} 格${ev ? ` · ${ev.articulation === "accent" ? "重音" : ev.articulation === "flam" ? "flam" : "普通"}` : ""}${ev?.sticking ? ` · ${HAND_LABEL[ev.sticking]}` : ""}`}
                                className={`w-full h-full rounded-md border flex items-center justify-center transition-all duration-75
                                  ${measureStart ? "border-l-2 border-l-zinc-500" : ""}
                                  ${isPlayhead
                                    ? "bg-violet-500/50 border-violet-300 ring-2 ring-violet-400/70 shadow-[0_0_12px_rgba(167,139,250,0.8)] scale-[1.06] z-10"
                                    : ev
                                      ? "bg-zinc-800 border-zinc-600 shadow-[0_2px_4px_rgba(0,0,0,0.5)] hover:border-violet-400 hover:shadow-[0_2px_8px_rgba(167,139,250,0.4)]"
                                      : beatStart
                                        ? "bg-zinc-950 border-zinc-700/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)] hover:bg-violet-500/15 hover:border-violet-500/60"
                                        : "bg-zinc-950/70 border-zinc-800/70 shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)] hover:bg-violet-500/15 hover:border-violet-500/60"}`}
                              >
                                {ev && ns && <span className={`${ns.cls} drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] leading-none`}>{ns.glyph}</span>}
                              </button>
                            </div>
                          );
                        })}
                        <div style={{ width: Math.max(0, (total - endCol) * CELL_W) }} className="shrink-0" />
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-500">
                <span><b className="text-zinc-300">左键</b> 放置/循环力度</span>
                <span><b className="text-zinc-300">右键</b> 删除</span>
                <span>● 普通 <span className="text-amber-300">●</span> 重音 <span className="text-pink-400">◍</span> flam <span className="text-amber-400">✕</span> Crash <span className="text-sky-300">◎</span> Ride <span className="text-teal-300">⊙</span> 开镲</span>
                <span>
                  手法行：<b className="text-amber-300">R</b> 右手 <b className="text-sky-300">L</b> 左手 <b className="text-violet-300">B</b> 双手
                  {handMap.size === 0 && <span className="text-zinc-600">（本谱无手法数据）</span>}
                </span>
                {playing && <span className="text-violet-400">播放中已锁定编辑</span>}
              </div>
            </>
          )}
        </Card>

        {/* 第二行：最近打开 + 课程选择 */}
        <div className="grid grid-cols-2 gap-4">
          <Card title="最近打开">
            {recents.length === 0 ? (
              <p className="text-xs text-zinc-600">暂无记录（上限 10 条）</p>
            ) : (
              <ul className="space-y-1 max-h-40 overflow-y-auto pr-1">
                {recents.map((r) => (
                  <li key={r.id} className="flex items-center gap-2 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1.5">
                    <span className="flex-1 min-w-0 text-xs truncate">
                      <span className={r.kind === "course" ? "text-sky-300" : "text-violet-300"}>{r.kind === "course" ? "课程" : "鼓谱"}</span>
                      <span className="text-zinc-300"> · {r.title}</span>
                    </span>
                    <button
                      onClick={async () => {
                        if (r.kind === "score" && r.scoreId) {
                          try {
                            await scoreLoad(r.scoreId);
                          } catch {
                            setDelConfirm({ id: r.id, stale: true });
                            return;
                          }
                          loadSavedScore(r.scoreId);
                          return;
                        }
                        if (r.query) {
                          setQueryText(r.query);
                          courseRef.current = r.courseRef ?? null;
                          scoreParse(r.query)
                            .then((s) => {
                              const p = s as DrumScore;
                              p.title = r.title;
                              stopPlayback();
                              setScore(p);
                            })
                            .catch(fail);
                        }
                      }}
                      className="text-[11px] px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 shrink-0"
                    >
                      载入
                    </button>
                    <button
                      onClick={() => setDelConfirm({ id: r.id, stale: false })}
                      className="text-zinc-600 hover:text-red-400 px-1.5 shrink-0"
                      title="删除该记录"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="载入鼓谱">
            <div className="flex items-center gap-1.5 mb-2">
              {([["course", "课程"], ["library", "鼓谱库"]] as const).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => { setLoadTab(k); refreshSaved(); }}
                  className={`px-3 py-1 rounded-lg text-xs border ${
                    loadTab === k ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600"
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="flex-1" />
              {loadTab === "library" && (
                <button onClick={importMidi} disabled={opBusy} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs">
                  导入 MIDI
                </button>
              )}
              <button
                onClick={() => loadSelection().catch(fail)}
                disabled={opBusy || !(loadTab === "course" ? selSection || selItem : selLib)}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white"
              >
                载入到编辑器
              </button>
            </div>

            <div className="flex items-center gap-1 text-[11px] text-zinc-500 mb-1.5 flex-wrap">
              {browserCrumbs().map((c, i, arr) => (
                <span key={i} className="flex items-center gap-1">
                  {i > 0 && <span className="text-zinc-700">/</span>}
                  {i < arr.length - 1 && c.go ? (
                    <button onClick={c.go} className="hover:text-violet-300">{c.label}</button>
                  ) : (
                    <span className="text-zinc-300">{c.label}</span>
                  )}
                </span>
              ))}
            </div>

            <ul className="space-y-1 max-h-52 overflow-y-auto pr-1">
              {browserRows().map((r) => (
                <li key={r.key}>
                  <button
                    onClick={r.onClick}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-2 ${
                      r.selected ? "border-violet-500 bg-violet-500/10 text-violet-300" : "border-zinc-800 bg-zinc-950 hover:border-zinc-600 text-zinc-300"
                    }`}
                  >
                    <span className="shrink-0">{r.dir ? "📁" : "📄"}</span>
                    <span className="truncate">{r.label}</span>
                    {r.sub && <span className="ml-auto shrink-0 text-[10px] text-zinc-600">{r.sub}</span>}
                  </button>
                </li>
              ))}
              {browserRows().length === 0 && (
                <li className="text-xs text-zinc-600">{loadTab === "library" ? "此文件夹为空" : "暂无内容"}</li>
              )}
            </ul>
          </Card>
        </div>
      </div>

      {/* 底部工具栏 */}
      <div className="fixed bottom-0 left-52 right-0 z-30 bg-zinc-900/95 backdrop-blur border-t border-zinc-800 px-6 py-2.5 grid grid-cols-[1fr_auto_1fr] items-center">
        <div />
        <div className="flex items-center gap-2">
        <div className="flex items-center gap-1 mr-1 text-[11px] text-zinc-500">
          <span>小节</span>
          <input
            ref={posMRef}
            type="number"
            min={1}
            value={posM}
            onChange={(e) => {
              posDirtyRef.current = true;
              setPosM(Math.max(1, +e.target.value || 1));
            }}
            onBlur={() => {
              if (posDirtyRef.current) {
                posDirtyRef.current = false;
                commitPos();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                posDirtyRef.current = false;
                commitPos();
              }
            }}
            className="w-14 bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 text-xs text-center text-zinc-200"
            title="当前/起播小节（回车或失焦跳转）"
          />
          <span>细分</span>
          <input
            ref={posCRef}
            type="number"
            min={1}
            value={posC}
            onChange={(e) => {
              posDirtyRef.current = true;
              setPosC(Math.max(1, +e.target.value || 1));
            }}
            onBlur={() => {
              if (posDirtyRef.current) {
                posDirtyRef.current = false;
                commitPos();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                posDirtyRef.current = false;
                commitPos();
              }
            }}
            className="w-14 bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 text-xs text-center text-zinc-200"
            title="当前/起播细分格（回车或失焦跳转）"
          />
        </div>
        <button
          onClick={playFromStart}
          disabled={playBusy}
          className="h-11 px-3 rounded-lg text-sm font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:opacity-50"
          title="从第 1 小节第 1 细分开始播放"
        >
          ⏮ 从头
        </button>
        <button
          onClick={togglePlay}
          disabled={playBusy}
          className={`h-11 px-6 rounded-lg font-semibold text-sm disabled:opacity-50 ${playing ? "bg-red-600 hover:bg-red-500 text-white" : "bg-violet-600 hover:bg-violet-500 text-white"}`}
          title={playing ? "暂停" : "从暂停处继续播放"}
        >
          {playBusy ? "…" : playing ? "Ⅱ 暂停" : "▶ 继续"}
        </button>

        <span className="relative">
          <button onClick={() => setPop(pop === "tempo" ? null : "tempo")} className={toolBtn(pop === "tempo", false)} title="速度">♩</button>
          <Popover open={pop === "tempo"} onClose={() => setPop(null)} width={340}>
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <span className="text-2xl font-bold tabular-nums text-violet-300 w-16 text-center">{Math.round((playing && liveTempo !== null ? liveTempo : score.tempo) * 100) / 100}</span>
                <input type="range" min={30} max={300} step={0.01} value={score.tempo} onChange={(e) => { const v = +e.target.value; setScore({ ...score, tempo: v }); setLiveTempo(v); }} className="flex-1 accent-violet-500" />
              </div>
              <div className="flex items-center gap-2">
                <input type="number" step={0.01} min={30} max={300} value={Math.round(score.tempo * 100) / 100} onChange={(e) => { const v = +e.target.value; setScore({ ...score, tempo: v }); setLiveTempo(v); }} className="w-20 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                {[60, 80, 100, 120, 160].map((p) => (
                  <button key={p} onClick={() => setScore({ ...score, tempo: p })} className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-400">{p}</button>
                ))}
              </div>
              <div className="flex items-center gap-4 pt-1 border-t border-zinc-800">
                <Switch checked={looping} onChange={setLooping} label="循环播放" />
                <Switch checked={metroOverlay} onChange={setMetroOverlay} label="节拍器叠加" />
                {playing && liveTempo !== null && Math.abs(liveTempo - score.tempo) > 0.01 && (
                  <span className="text-[10px] text-violet-300">程序变速中</span>
                )}
              </div>
            </div>
          </Popover>
        </span>

        <span className="relative">
          <button onClick={() => setPop(pop === "measures" ? null : "measures")} className={toolBtn(pop === "measures", false)} title="小节">§</button>
          <Popover open={pop === "measures"} onClose={() => setPop(null)} width={360}>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <label className="text-xs text-zinc-500">小节数</label>
                <input type="number" min={1} max={maxMeasures} value={score.measures} onChange={(e) => setScore({ ...score, measures: Math.max(1, Math.min(maxMeasures, +e.target.value)) })} className="w-20 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                <span className="text-[10px] text-zinc-600">/ {maxMeasures}</span>
                <button onClick={() => setLongMode(!longMode)} className={`ml-auto px-2.5 py-1 rounded-lg text-[11px] border ${longMode ? "border-violet-500 bg-violet-500/15 text-violet-300" : "border-zinc-700 bg-zinc-950 text-zinc-400"}`}>
                  超长模式
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input type="number" min={1} max={64} value={measureDelta} onChange={(e) => setMeasureDelta(Math.max(1, Math.min(64, +e.target.value || 1)))} className="w-16 bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                <button onClick={() => addMeasures(measureDelta)} className="px-3 py-1.5 rounded-lg bg-emerald-700/70 hover:bg-emerald-600 text-xs text-white">＋ 增加小节</button>
                <button onClick={() => removeMeasures(measureDelta)} className="px-3 py-1.5 rounded-lg bg-red-900/50 hover:bg-red-800 text-xs text-red-200">− 删除小节</button>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-zinc-500">细分</label>
                <select value={score.resolution * 4} onChange={(e) => changeResolution(+e.target.value / 4)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
                  <option value={8}>8（八分）</option>
                  <option value={16}>16（十六分）</option>
                  <option value={24}>24（三连音）</option>
                  <option value={32}>32（三十二分）</option>
                  <option value={64}>64（六十四分）</option>
                  <option value={128}>128（一百二十八分）</option>
                </select>
                <span className="text-xs text-zinc-600 ml-auto">拍号 {score.timeSignature.join("/")}</span>
              </div>
            </div>
          </Popover>
        </span>

        <span className="relative">
          <button onClick={() => setPop(pop === "adv" ? null : "adv")} className={toolBtn(pop === "adv", advActive)} title="高级：AB / 变速 / 静音位移">⚙</button>
          <Popover open={pop === "adv"} onClose={() => setPop(null)} width={760}>
            <div className="flex gap-1 border-b border-zinc-800 mb-3">
              {([["ab", "AB 循环"], ["prog", "自动变速"], ["mute", "间歇静音 / 位移"]] as const).map(([k, label]) => (
                <button key={k} onClick={() => setAdvTab(k)} className={`px-3 py-1.5 text-xs border-b-2 -mb-px ${advTab === k ? "border-violet-400 text-violet-300" : "border-transparent text-zinc-500 hover:text-zinc-300"}`}>
                  {label}
                </button>
              ))}
            </div>
            {advTab === "ab" && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs text-zinc-500 flex items-center gap-1">A
                  <input type="number" min={1} max={score.measures} value={abAM} onChange={(e) => setAbAM(Math.min(score.measures, Math.max(1, +e.target.value)))} className="bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 w-16" />小节
                  <input type="number" min={1} max={cells} value={abAC} onChange={(e) => setAbAC(Math.min(cells, Math.max(1, +e.target.value)))} className="bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 w-16" />格
                </label>
                <label className="text-xs text-zinc-500 flex items-center gap-1">B
                  <input type="number" min={1} max={score.measures} value={abBM} onChange={(e) => setAbBM(Math.min(score.measures, Math.max(1, +e.target.value)))} className="bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 w-16" />小节
                  <input type="number" min={1} max={cells} value={abBC} onChange={(e) => setAbBC(Math.min(cells, Math.max(1, +e.target.value)))} className="bg-zinc-950 border border-zinc-700 rounded-lg px-1.5 py-1 w-16" />格
                </label>
                <button onClick={() => { if (playhead >= 0) { setAbAM(Math.floor(playhead / cells) + 1); setAbAC((playhead % cells) + 1); } }} className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs" title="用播放位置设 A">⌖A</button>
                <button onClick={() => { if (playhead >= 0) { setAbBM(Math.floor(playhead / cells) + 1); setAbBC((playhead % cells) + 1); } }} className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs" title="用播放位置设 B">⌖B</button>
                <Switch checked={abOn} onChange={setAbOn} disabled={abBTick <= abATick} label="启用 AB 循环" />
                <button onClick={() => { setAbOn(false); setAbAM(1); setAbAC(1); setAbBM(1); setAbBC(2); }} className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">清除</button>
              </div>
            )}
            {advTab === "prog" && <TempoProgramCard stack value={scoreProgram} onChange={setScoreProgram} />}
            {advTab === "mute" && (
              <div className="grid grid-cols-3 gap-4">
                <label className="text-xs text-zinc-500">间歇静音·发声小节
                  <input type="number" min={0} max={32} value={scMuteOn} onChange={(e) => setScMuteOn(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                </label>
                <label className="text-xs text-zinc-500">静音小节
                  <input type="number" min={0} max={32} value={scMuteOff} onChange={(e) => setScMuteOff(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                </label>
                <label className="text-xs text-zinc-500">叠加节拍器位移（细分）
                  <input type="number" min={0} max={48} value={scDisp} onChange={(e) => setScDisp(Math.max(0, +e.target.value))} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
                </label>
                <p className="col-span-3 text-[11px] text-zinc-600">静音小节&gt;0 启用间歇静音（静音期鼓声消失、叠加节拍器保留）；位移=叠加点击后移 N 细分。</p>
              </div>
            )}
          </Popover>
        </span>

        <span className="relative">
          <button onClick={() => setPop(pop === "audio" ? null : "audio")} className={toolBtn(pop === "audio", useAudio && !!audioPath)} title="伴奏音频">♫</button>
          <Popover open={pop === "audio"} onClose={() => setPop(null)} width={400}>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Switch checked={useAudio} onChange={setUseAudio} label="伴奏同步播放" />
                <button onClick={pickAudio} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs">选择音频…</button>
                <button onClick={() => { stopPlayback(); setAudioPath(null); setUseAudio(false); setAudioOffset(0); }} disabled={!audioPath} className="px-3 py-1.5 rounded-lg bg-red-900/50 hover:bg-red-800 disabled:opacity-40 text-xs text-red-200">✕ 清除</button>
              </div>
              <div className="text-xs text-zinc-500 truncate">{audioPath?.replace(/^.*[\\/]/, "") ?? "未选择"}</div>
              <div className="flex items-center gap-3">
                <label className="text-xs text-zinc-500 flex items-center gap-1.5">偏移(秒)
                  <input type="number" step={0.1} value={audioOffset} onChange={(e) => setAudioOffset(+e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 w-20" />
                </label>
                <label className="text-xs text-zinc-500 flex items-center gap-1.5 flex-1">音量
                  <input type="range" min={0} max={1} step={0.02} value={audioGain} onChange={(e) => { const v = +e.target.value; setAudioGain(v); audioSetAccompGain(v).catch(() => {}); }} className="flex-1 accent-violet-500" />
                </label>
              </div>
              <button onClick={autoSync} disabled={!audioPath || syncBusy || playing} className="px-3 py-1.5 rounded-lg bg-sky-700/80 hover:bg-sky-600 disabled:opacity-40 text-xs text-white">
                {syncBusy ? "识别中…" : "⌖ 自动识别同步点"}
              </button>
            </div>
          </Popover>
        </span>

        <span className="relative">
          <button onClick={() => setPop(pop === "save" ? null : "save")} className={toolBtn(pop === "save", false)} title="保存与导入导出">💾</button>
          <Popover open={pop === "save"} onClose={() => setPop(null)} width={420}>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <button onClick={() => setSaveOpen(true)} disabled={opBusy || playBusy} className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs text-white">保存鼓谱…</button>
                <span className="text-[11px] text-zinc-600">当前：{score.title}</span>
              </div>
              <div>
                <div className="text-[11px] text-zinc-500 mb-1">scoreQuery 导入 / 导出</div>
                <textarea value={queryText} onChange={(e) => setQueryText(e.target.value)} rows={3} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 text-[11px] font-mono resize-y" />
                <div className="flex gap-2 mt-1.5">
                  <button onClick={parseQuery} disabled={opBusy} className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-xs">解析为 DrumScore</button>
                  <button onClick={exportQuery} disabled={opBusy} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs">导出并复制</button>
                </div>
              </div>
            </div>
          </Popover>
        </span>

        </div>
        <div className="flex justify-end">
          <span className="text-[11px] text-zinc-600">{saved.length} 份已保存 · {recents.length} 条最近</span>
        </div>
      </div>

      {conflict && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-5 w-[420px]">
            <h2 className="text-sm font-semibold mb-2">同名鼓谱已存在</h2>
            <p className="text-xs text-zinc-400 mb-4">「{conflict.name}」已存在于鼓谱库。覆盖将替换该鼓谱内容；或返回重新命名。</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => setConflict(null)} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">取消</button>
              <button onClick={() => { setConflict(null); setSaveOpen(true); }} className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm">返回命名</button>
              <button
                onClick={() => {
                  const c = conflict;
                  setConflict(null);
                  doSave(c.name, c.id).catch(fail);
                }}
                className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-sm text-white"
              >
                覆盖
              </button>
            </div>
          </div>
        </div>
      )}
      {saveOpen && (
        <PromptDialog
          title="保存鼓谱"
          initial={score.title}
          submitLabel="保存"
          onSubmit={async (name) => {
            await requestSave(name);
          }}
          secondary={{ label: "保存为新副本", onSubmit: requestSaveCopy }}
          onClose={() => setSaveOpen(false)}
        />
      )}
      {delConfirm && (
        <ConfirmDialog
          title="删除最近记录"
          message={
            delConfirm.stale
              ? "该记录对应的鼓谱已删除，是否删除这条最近记录？"
              : "删除这条最近打开记录？（不会删除鼓谱本体）"
          }
          onConfirm={async () => {
            await recentScoreDelete(delConfirm.id).catch(() => {});
            refreshSaved();
          }}
          onClose={() => setDelConfirm(null)}
        />
      )}
      {toast && <div className="fixed bottom-20 left-1/2 -translate-x-1/2 bg-zinc-800 border border-zinc-600 text-sm px-5 py-2.5 rounded-xl shadow-xl z-50">{toast}</div>}
    </>
  );
}
