import { useEffect, useMemo, useRef, useState } from "react";
import { DrumEvent, DrumScore, HAND_GLYPH, HAND_LABEL, Hand, Instrument, cellsPerMeasure, handMapOf } from "../lib/types";

/** percussion staff positions: 0 = top line, +1 per half-step down; negative = above staff */
const STAFF_POS: Record<Instrument, number> = {
  crash: -2,
  splash: -3,
  ride: -1,
  ride_bell: -1,
  hi_hat_open: 0,
  hi_hat_closed: 0,
  hi_hat_pedal: 8,
  tom1: 2,
  tom2: 3,
  tom3: 5,
  tom4: 6,
  snare: 4,
  kick: 9,
  cowbell: 7,
};

const X_HEAD: Set<Instrument> = new Set(["crash", "splash", "ride", "ride_bell", "hi_hat_closed", "hi_hat_pedal"]);

const HAND_FILL: Record<Hand, string> = {
  left: "#7dd3fc",
  right: "#fcd34d",
  both: "#c4b5fd",
  unspecified: "#52525b",
};

const COL_W = 15;
const LINE_GAP = 10;
const TOP_Y = 26;
const SYS_H = 96;
const LEFT_MARGIN = 64;

function staffY(pos: number): number {
  return TOP_Y + pos * (LINE_GAP / 2);
}

function NoteHead({ inst, art, x, y }: { inst: Instrument; art: string; x: number; y: number }) {
  const accent = art === "accent";
  const flam = art === "flam";
  const open = inst === "hi_hat_open";
  const color = accent ? "#fbbf24" : flam ? "#f472b6" : "#e4e4e7";
  if (X_HEAD.has(inst)) {
    return (
      <g stroke={color} strokeWidth={1.6}>
        <line x1={x - 4} y1={y - 4} x2={x + 4} y2={y + 4} />
        <line x1={x - 4} y1={y + 4} x2={x + 4} y2={y - 4} />
        {inst === "ride_bell" && <circle cx={x} cy={y} r={2} fill={color} stroke="none" />}
      </g>
    );
  }
  if (open) {
    return <circle cx={x} cy={y} r={4} fill="none" stroke={color} strokeWidth={1.6} />;
  }
  return (
    <g>
      <ellipse cx={x} cy={y} rx={4.4} ry={3.4} fill={color} transform={`rotate(-18 ${x} ${y})`} />
      {flam && <ellipse cx={x - 7} cy={y - 6} rx={2.6} ry={2} fill="#f472b6" transform={`rotate(-18 ${x - 7} ${y - 6})`} />}
    </g>
  );
}

function flagsFor(gapCells: number, resolution: number): number {
  if (gapCells <= 0) return 4;
  // 0 = quarter, 1 = 8th, 2 = 16th, 3 = 32nd, 4 = 64th+
  const f = Math.round(Math.log2(resolution / gapCells));
  return Math.max(0, Math.min(4, f));
}

