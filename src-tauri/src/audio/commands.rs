use super::{AudioEngine, MetroConfig};
use crate::commands::AppError;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, State};

pub struct EngineSlot(pub Mutex<Option<Arc<AudioEngine>>>);

type CmdResult<T> = Result<T, AppError>;

fn with_engine<T>(slot: &State<'_, EngineSlot>, f: impl FnOnce(&AudioEngine) -> CmdResult<T>) -> CmdResult<T> {
    let guard = slot.0.lock();
    match guard.as_ref() {
        Some(e) => f(e),
        None => Err(AppError {
            code: "audio_unavailable".into(),
            message: "音频引擎初始化失败（无可用输出设备），请检查系统音频设置后重启应用".into(),
        }),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub available: bool,
    pub device: Option<String>,
    pub sample_rate: Option<u32>,
    pub samples: Vec<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn audio_status(slot: State<'_, EngineSlot>) -> CmdResult<AudioStatus> {
    let guard = slot.0.lock();
    Ok(match guard.as_ref() {
        Some(e) => AudioStatus {
            available: true,
            device: Some(e.device_name()),
            sample_rate: Some(e.sample_rate()),
            samples: e.sample_names(),
            error: None,
        },
        None => AudioStatus {
            available: false,
            device: None,
            sample_rate: None,
            samples: vec![],
            error: Some("engine init failed; see log".into()),
        },
    })
}

/// Live master volume (0..1). 0 = mute. Takes effect on the next audio callback.
#[tauri::command]
pub fn audio_set_gain(slot: State<'_, EngineSlot>, gain: f64) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.set_master_gain(gain as f32);
        Ok(())
    })
}

#[tauri::command]
pub fn audio_get_gain(slot: State<'_, EngineSlot>) -> CmdResult<f32> {
    with_engine(&slot, |e| Ok(e.master_gain()))
}

/// Live volume for the imported accompaniment audio only (0..1, 0 = mute).
#[tauri::command]
pub fn audio_set_accomp_gain(slot: State<'_, EngineSlot>, gain: f64) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.set_accomp_gain(gain as f32);
        Ok(())
    })
}

#[tauri::command]
pub fn audio_trigger(slot: State<'_, EngineSlot>, name: String, gain: Option<f32>) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.trigger(&name, gain.unwrap_or(0.9).clamp(0.0, 1.0))
            .map_err(anyhow::Error::from)
            .map_err(AppError::from)
    })
}

#[tauri::command]
pub fn metro_start(app: AppHandle, slot: State<'_, EngineSlot>, config: Value) -> CmdResult<()> {
    let cfg: MetroConfig = serde_json::from_value(config).map_err(|e| AppError {
        code: "bad_config".into(),
        message: e.to_string(),
    })?;
    if cfg.bpm < 30.0 || cfg.bpm > 300.0 || cfg.beats == 0 || cfg.subdivision == 0 {
        return Err(AppError { code: "bad_config".into(), message: "BPM 30–300；beats/subdivision ≥ 1".into() });
    }
    with_engine(&slot, |e| e.start_metronome(app, cfg).map_err(anyhow::Error::from).map_err(AppError::from))
}

#[tauri::command]
pub fn metro_stop(slot: State<'_, EngineSlot>) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.stop_metronome();
        Ok(())
    })
}

#[tauri::command]
pub fn metro_set_bpm(slot: State<'_, EngineSlot>, bpm: f64) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.set_bpm(bpm);
        Ok(())
    })
}

/// Live update of the full metronome config while running (beats, subdivision, mode, accents).
#[tauri::command]
pub fn metro_update(slot: State<'_, EngineSlot>, config: Value) -> CmdResult<()> {    let cfg: MetroConfig = serde_json::from_value(config).map_err(|e| AppError {
        code: "bad_config".into(),
        message: e.to_string(),
    })?;
    if cfg.bpm < 30.0 || cfg.bpm > 300.0 || cfg.beats == 0 || cfg.subdivision == 0 {
        return Err(AppError { code: "bad_config".into(), message: "BPM 30–300；beats/subdivision ≥ 1".into() });
    }
    with_engine(&slot, |e| {
        e.update_metro(cfg);
        Ok(())
    })
}

#[tauri::command]
pub fn score_play(
    app: AppHandle,
    slot: State<'_, EngineSlot>,
    score: Value,
    looping: bool,
    metro_overlay: bool,
    audio_path: Option<String>,
    audio_offset: Option<f64>,
    audio_gain: Option<f64>,
    start_tick: Option<u64>,
) -> CmdResult<()> {
    let parsed: crate::score::DrumScore = serde_json::from_value(score).map_err(|e| AppError {
        code: "score_bad".into(),
        message: e.to_string(),
    })?;
    let audio = audio_path.map(|p| {
        (
            std::path::PathBuf::from(p),
            audio_offset.unwrap_or(0.0),
            audio_gain.unwrap_or(0.8).clamp(0.0, 1.0) as f32,
        )
    });
    with_engine(&slot, |e| {
        e.start_score(app, parsed, looping, metro_overlay, audio, start_tick.unwrap_or(0))
            .map_err(anyhow::Error::from)
            .map_err(AppError::from)
    })
}

#[tauri::command]
pub fn score_stop(slot: State<'_, EngineSlot>) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.stop_score();
        Ok(())
    })
}

/// Set (or clear with null) the metronome tempo program (auto tempo changes).
#[tauri::command]
pub fn metro_set_program(slot: State<'_, EngineSlot>, program: Option<Value>) -> CmdResult<()> {
    with_engine(&slot, |e| {
        let st = match program {
            Some(v) => {
                let p: super::TempoProgram = serde_json::from_value(v).map_err(|err| AppError {
                    code: "bad_program".into(),
                    message: err.to_string(),
                })?;
                Some(super::ProgramState {
                    prog: p,
                    idx: 0,
                    cur_repeat: 0,
                    anchor_tick: 0,
                    anchor_frame: 0,
                })
            }
            None => None,
        };
        e.set_metro_program(st);
        Ok(())
    })
}

/// Set (or clear with null) the score playback tempo program.
#[tauri::command]
pub fn score_set_program(slot: State<'_, EngineSlot>, program: Option<Value>) -> CmdResult<()> {
    with_engine(&slot, |e| {
        let st = match program {
            Some(v) => {
                let p: super::TempoProgram = serde_json::from_value(v).map_err(|err| AppError {
                    code: "bad_program".into(),
                    message: err.to_string(),
                })?;
                Some(super::ProgramState {
                    prog: p,
                    idx: 0,
                    cur_repeat: 0,
                    anchor_tick: 0,
                    anchor_frame: 0,
                })
            }
            None => None,
        };
        e.set_score_program(st);
        Ok(())
    })
}

/// AB loop region for score playback (ticks); null/null + enabled=false clears.
#[tauri::command]
pub fn score_set_training(
    slot: State<'_, EngineSlot>,
    mute_on: u32,
    mute_off: u32,
    displacement: u32,
) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.set_score_training(mute_on, mute_off, displacement);
        Ok(())
    })
}

#[tauri::command]
pub fn score_set_ab(
    slot: State<'_, EngineSlot>,
    a: Option<u32>,
    b: Option<u32>,
    enabled: bool,
) -> CmdResult<()> {
    with_engine(&slot, |e| {
        e.set_ab_loop(a.map(|x| x as u64), b.map(|x| x as u64), enabled);
        Ok(())
    })
}
