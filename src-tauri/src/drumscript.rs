//! Optional external DrumScript (Python) integration: full-song separation (Demucs via
//! PyTorch) + deterministic physics-rule transcription, accuracy over speed.
//! Requires `pip install drumscript` (Python 3.9–3.13) on this machine; the CLI is
//! invoked per run inside a timestamped work dir under the separation export dir.

use crate::commands::AppError;
use crate::db::Db;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

fn cmd_name(db: &State<'_, Db>) -> String {
    let conn = db.0.lock().unwrap();
    conn.query_row("SELECT value FROM settings WHERE key = 'drumscript.cmd'", [], |r| r.get(0))
        .ok()
        .filter(|s: &String| !s.trim().is_empty())
        .unwrap_or_else(|| "drumscript".to_string())
}

fn work_root(app: &tauri::AppHandle, db: &State<'_, Db>) -> PathBuf {
    let custom: Option<String> = {
        let conn = db.0.lock().unwrap();
        conn.query_row("SELECT value FROM settings WHERE key = 'separation.export_dir'", [], |r| r.get(0)).ok()
    };
    let base = custom
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| app.path().app_data_dir().expect("data dir").join("exports"));
    base.join("drumscript")
}

pub(crate) fn tail_bytes(a: &[u8], b: &[u8]) -> String {
    let mut s = String::from_utf8_lossy(a).into_owned();
    s.push_str(&String::from_utf8_lossy(b));
    let chars: Vec<char> = s.chars().collect();
    if chars.len() > 1500 {
        chars[chars.len() - 1500..].iter().collect()
    } else {
        s
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumscriptStatus {
    pub available: bool,
    pub cmd: String,
    pub detail: String,
}

#[tauri::command]
pub fn drumscript_status(db: State<'_, Db>) -> CmdResult<DrumscriptStatus> {
    let cmd = cmd_name(&db);
    match Command::new(&cmd).arg("--help").output() {
        Ok(o) if o.status.success() => Ok(DrumscriptStatus {
            available: true,
            cmd,
            detail: tail_bytes(&o.stdout, &[]).lines().next().unwrap_or("").to_string(),
        }),
        Ok(o) => Ok(DrumscriptStatus { available: false, cmd, detail: tail_bytes(&o.stderr, &o.stdout) }),
        Err(e) => Ok(DrumscriptStatus { available: false, cmd, detail: format!("{e}") }),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumscriptSeparateResult {
    pub work_dir: String,
    pub drums_path: Option<String>,
    pub stems: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumscriptTranscribeResult {
    pub midi_path: String,
    pub bpm_final: f64,
    pub bpm_ds: f64,
    pub ref_bpm: Option<f64>,
    pub onsets: usize,
}

const DRIVER_SRC: &str = include_str!("../../tools/ds_driver.py");

fn python_exe(cmd: &str) -> PathBuf {
    let p = PathBuf::from(cmd).parent().map(|d| d.join("python.exe")).unwrap_or_default();
    if p.exists() {
        p
    } else {
        PathBuf::from("python")
    }
}

fn write_driver(work: &Path) -> CmdResult<PathBuf> {
    let p = work.join("ds_driver.py");
    std::fs::write(&p, DRIVER_SRC).map_err(|e| AppError { code: "io".into(), message: format!("{e}") })?;
    Ok(p)
}

fn run_driver(py: &Path, driver: &Path, work: &Path, args: &[String]) -> CmdResult<String> {
    let out = Command::new(py)
        .current_dir(work)
        // huggingface.co is unreachable here; demucs fetches htdemucs.yaml from HF on
        // every run unless offline mode uses the local cache (warmed via hf-mirror).
        .env("HF_HUB_OFFLINE", "1")
        .env("HF_ENDPOINT", "https://hf-mirror.com")
        .arg(driver)
        .args(args)
        .output()
        .map_err(|e| AppError { code: "spawn".into(), message: format!("无法启动 {py:?}: {e}") })?;
    let log = tail_bytes(&out.stdout, &out.stderr);
    if !out.status.success() {
        return Err(AppError { code: "drumscript".into(), message: format!("DrumScript 退出码 {:?}：{log}", out.status.code()) });
    }
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if let Some(j) = line.strip_prefix("JSON ") {
            return Ok(j.to_string());
        }
    }
    Err(AppError { code: "drumscript".into(), message: format!("driver 未输出 JSON：{log}") })
}

fn scan_dir(dir: &Path, drums: &mut Option<PathBuf>, stems: &mut Vec<String>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                scan_dir(&p, drums, stems);
            } else if p.extension().map(|x| x == "wav").unwrap_or(false) {
                let n = p.file_name().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                if n == "drums.wav" && drums.is_none() {
                    *drums = Some(p.clone());
                }
                if ["drums.wav", "bass.wav", "other.wav", "vocals.wav"].contains(&n.as_str()) {
                    stems.push(p.display().to_string());
                }
            }
        }
    }
}

fn scan_stems(work: &Path) -> (Option<PathBuf>, Vec<String>) {
    let mut drums = None;
    let mut stems = Vec::new();
    scan_dir(work, &mut drums, &mut stems);
    stems.sort();
    (drums, stems)
}

#[tauri::command]
pub async fn drumscript_separate(app: tauri::AppHandle, db: State<'_, Db>, path: String) -> CmdResult<DrumscriptSeparateResult> {
    let cmd = cmd_name(&db);
    let py = python_exe(&cmd);
    let work = work_root(&app, &db).join(format!("sep_{}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    std::fs::create_dir_all(&work).map_err(|e| AppError { code: "io".into(), message: format!("{e}") })?;
    let src = PathBuf::from(&path);
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "input.wav".to_string());
    let copied = work.join(&name);
    std::fs::copy(&src, &copied).map_err(|e| AppError { code: "io".into(), message: format!("复制输入失败: {e}") })?;
    let driver = write_driver(&work)?;
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec![
            "separate".to_string(),
            name.clone(),
            "--out-dir".to_string(),
            work.display().to_string(),
        ];
        run_driver(&py, &driver, &work, &args)?;
        let (drums, stems) = scan_stems(&work);
        Ok(DrumscriptSeparateResult {
            work_dir: work.display().to_string(),
            drums_path: drums.map(|p| p.display().to_string()),
            stems,
        })
    })
    .await
    .map_err(|e| AppError { code: "drumscript".into(), message: format!("任务异常: {e}") })?
}

