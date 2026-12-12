import { invoke } from "@tauri-apps/api/core";
import { convertFileSrc } from "@tauri-apps/api/core";

export interface AppError {
  code: string;
  message: string;
}

export async function cmd<T>(name: string, args?: Record<string, unknown> | object): Promise<T> {
  return await invoke<T>(name, args as Record<string, unknown> | undefined);
}

export const getSetting = (key: string) =>
  cmd<string | null>("get_setting", { key });
export const setSetting = (key: string, value: string) =>
  cmd<void>("set_setting", { key, value });
export const loadCourseCatalog = () => cmd<unknown>("load_course_catalog");
export const appInfo = () => cmd<{ name: string; version: string; phase: string }>("app_info");

export async function assetUrl(rel: string): Promise<string> {
  const p = await cmd<string>("asset_path", { rel });
  return convertFileSrc(p);
}

export type MetroMode = "electronic" | "timer_sample" | "voice_man" | "voice_woman";

export interface MetroConfig {
  bpm: number;
  beats: number;
  subdivision: number;
  accentFirst: boolean;
  mode: MetroMode;
  tickSubdivisions: boolean;
  displacement?: number;
  muteOnMeasures?: number;
  muteOffMeasures?: number;
}

export interface AudioStatus {
  available: boolean;
  device: string | null;
  sampleRate: number | null;
  samples: string[];
  error: string | null;
}

export interface BeatEvent {
  beat: number;
  tick: number;
  bpm: number;
}

export const audioStatus = () => cmd<AudioStatus>("audio_status");
export const audioSetGain = (gain: number) => cmd<void>("audio_set_gain", { gain });
export const audioGetGain = () => cmd<number>("audio_get_gain");
export const audioTrigger = (name: string, gain?: number) =>
  cmd<void>("audio_trigger", { name, gain: gain ?? null });
export const metroStart = (config: MetroConfig) => cmd<void>("metro_start", { config });
export const metroStop = () => cmd<void>("metro_stop");
export const metroSetBpm = (bpm: number) => cmd<void>("metro_set_bpm", { bpm });
export const metroUpdate = (config: MetroConfig) => cmd<void>("metro_update", { config });
export const metroSetProgram = (program: unknown | null) => cmd<void>("metro_set_program", { program });
export const scoreSetProgram = (program: unknown | null) => cmd<void>("score_set_program", { program });
export const scoreSetAb = (a: number | null, b: number | null, enabled: boolean) =>
  cmd<void>("score_set_ab", { a, b, enabled });
export const scoreSetTraining = (muteOn: number, muteOff: number, displacement: number) =>
  cmd<void>("score_set_training", { muteOn, muteOff, displacement });

export interface TempoTask { id: number; name: string; program: unknown; updatedAt: string }
export const tempoTaskList = () => cmd<TempoTask[]>("tempo_task_list");
export const tempoTaskSave = (id: number | null, name: string, program: unknown) =>
  cmd<number>("tempo_task_save", { id, name, program });
export const tempoTaskRename = (id: number, name: string) => cmd<void>("tempo_task_rename", { id, name });
export const tempoTaskDelete = (id: number) => cmd<void>("tempo_task_delete", { id });

export const scoreParse = (query: string) => cmd<unknown>("score_parse", { query });
export const scoreToQuery = (score: unknown) => cmd<string>("score_to_query", { score });
export const scoreSave = (id: number | null, title: string, score: unknown, courseRef?: string | null) =>
  cmd<number>("score_save", { id, title, score, courseRef: courseRef ?? null });
export const scoreList = () => cmd<unknown[]>("score_list");
export const scoreLoad = (id: number) => cmd<unknown>("score_load", { id });
export const scoreDelete = (id: number) => cmd<void>("score_delete", { id });
export const scorePlay = (
  score: unknown,
  looping: boolean,
  metroOverlay: boolean,
  audio?: { path: string; offset: number; gain: number } | null,
  startTick?: number,
) =>
  cmd<void>("score_play", {
    score,
    looping,
    metroOverlay,
    audioPath: audio?.path ?? null,
    audioOffset: audio?.offset ?? null,
    audioGain: audio?.gain ?? null,
    startTick: startTick ?? null,
  });
