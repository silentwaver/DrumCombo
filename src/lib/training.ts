export const PLAN_KINDS: [string, string][] = [
  ["technique", "技术训练"],
  ["song", "歌曲训练"],
  ["mixed", "综合训练"],
  ["custom", "自定义"],
];

export const PLAN_STATUSES: [string, string][] = [
  ["active", "进行中"],
  ["paused", "已暂停"],
  ["done", "已完成"],
  ["archived", "已归档"],
];

export const TASK_STATUSES: [string, string][] = [
  ["pending", "待训练"],
  ["doing", "训练中"],
  ["done", "已完成"],
  ["partial", "部分完成"],
  ["skipped", "已跳过"],
];

const label = (table: [string, string][], key: string) => table.find((x) => x[0] === key)?.[1] ?? key;

export const planKindLabel = (k: string) => label(PLAN_KINDS, k);
export const planStatusLabel = (s: string) => label(PLAN_STATUSES, s);
export const taskStatusLabel = (s: string) => label(TASK_STATUSES, s);

export function planStatusColor(s: string) {
  if (s === "active") return "bg-emerald-500/15 text-emerald-300 border-emerald-500/40";
  if (s === "paused") return "bg-amber-500/15 text-amber-300 border-amber-500/40";
  if (s === "done") return "bg-sky-500/15 text-sky-300 border-sky-500/40";
  return "bg-zinc-700/30 text-zinc-400 border-zinc-600";
}

export function taskStatusColor(s: string) {
  if (s === "done") return "bg-emerald-500/20 text-emerald-300 border-emerald-500/50";
  if (s === "partial") return "bg-sky-500/20 text-sky-300 border-sky-500/50";
  if (s === "doing") return "bg-amber-500/20 text-amber-300 border-amber-500/50";
  if (s === "skipped") return "bg-zinc-700/40 text-zinc-400 border-zinc-600 line-through";
  return "bg-zinc-800 text-zinc-300 border-zinc-600";
}

// ---------------------------------------------------------------- dates

const pad = (n: number) => String(n).padStart(2, "0");

export const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function parseIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export const todayIso = () => isoOf(new Date());

export function addDays(s: string, n: number) {
  const d = parseIso(s);
  d.setDate(d.getDate() + n);
  return isoOf(d);
}

export function addMonths(s: string, n: number) {
  const d = parseIso(s);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return isoOf(d);
}

/** Monday-first week start. */
export function startOfWeek(s: string) {
  const d = parseIso(s);
  return addDays(s, -((d.getDay() + 6) % 7));
}

export function weekDays(anchor: string) {
  const mon = startOfWeek(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}

/** 6x7 grid covering the anchor month, Monday-first. */
export function monthGrid(anchor: string) {
  const first = `${anchor.slice(0, 7)}-01`;
  const start = startOfWeek(first);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  return { cells, from: cells[0], to: cells[cells.length - 1], month: first.slice(0, 7) };
}

export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

export function fmtDay(s: string) {
  const d = parseIso(s);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function fmtDateTime(s: string | null) {
  if (!s) return "—";
  return s.slice(0, 16).replace("T", " ");
}