#[tauri::command]
pub async fn drumscript_transcribe(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    assets: State<'_, crate::assets::AssetRoot>,
    drums_path: String,
    mix_path: Option<String>,
    tempo_mode: String,
    bpm_manual: Option<f64>,
    ref_bpm_override: Option<f64>,
) -> CmdResult<DrumscriptTranscribeResult> {
    let cmd = cmd_name(&db);
    let py = python_exe(&cmd);
    let work = work_root(&app, &db).join(format!("tr_{}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    std::fs::create_dir_all(&work).map_err(|e| AppError { code: "io".into(), message: format!("{e}") })?;
    let driver = write_driver(&work)?;
    // auto mode ref priority: UI analysis result > Beat This on mix > Beat This on the
    // stem itself (only when it yields a sane beat count); none => driver keeps DS estimate
    let ref_bpm: Option<f64> = if tempo_mode == "auto" {
        if ref_bpm_override.is_some() {
            ref_bpm_override
        } else if let Some(m) = mix_path.as_deref().filter(|p| Path::new(p).exists()) {
            crate::analysis::analyze_audio_full(Path::new(m), &crate::analysis::model_dir(&assets.0))
                .ok()
                .and_then(|(a, _, _)| a.bpm)
        } else {
            crate::analysis::analyze_audio_full(Path::new(&drums_path), &crate::analysis::model_dir(&assets.0))
                .ok()
                .filter(|(a, _, _)| a.beats.len() >= 16)
                .and_then(|(a, _, _)| a.bpm)
        }
    } else {
        None
    };
    let mut args = vec![
        "transcribe".to_string(),
        drums_path.clone(),
        "--out-dir".to_string(),
        work.display().to_string(),
    ];
    if tempo_mode == "manual" {
        if let Some(b) = bpm_manual {
            args.push("--bpm".to_string());
            args.push(b.to_string());
        }
    } else if let Some(b) = ref_bpm {
        args.push("--ref-bpm".to_string());
        args.push(b.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let json = run_driver(&py, &driver, &work, &args)?;
        let v: serde_json::Value = serde_json::from_str(&json)
            .map_err(|e| AppError { code: "drumscript".into(), message: format!("driver JSON 解析失败: {e}") })?;
        Ok(DrumscriptTranscribeResult {
            midi_path: v["midi"].as_str().unwrap_or_default().to_string(),
            bpm_final: v["bpm_final"].as_f64().unwrap_or(0.0),
            bpm_ds: v["bpm_ds"].as_f64().unwrap_or(0.0),
            ref_bpm,
            onsets: v["onsets"].as_u64().unwrap_or(0) as usize,
        })
    })
    .await
    .map_err(|e| AppError { code: "drumscript".into(), message: format!("任务异常: {e}") })?
}

/// Optional external Dettato (Python) integration: drum stem -> multi-track MIDI.
/// Dettato is an Apache-2.0 audio-to-MIDI transcriber (KobiMusic) whose output MIDI keeps
/// the SMF default tempo stamp, which score::midi_import already recovers from onsets.
/// Requires a local venv with the `dettato` CLI (path configurable in settings); CUDA is
/// preferred and falls back to CPU automatically.
pub mod dettato {
    use super::{tail_bytes, work_root as ds_work_root, Db};
    use crate::commands::AppError;
    use serde::Serialize;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use tauri::State;

    type CmdResult<T> = Result<T, AppError>;

    fn cmd_name(db: &State<'_, Db>) -> String {
        let conn = db.0.lock().unwrap();
        conn.query_row("SELECT value FROM settings WHERE key = 'dettato.cmd'", [], |r| r.get(0))
            .ok()
            .filter(|s: &String| !s.trim().is_empty())
            .unwrap_or_else(|| "dettato".to_string())
    }

    fn work_root(app: &tauri::AppHandle, db: &State<'_, Db>) -> PathBuf {
        ds_work_root(app, db).with_file_name("dettato")
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DettatoStatus {
        pub available: bool,
        pub cmd: String,
        pub detail: String,
    }

    #[tauri::command]
    pub fn dettato_status(db: State<'_, Db>) -> CmdResult<DettatoStatus> {
        let cmd = cmd_name(&db);
        match Command::new(&cmd).arg("--help").output() {
            Ok(o) if o.status.success() => Ok(DettatoStatus {
                available: true,
                cmd,
                detail: tail_bytes(&o.stdout, &[]).lines().next().unwrap_or("").to_string(),
            }),
            Ok(o) => Ok(DettatoStatus { available: false, cmd, detail: tail_bytes(&o.stderr, &o.stdout) }),
            Err(e) => Ok(DettatoStatus { available: false, cmd, detail: format!("{e}") }),
        }
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DettatoTranscribeResult {
        pub midi_path: String,
        pub work_dir: String,
        pub device: String,
    }

    fn find_midi(dir: &Path) -> Option<PathBuf> {
        let rd = std::fs::read_dir(dir).ok()?;
        let mut subdirs = Vec::new();
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                subdirs.push(p);
            } else if p.extension().map(|x| x == "mid" || x == "midi").unwrap_or(false) {
                return Some(p);
            }
        }
        for d in subdirs {
            if let Some(p) = find_midi(&d) {
                return Some(p);
            }
        }
        None
    }

    #[tauri::command]
    pub async fn dettato_transcribe(
        app: tauri::AppHandle,
        db: State<'_, Db>,
        drums_path: String,
    ) -> CmdResult<DettatoTranscribeResult> {
        let cmd = cmd_name(&db);
        let work = work_root(&app, &db).join(format!("tr_{}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
        std::fs::create_dir_all(&work).map_err(|e| AppError { code: "io".into(), message: format!("{e}") })?;
        tauri::async_runtime::spawn_blocking(move || {
            let mut used = "";
            let mut last_err: Option<String> = None;
            for device in ["cuda", "cpu"] {
                let out = Command::new(&cmd)
                    .current_dir(&work)
                    // weight downloads go through the mirror when the cache is cold
                    .env("HF_ENDPOINT", "https://hf-mirror.com")
                    .arg(&drums_path)
                    .arg("-o")
                    .arg(&work)
                    .arg("--device")
                    .arg(device)
                    .output();
                match out {
                    Ok(o) if o.status.success() => {
                        used = device;
                        last_err = None;
                        break;
                    }
                    Ok(o) => {
                        last_err = Some(format!("Dettato({device}) 退出码 {:?}：{}", o.status.code(), tail_bytes(&o.stdout, &o.stderr)));
                    }
                    Err(e) => {
                        // spawn failure (CLI missing) — retrying on CPU cannot help
                        return Err(AppError { code: "dettato".into(), message: format!("无法启动 {cmd}: {e}（可在设置中配置 dettato.cmd 绝对路径）") });
                    }
                }
            }
            if let Some(e) = last_err {
                return Err(AppError { code: "dettato".into(), message: e });
            }
            let midi = find_midi(&work).ok_or_else(|| AppError {
                code: "dettato".into(),
                message: "Dettato 运行成功但未找到输出 MIDI".into(),
            })?;
            Ok(DettatoTranscribeResult {
                midi_path: midi.display().to_string(),
                work_dir: work.display().to_string(),
                device: used.to_string(),
            })
        })
        .await
        .map_err(|e| AppError { code: "dettato".into(), message: format!("任务异常: {e}") })?
    }
}