export const scoreStop = () => cmd<void>("score_stop");
export const scoreImportMidi = (path: string, resolution?: number) =>
  cmd<unknown>("score_import_midi", { path, resolution: resolution ?? null });
export const practiceUpdate = (
  id: number,
  patch: { kind?: string; detail?: string | null; bpm?: number | null; minutes?: number },
) => cmd<void>("practice_update", { id, ...patch });
export const practiceDelete = (id: number) => cmd<void>("practice_delete", { id });

export interface PracticeEntry {
  id: number;
  kind: string;
  detail: string | null;
  bpm: number | null;
  minutes: number;
  startedAt: string;
}
export interface DailyStat { date: string; minutes: number }
export interface KindStat { kind: string; minutes: number; sessions: number }
export interface PracticeStats {
  totalMinutes: number;
  totalSessions: number;
  byKind: KindStat[];
  dailyLast30: DailyStat[];
}
export interface SectionProgress {
  sectionId: string;
  status: string;
  bestBpm: number | null;
  plays: number;
}

export const practiceLog = (kind: string, detail: string | null, bpm: number | null, minutes: number) =>
  cmd<number>("practice_log", { kind, detail, bpm, minutes });
export const practiceList = (limit = 200) => cmd<PracticeEntry[]>("practice_list", { limit });
export const practiceStats = () => cmd<PracticeStats>("practice_stats");
export const practiceClear = () => cmd<void>("practice_clear");
export const progressSet = (sectionId: string, status: string, bestBpm: number | null) =>
  cmd<void>("progress_set", { sectionId, status, bestBpm });
export const progressList = () => cmd<SectionProgress[]>("progress_list");
export const backupExport = () => cmd<Record<string, unknown>>("backup_export");
export const backupImport = (bundle: Record<string, unknown>) =>
  cmd<Record<string, number>>("backup_import", { bundle });

export interface BeatAnalysis {
  beats: number[];
  downbeats: number[];
  bpm: number | null;
  duration: number;
  frames: number;
}
export interface AnalysisRecord {
  id: number;
  filePath: string;
  createdAt: string;
}

export const analysisRun = (path: string) => cmd<BeatAnalysis>("analysis_run", { path });
export const analysisList = () => cmd<AnalysisRecord[]>("analysis_list");

export interface MidiPortInfo { port: number; name: string }
export interface MidiHit { note: number; velocity: number; time: number }
export interface RecentHit { note: number; label: string; velocity: number; time: number }
export interface CaptureStatus {
  capturing: boolean;
  hitCount: number;
  elapsed: number;
  recent: RecentHit[];
  openPort: string | null;
}
export interface CaptureResult { hits: MidiHit[]; duration: number }

export const midiListInputs = () => cmd<MidiPortInfo[]>("midi_list_inputs");
export const midiOpen = (port: number, thru: boolean) => cmd<void>("midi_open", { port, thru });
export const midiClose = () => cmd<void>("midi_close");
export const midiCaptureStart = () => cmd<void>("midi_capture_start");
export const midiCaptureStop = () => cmd<CaptureResult>("midi_capture_stop");
export const midiCaptureStatus = () => cmd<CaptureStatus>("midi_capture_status");

export interface RecentFile { path: string; kind: string; openedAt: string }

export const fsReadFile = (path: string) => cmd<unknown>("fs_read_file", { path });
export const fsCopyFile = (from: string, to: string) => cmd<void>("fs_copy_file", { from, to });
export const defaultSeparationExportDir = () => cmd<string>("default_separation_export_dir");
export const recentAdd = (path: string, kind: string) => cmd<void>("recent_add", { path, kind });
export const recentList = (kind?: string) => cmd<RecentFile[]>("recent_list", { kind: kind ?? null });

export interface SyncEstimate {
  offsetSec: number;
  detectedBpm: number | null;
  matched: number;
  candidates: number;
  confidence: number;
}
export const analysisSync = (path: string, score: unknown) =>
  cmd<SyncEstimate>("analysis_sync", { path, score });

