export type Instrument =
  | "kick" | "snare" | "hi_hat_closed" | "hi_hat_open" | "hi_hat_pedal"
  | "tom1" | "tom2" | "tom3" | "tom4"
  | "crash" | "ride" | "ride_bell" | "splash" | "cowbell";

export type Articulation = "normal" | "accent" | "flam";
export type Hand = "left" | "right" | "both" | "unspecified";

export interface DrumEvent {
  position: number;
  velocity: number;
  articulation: Articulation;
  sticking?: Hand;
}

export interface DrumTrack {
  instrument: Instrument;
  events: DrumEvent[];
}

export interface DrumScore {
  id?: number;
  title: string;
  tempo: number;
  timeSignature: [number, number];
  measures: number;
  /** ticks per quarter note */
  resolution: number;
  tracks: DrumTrack[];
  metronomeFreq?: number;
}

export interface ScoreMeta {
  id: number;
  title: string;
  source: string;
  courseRef: string | null;
  updatedAt: string;
}

export interface ScorePositionEvent {
  tick: number;
  measure: number;
  beat: number;
  totalTicks: number;
  tempo: number;
}

export type StepKind = "measures" | "seconds";
export type ProgramEnd = "loop" | "hold" | "stop";

export interface TempoStep {
  kind: StepKind;
  value: number;
  delta: number;
  repeat: number;
}

export interface TempoProgram {
  steps: TempoStep[];
  end: ProgramEnd;
  stopAtBpm: number | null;
}

export const INSTRUMENT_LABELS: Record<Instrument, string> = {
  crash: "Crash",
  ride: "Ride",
  ride_bell: "Ride 铃",
  splash: "Splash",
  hi_hat_open: "开镲",
  hi_hat_closed: "踩镲",
  hi_hat_pedal: "镲踏",
  tom1: "高通鼓",
  tom2: "中通鼓",
  tom3: "落地鼓",
  tom4: "通鼓 4",
  cowbell: "牛铃",
  snare: "军鼓",
  kick: "底鼓",
};

/** Display order top→bottom, matches Rust instrument_order */
export const ROW_ORDER: Instrument[] = [
  "crash", "ride", "ride_bell", "splash",
  "hi_hat_open", "hi_hat_closed", "hi_hat_pedal",
  "tom1", "tom2", "tom3", "tom4", "cowbell",
  "snare", "kick",
];

export function cellsPerMeasure(score: DrumScore): number {
  const [n, d] = score.timeSignature;
  return Math.round((n * 4) / d) * score.resolution;
}

export function totalCells(score: DrumScore): number {
  return cellsPerMeasure(score) * score.measures;
}

export const HAND_GLYPH: Record<Hand, string> = { left: "L", right: "R", both: "B", unspecified: "·" };
export const HAND_LABEL: Record<Hand, string> = { left: "左手", right: "右手", both: "双手", unspecified: "未指定" };
export const HAND_CLS: Record<Hand, string> = {
  left: "text-sky-300",
  right: "text-amber-300",
  both: "text-violet-300",
  unspecified: "text-zinc-600",
};

/** One hand per grid position; stickings are shared by every track that has an event at that cell. */
export function handMapOf(score: DrumScore): Map<number, Hand> {
  const map = new Map<number, Hand>();
  for (const track of score.tracks) {
    for (const ev of track.events) {
      if (!ev.sticking) continue;
      const cur = map.get(ev.position);
      if (cur === undefined || (cur === "unspecified" && ev.sticking !== "unspecified")) {
        map.set(ev.position, ev.sticking);
      }
    }
  }
  return map;
}