export default function StaffNotation({
  score,
  playhead,
  onSeek,
  measuresPerLine = 4,
  maxHeight = "62vh",
}: {
  score: DrumScore;
  playhead: number;
  onSeek?: (pos: number) => void;
  measuresPerLine?: number;
  maxHeight?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const sysRefs = useRef<(HTMLDivElement | null)[]>([]);
  const cells = cellsPerMeasure(score);
  // measure width is fixed at the 16th-note baseline (4 cells per beat) regardless
  // of subdivision; cells are laid out proportionally inside it
  const beatsPerMeasure = Math.max(1, Math.round((score.timeSignature[0] * 4) / Math.max(1, score.timeSignature[1])));
  const measureW = beatsPerMeasure * 4 * COL_W;
  const cw = measureW / Math.max(1, cells);
  const handMap = useMemo(() => handMapOf(score), [score]);
  const currentHand = playhead >= 0 ? handMap.get(playhead) : undefined;
  const [follow, setFollow] = useState(true);
  const wasPlaying = useRef(playhead >= 0);

  // re-enable follow when a new playback starts
  if (playhead >= 0 && !wasPlaying.current) {
    wasPlaying.current = true;
    if (!follow) setFollow(true);
  }
  if (playhead < 0) wasPlaying.current = false;

  const systems = useMemo(() => {
    const out: number[][] = [];
    for (let m = 0; m < score.measures; m += measuresPerLine) {
      const row: number[] = [];
      for (let i = m; i < Math.min(score.measures, m + measuresPerLine); i++) row.push(i);
      out.push(row);
    }
    return out;
  }, [score.measures, measuresPerLine]);

  // keep the playing measure in view; only scroll when it leaves the viewport,
  // and never fight the user: any wheel/scroll gesture suspends follow until next play
  useEffect(() => {
    if (playhead < 0 || !follow) return;
    const measure = Math.floor(playhead / cells);
    const sysIdx = Math.floor(measure / measuresPerLine);
    const el = wrapRef.current;
    const sys = sysRefs.current[sysIdx];
    if (!el || !sys) return;

    const viewTop = el.scrollTop;
    const viewBottom = viewTop + el.clientHeight;
    const sysTop = sys.offsetTop;
    const sysBottom = sysTop + sys.clientHeight;
    const vMargin = 24;
    let top: number | null = null;
    if (sysTop < viewTop + vMargin || sysBottom > viewBottom - vMargin) {
      // center, but guarantee at least ~70% of the NEXT system stays visible below
      // so the playing line is never the last line in the viewport
      const sysH = sys.clientHeight;
      const desired = sysTop - el.clientHeight / 2 + sysH / 2;
      const lo = Math.max(0, sysBottom + sysH * 0.7 - el.clientHeight); // show next line below
      const hi = Math.max(0, sysTop - 8); // keep current line top visible
      top = lo > hi ? hi : Math.min(Math.max(desired, lo), hi);
    }

    const xInSys = LEFT_MARGIN + (playhead - sysIdx * measuresPerLine * cells) * cw;
    const viewLeft = el.scrollLeft;
    const viewRight = viewLeft + el.clientWidth;
    let left: number | null = null;
    if (el.scrollWidth > el.clientWidth && (xInSys < viewLeft + 80 || xInSys > viewRight - 80)) {
      left = Math.max(0, xInSys - el.clientWidth / 2);
    }
    if (top !== null || left !== null) {
      el.scrollTo({ left: left ?? viewLeft, top: top ?? viewTop, behavior: "auto" });
    }
  }, [playhead, cells, measuresPerLine, follow]);

  const width = LEFT_MARGIN + measuresPerLine * measureW + 16;

  return (
    <div className="relative">
      {playhead >= 0 && (
        <div className="absolute top-2 right-2 z-10 flex items-center gap-2">
          {currentHand && (
            <span className="px-2.5 py-1 rounded-lg text-[11px] border shadow bg-zinc-900/90 border-zinc-700 text-zinc-300">
              当前 <b style={{ color: HAND_FILL[currentHand] }}>{HAND_GLYPH[currentHand]}</b> {HAND_LABEL[currentHand]}
            </span>
          )}
          <button
            onClick={() => setFollow((f) => !f)}
            className={`px-2.5 py-1 rounded-lg text-[11px] border shadow ${
              follow ? "bg-violet-600/80 border-violet-400 text-white" : "bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200"
            }`}
            title="播放时自动跟随演奏位置；手动滚轮滚动会暂停跟随，下次播放恢复"
          >
            {follow ? "▣ 跟随播放" : "▢ 跟随已暂停（点击恢复）"}
          </button>
        </div>
      )}
      <div
        ref={wrapRef}
        onWheel={() => follow && setFollow(false)}
        className="overflow-auto bg-zinc-950 border border-zinc-800 rounded-xl"
        style={{ maxHeight }}
      >
      {systems.map((row, si) => {
        const startMeasure = row[0];
        const startCell = startMeasure * cells;
        const endCell = (row[row.length - 1] + 1) * cells;
        const drawnHand = new Set<number>();
        return (
          <div
            key={si}
            ref={(el) => { sysRefs.current[si] = el; }}
            style={{ width, position: "relative" }}
          >
            <svg width={width} height={SYS_H} className="block">
              {/* staff lines */}
              {Array.from({ length: 5 }, (_, l) => (
                <line key={l} x1={8} y1={TOP_Y + l * LINE_GAP} x2={width - 8} y2={TOP_Y + l * LINE_GAP} stroke="#71717a" strokeWidth={1} />
              ))}
              {/* percussion clef */}
              <rect x={14} y={TOP_Y + 6} width={4} height={LINE_GAP * 2.6} fill="#a1a1aa" />
              <rect x={22} y={TOP_Y + 6} width={4} height={LINE_GAP * 2.6} fill="#a1a1aa" />
              {si === 0 && (
                <>
                  <text x={38} y={TOP_Y + LINE_GAP} fill="#e4e4e7" fontSize={14} fontWeight={700} textAnchor="middle">{score.timeSignature[0]}</text>
                  <text x={38} y={TOP_Y + LINE_GAP * 3} fill="#e4e4e7" fontSize={14} fontWeight={700} textAnchor="middle">{score.timeSignature[1]}</text>
                </>
              )}
              {/* barlines + numbers */}
              {row.map((m, i) => (
                <g key={m}>
                  <line x1={LEFT_MARGIN + i * measureW} y1={TOP_Y} x2={LEFT_MARGIN + i * measureW} y2={TOP_Y + 4 * LINE_GAP} stroke="#52525b" strokeWidth={1} />
                  <text x={LEFT_MARGIN + i * measureW + 4} y={TOP_Y - 6} fill="#71717a" fontSize={9}>{m + 1}</text>
                </g>
              ))}
              <line x1={LEFT_MARGIN + row.length * measureW} y1={TOP_Y} x2={LEFT_MARGIN + row.length * measureW} y2={TOP_Y + 4 * LINE_GAP} stroke="#a1a1aa" strokeWidth={1.5} />
              {/* notes */}
              {score.tracks.map((track) => {
                const pos0 = STAFF_POS[track.instrument];
                const evs = track.events.filter((e) => e.position >= startCell && e.position < endCell).sort((a, b) => a.position - b.position);
                return evs.map((ev: DrumEvent, idx: number) => {
                  const x = LEFT_MARGIN + (ev.position - startCell) * cw + cw / 2;
                  const y = staffY(pos0);
                  const next = evs[idx + 1];
                  const gap = next ? next.position - ev.position : cells;
                  const flags = flagsFor(gap, score.resolution);
                  const stemH = pos0 <= 4 ? -24 : 24;
                  const handY = y + (pos0 <= 4 ? 15 : -9);
                  const atHead = playhead >= 0 && ev.position === playhead;
                  const hand = handMap.get(ev.position);
                  const showHand = !!hand && hand !== "unspecified" && !drawnHand.has(ev.position);
                  if (showHand) drawnHand.add(ev.position);
                  const color = ev.articulation === "accent" ? "#fbbf24" : "#e4e4e7";
                  return (
                    <g key={`${track.instrument}-${ev.position}`} className={onSeek ? "cursor-pointer" : undefined} onClick={() => onSeek?.(ev.position)}>
                      <line x1={x + 4.5} y1={y} x2={x + 4.5} y2={y + stemH} stroke={color} strokeWidth={1.3} />
                      {Array.from({ length: flags }, (_, f) => (
                        <path
                          key={f}
                          d={stemH < 0
                            ? `M ${x + 4.5} ${y + stemH + f * 5} q 7 3 6 9`
                            : `M ${x + 4.5} ${y + stemH - f * 5} q 7 -3 6 -9`}
                          fill="none"
                          stroke={color}
                          strokeWidth={1.3}
                        />
                      ))}
                      <NoteHead inst={track.instrument} art={ev.articulation} x={x} y={y} />
                      {ev.articulation === "accent" && <path d={`M ${x - 5} ${y - 11} l 5 4 l 5 -4`} fill="none" stroke="#fbbf24" strokeWidth={1.6} />}
                      {showHand && hand && (
                        <g>
                          {atHead && <circle cx={x} cy={handY - 3.5} r={7} fill="#18181b" stroke={HAND_FILL[hand]} strokeWidth={1.2} />}
                          <text x={x} y={handY} fill={HAND_FILL[hand]} fontSize={atHead ? 11 : 9.5} fontWeight={atHead ? 700 : 600} textAnchor="middle">
                            {HAND_GLYPH[hand]}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                });
              })}
              {/* playhead cursor */}
              {playhead >= startCell && playhead < endCell && (
                <line
                  x1={LEFT_MARGIN + (playhead - startCell) * cw}
                  y1={TOP_Y - 12}
                  x2={LEFT_MARGIN + (playhead - startCell) * cw}
                  y2={TOP_Y + 4 * LINE_GAP + 12}
                  stroke="#a78bfa"
                  strokeWidth={2.5}
                  opacity={0.95}
                />
              )}
            </svg>
          </div>
        );
      })}
      </div>
    </div>
  );
}

export const STAFF_LEGEND =
  "谱位：✕ 镲片/踩镲（开镲=○）· 椭圆 军鼓/通鼓/底鼓 · ＞ 重音 · 小音符 flam · L/R/B 手法（橙=右手，蓝=左手，紫=双手；播放头所在音符带圆圈）· 符尾数=时值（0=四分,1=八分,2=十六分,3=三十二分,4=六十四分及以下）";