export interface ModelStatus {
  present: boolean;
  path: string | null;
  inputName: string | null;
  inputShape: number[] | null;
  outputShapes: number[][];
}
export interface SeparationResult {
  drumsPath: string;
  mixPath: string;
  duration: number;
}
export interface TranscribeResult {
  draft: unknown;
  bpm: number | null;
  beats: number;
  onsets: number;
}
export const separationModelImport = (path: string) => cmd<ModelStatus>("separation_model_import", { path });
export const separationModelStatus = () => cmd<ModelStatus>("separation_model_status");
export const separationRun = (path: string, shifts?: number, overlap?: number) =>
  cmd<SeparationResult>("separation_run", { path, shifts: shifts ?? null, overlap: overlap ?? null });
export const transcribeRun = (drumsPath: string, mixPath: string | null, sigma: number, share: number, minGapMs: number, grid: number) =>
  cmd<TranscribeResult>("transcribe_run", { drumsPath, mixPath, sigma, share, minGapMs, grid });

export interface DrumscriptStatus { available: boolean; cmd: string; detail: string }
export interface DrumscriptSeparateResult {
  workDir: string;
  drumsPath: string | null;
  stems: string[];
}
export interface DrumscriptTranscribeResult {
  midiPath: string;
  bpmFinal: number;
  bpmDs: number;
  refBpm: number | null;
  onsets: number;
}
export const drumscriptStatus = () => cmd<DrumscriptStatus>("drumscript_status");
export const drumscriptSeparate = (path: string) => cmd<DrumscriptSeparateResult>("drumscript_separate", { path });
export const drumscriptTranscribe = (drumsPath: string, mixPath: string | null, tempoMode: string, bpmManual?: number, refBpmOverride?: number) =>
  cmd<DrumscriptTranscribeResult>("drumscript_transcribe", { drumsPath, mixPath, tempoMode, bpmManual: bpmManual ?? null, refBpmOverride: refBpmOverride ?? null });

export interface DetattoStatus { available: boolean; cmd: string; detail: string }
export interface DetattoTranscribeResult { midiPath: string; workDir: string; device: string }
export const dettatoStatus = () => cmd<DetattoStatus>("dettato_status");
export const dettatoTranscribe = (drumsPath: string) => cmd<DetattoTranscribeResult>("dettato_transcribe", { drumsPath });
export const fsDeletePath = (path: string) => cmd<void>("fs_delete_path", { path });

export interface CourseCategory { id: number; parentId: number | null; name: string; sort: number }
export interface CourseItem { id: number; categoryId: number; title: string; scoreId: number; scoreTitle: string }
export const courseCatList = () => cmd<CourseCategory[]>("course_cat_list");
export const courseCatCreate = (parentId: number | null, name: string) => cmd<number>("course_cat_create", { parentId, name });
export const courseCatRename = (id: number, name: string) => cmd<void>("course_cat_rename", { id, name });
export const courseCatDelete = (id: number) => cmd<void>("course_cat_delete", { id });
export const courseItemList = () => cmd<CourseItem[]>("course_item_list");
export const courseItemAdd = (categoryId: number, title: string, scoreId: number) =>
  cmd<number>("course_item_add", { categoryId, title, scoreId });
export const courseItemDelete = (id: number) => cmd<void>("course_item_delete", { id });
export const courseItemMove = (id: number, categoryId: number) =>
  cmd<void>("course_item_move", { id, categoryId });
export const courseItemRename = (id: number, title: string) => cmd<void>("course_item_rename", { id, title });

export interface AiChatMeta { id: number; title: string; updatedAt: string }
export interface AiChat { id: number; title: string; messages: { role: string; content: string }[]; updatedAt: string }
export interface AiEndpoint { id: number; name: string; baseUrl: string; apiKey: string; model: string }
export const aiChatList = () => cmd<AiChatMeta[]>("ai_chat_list");
export const aiChatLoad = (id: number) => cmd<AiChat>("ai_chat_load", { id });
export const aiChatSave = (id: number | null, title: string, messages: unknown) =>
  cmd<number>("ai_chat_save", { id, title, messages });
export const aiChatDelete = (id: number) => cmd<void>("ai_chat_delete", { id });

export const audioSetAccompGain = (gain: number) => cmd<void>("audio_set_accomp_gain", { gain });

export interface LibFolder { id: number; parentId: number | null; name: string }
export interface LibItem { id: number; folderId: number | null; title: string; scoreId: number; meta: string }
export interface RecentScore {
  id: number;
  kind: string;
  scoreId: number | null;
  courseRef: string | null;
  title: string;
  query: string | null;
  openedAt: string;
}
export interface ScoreMetaJson {
  category?: string;
  tags?: string;
  source?: string;
  notes?: string;
}

export const libFolderList = () => cmd<LibFolder[]>("lib_folder_list");
export const libFolderCreate = (parentId: number | null, name: string) =>
  cmd<number>("lib_folder_create", { parentId, name });
export const libFolderRename = (id: number, name: string) => cmd<void>("lib_folder_rename", { id, name });
export const libFolderDelete = (id: number) => cmd<void>("lib_folder_delete", { id });
export const libItemList = () => cmd<LibItem[]>("lib_item_list");
export const libItemAdd = (folderId: number | null, title: string, scoreId: number) =>
  cmd<number>("lib_item_add", { folderId, title, scoreId });
export const libItemDelete = (id: number) => cmd<void>("lib_item_delete", { id });
export const libItemMove = (id: number, folderId: number | null) =>
  cmd<void>("lib_item_move", { id, folderId });
export const recentScoreAdd = (
  kind: string,
  scoreId: number | null,
  courseRef: string | null,
  title: string,
  query: string | null,
) => cmd<void>("recent_score_add", { kind, scoreId, courseRef, title, query });
export const recentScoreList = () => cmd<RecentScore[]>("recent_score_list");
export const recentScoreDelete = (id: number) => cmd<void>("recent_score_delete", { id });
export const recentFileDelete = (path: string) => cmd<void>("recent_file_delete", { path });
export const fileExists = (path: string) => cmd<boolean>("file_exists", { path });
export const scoreSetMeta = (id: number, meta: ScoreMetaJson) =>
  cmd<void>("score_set_meta", { id, meta: JSON.stringify(meta) });
export const scoreExportMidi = (id: number | null, score: unknown | null) =>
  cmd<Uint8Array | number[] | ArrayBuffer>("score_export_midi", { id, score });
export const scoreRename = (id: number, title: string) => cmd<void>("score_rename", { id, title });
export const scoreExportMidiToFile = (id: number, dir: string) =>
  cmd<string>("score_export_midi_to_file", { id, dir });
export const defaultMidiExportDir = () => cmd<string>("default_midi_export_dir");

export type RepoScope =
  | "all"
  | "library"
  | "library_folder"
  | "score"
  | "courses"
  | "course_category"
  | "tempo"
  | "task";

export interface RepoExportArgs {
  path: string;
  scope: RepoScope;
  folderId?: number | null;
  categoryId?: number | null;
  scoreId?: number | null;
  taskId?: number | null;
}

export interface RepoCounts {
  scores: number;
  libraryFolders: number;
  libraryItems: number;
  courseCategories: number;
  courseItems: number;
  tempoTasks: number;
}

export interface RepoExportResult extends RepoCounts {
  path: string;
  scope: string;
}

export interface RepoScan {
  scope: string;
  exportedAt: string;
  appVersion: string;
  counts: RepoCounts;
  conflicts: { scores: string[]; tempoTasks: string[] };
}

export type RepoConflictMode = "skip" | "overwrite" | "keep_both";

export interface RepoDelta {
  added: number;
  updated?: number;
  unchanged?: number;
  reused?: number;
  skipped?: number;
}

export interface RepoImportResult {
  scores: RepoDelta;
  libraryFolders: RepoDelta;
  libraryItems: RepoDelta;
  courseCategories: RepoDelta;
  courseItems: RepoDelta;
  tempoTasks: RepoDelta;
}

export const repoExport = (args: RepoExportArgs) => cmd<RepoExportResult>("repo_export", args);
export const repoImportScan = (path: string) => cmd<RepoScan>("repo_import_scan", { path });
export const repoImport = (path: string, mode: RepoConflictMode) =>
  cmd<RepoImportResult>("repo_import", { path, mode });

// ---------------------------------------------------------------- training

export type PlanKind = "technique" | "song" | "mixed" | "custom";
export type PlanStatus = "active" | "paused" | "done" | "archived";
export type TaskStatus = "pending" | "doing" | "done" | "partial" | "skipped";

export interface PlanMeta {
  id: number;
  name: string;
  description: string;
  kind: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  updatedAt: string;
  scoreCount: number;
}

/** Training params live on the plan item only; the score body is never touched. */
export interface PlanItem {
  id: number;
  planId: number;
  scoreId: number;
  sort: number;
  title: string;
  scoreUpdatedAt: string;
  targetBpm: number | null;
  startBpm: number | null;
  minutes: number | null;
  repeats: number | null;
  note: string;
}

export interface PlanDetail extends PlanMeta {
  items: PlanItem[];
}

export interface TrainingTask {
  id: number;
  date: string;
  sort: number;
  planId: number | null;
  planName: string | null;
  planItemId: number | null;
  scoreId: number;
  title: string;
  targetBpm: number | null;
  startBpm: number | null;
  minutes: number | null;
  repeats: number | null;
  note: string;
  status: string;
  achievedBpm: number | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrainingParams {
  targetBpm?: number | null;
  startBpm?: number | null;
  minutes?: number | null;
  repeats?: number | null;
  note?: string | null;
}

export interface TaskEntry extends TrainingParams {
  scoreId: number;
  planId?: number | null;
  planItemId?: number | null;
}

export interface TaskReport {
  id: number;
  status: string;
  achievedBpm: number | null;
  bpmReached: boolean;
  timeReached: boolean;
}

export const planList = () => cmd<PlanMeta[]>("plan_list");
export const planGet = (id: number) => cmd<PlanDetail>("plan_get", { id });
export const planSave = (args: {
  id?: number | null;
  name: string;
  description?: string | null;
  kind?: string | null;
  status?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}) => cmd<number>("plan_save", args);
export const planDuplicate = (id: number, name?: string | null) =>
  cmd<number>("plan_duplicate", { id, name: name ?? null });
export const planDelete = (id: number) => cmd<void>("plan_delete", { id });
export const planSetStatus = (id: number, status: string) => cmd<void>("plan_set_status", { id, status });
export const planItemAdd = (args: { planId: number; scoreIds: number[] } & TrainingParams) =>
  cmd<number[]>("plan_item_add", args);
export const planItemUpdate = (args: { id: number } & TrainingParams) => cmd<void>("plan_item_update", args);
export const planItemRemove = (id: number) => cmd<void>("plan_item_remove", { id });
export const planItemReorder = (ids: number[]) => cmd<void>("plan_item_reorder", { ids });

export const taskList = (from: string, to: string) => cmd<TrainingTask[]>("task_list", { from, to });
export const taskAdd = (date: string, entries: TaskEntry[]) => cmd<number[]>("task_add", { date, entries });
export const taskUpdate = (args: { id: number } & TrainingParams) => cmd<void>("task_update", args);
export const taskSetStatus = (id: number, status: string) => cmd<void>("task_set_status", { id, status });
export const taskMove = (id: number, date: string) => cmd<void>("task_move", { id, date });
export const taskDuplicate = (id: number, date?: string | null) =>
  cmd<number>("task_duplicate", { id, date: date ?? null });
export const taskDelete = (id: number) => cmd<void>("task_delete", { id });
export const taskReorder = (ids: number[]) => cmd<void>("task_reorder", { ids });
export const taskReport = (id: number, achievedBpm: number | null, minutes: number) =>
  cmd<TaskReport>("task_report", { id, achievedBpm, minutes });
