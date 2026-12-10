//! MIDI input (Windows WinMM via midir): enumeration, capture, GM drum mapping,
//! live sample triggering, and practice session recording.

use crate::audio::commands::EngineSlot;
use crate::audio::AudioEngine;
use crate::commands::AppError;
use midir::{MidiInput, MidiInputConnection};
use parking_lot::Mutex;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::State;

type CmdResult<T> = Result<T, AppError>;

fn midi_err<E: std::fmt::Debug>(e: E) -> AppError {
    AppError { code: "midi".into(), message: format!("{e:?}") }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiHit {
    pub note: u8,
    pub velocity: u8,
    /// seconds since capture start
    pub time: f64,
}

/// General MIDI drum map -> internal sample names (subset covering the bundled kit).
pub fn gm_map(note: u8) -> Option<(&'static str, &'static str)> {
    Some(match note {
        35 | 36 => ("kick", "底鼓"),
        38 | 40 => ("snare", "军鼓"),
        37 => ("snare_ghost", "边击"),
        42 | 22 => ("hat_closed", "踩镲"),
        46 => ("hat_open", "开镲"),
        44 => ("hat_pedal", "镲踏"),
        50 => ("tom_high", "高通鼓"),
        48 | 47 => ("tom_mid", "中通鼓"),
        45 | 43 | 41 => ("tom_floor", "落地鼓"),
        49 | 57 | 52 => ("crash", "Crash"),
        51 | 59 => ("ride", "Ride"),
        53 => ("ride_bell", "Ride 铃"),
        55 => ("splash", "Splash"),
        56 => ("cowbell", "牛铃"),
        _ => return None,
    })
}

/// Shared state passed into the MIDI callback.
#[derive(Clone)]
struct CbState {
    engine: Arc<Option<Arc<AudioEngine>>>,
    capture: Arc<Mutex<CaptureState>>,
    capturing: Arc<AtomicBool>,
    thru: Arc<AtomicBool>,
}

struct CaptureState {
    started_at: Option<Instant>,
    hits: Vec<MidiHit>,
}

pub struct MidiState {
    conn: Mutex<Option<MidiInputConnection<CbState>>>,
    open_port_name: Mutex<Option<String>>,
    capture: Arc<Mutex<CaptureState>>,
    capturing: Arc<AtomicBool>,
    thru: Arc<AtomicBool>,
}

impl MidiState {
    pub fn new() -> Self {
        MidiState {
            conn: Mutex::new(None),
            open_port_name: Mutex::new(None),
            capture: Arc::new(Mutex::new(CaptureState { started_at: None, hits: Vec::new() })),
            capturing: Arc::new(AtomicBool::new(false)),
            thru: Arc::new(AtomicBool::new(true)),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiPortInfo {
    pub port: u32,
    pub name: String,
}

#[tauri::command]
pub fn midi_list_inputs() -> CmdResult<Vec<MidiPortInfo>> {
    let input = MidiInput::new("daci-list").map_err(midi_err)?;
    Ok(input
        .ports()
        .iter()
        .enumerate()
        .map(|(i, p)| MidiPortInfo {
            port: i as u32,
            name: input.port_name(p).unwrap_or_else(|_| format!("port {i}")),
        })
        .collect())
}

#[tauri::command]
pub fn midi_open(
    state: State<'_, MidiState>,
    engine: State<'_, EngineSlot>,
    port: u32,
    thru: bool,
) -> CmdResult<()> {
    midi_close_inner(&state);

    let input = MidiInput::new("daci-studio").map_err(midi_err)?;
    let ports = input.ports();
    let target = ports.get(port as usize).ok_or_else(|| AppError {
        code: "midi".into(),
        message: format!("port {port} 不存在"),
    })?;
    let name = input.port_name(target).map_err(midi_err)?;

    state.thru.store(thru, Ordering::SeqCst);
    let cb = CbState {
        engine: Arc::new(engine.0.lock().clone()),
        capture: state.capture.clone(),
        capturing: state.capturing.clone(),
        thru: state.thru.clone(),
    };

    let conn = input
        .connect(
            target,
            "daci-midi-in",
            move |stamp_ms: u64, message: &[u8], _state: &mut CbState| {
                let s = _state;
                if message.len() >= 3 && (message[0] & 0xF0) == 0x90 && message[2] > 0 {
                    let note = message[1];
                    let velocity = message[2];

                    if s.capturing.load(Ordering::Relaxed) {
                        let mut c = s.capture.lock();
                        let t = if let Some(start) = c.started_at {
                            start.elapsed().as_secs_f64()
                        } else {
                            0.0
                        };
                        c.hits.push(MidiHit { note, velocity, time: t });
                    }
                    let _ = stamp_ms;

                    if s.thru.load(Ordering::Relaxed) {
                        if let Some(eng) = s.engine.as_ref() {
                            if let Some((sample, _)) = gm_map(note) {
                                let gain = 0.4 + 0.6 * (velocity as f32 / 127.0);
                                let _ = eng.trigger(sample, gain);
                            }
                        }
                    }
                }
            },
            cb,
        )
        .map_err(midi_err)?;

    *state.conn.lock() = Some(conn);
    *state.open_port_name.lock() = Some(name.clone());
    log::info!("midi port opened: {name} (index {port})");
    Ok(())
}

fn midi_close_inner(state: &MidiState) {
    state.capturing.store(false, Ordering::SeqCst);
    *state.conn.lock() = None; // drops connection, stops callback
    *state.open_port_name.lock() = None;
    state.capture.lock().started_at = None;
}

#[tauri::command]
pub fn midi_close(state: State<'_, MidiState>) -> CmdResult<()> {
    midi_close_inner(&state);
    Ok(())
}

#[tauri::command]
pub fn midi_capture_start(state: State<'_, MidiState>) -> CmdResult<()> {
    if state.conn.lock().is_none() {
        return Err(AppError { code: "midi".into(), message: "请先连接 MIDI 设备".into() });
    }
    let mut c = state.capture.lock();
    c.hits.clear();
    c.started_at = Some(Instant::now());
    state.capturing.store(true, Ordering::SeqCst);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub hits: Vec<MidiHit>,
    pub duration: f64,
}

#[tauri::command]
pub fn midi_capture_stop(state: State<'_, MidiState>) -> CmdResult<CaptureResult> {
    state.capturing.store(false, Ordering::SeqCst);
    let mut c = state.capture.lock();
    let duration = c.started_at.map(|s| s.elapsed().as_secs_f64()).unwrap_or(0.0);
    c.started_at = None;
    Ok(CaptureResult { hits: c.hits.clone(), duration })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatus {
    pub capturing: bool,
    pub hit_count: usize,
    pub elapsed: f64,
    pub recent: Vec<RecentHit>,
    pub open_port: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentHit {
    pub note: u8,
    pub label: String,
    pub velocity: u8,
    pub time: f64,
}

#[tauri::command]
pub fn midi_capture_status(state: State<'_, MidiState>) -> CmdResult<CaptureStatus> {
    let c = state.capture.lock();
    let recent = c
        .hits
        .iter()
        .rev()
        .take(12)
        .map(|h| RecentHit {
            note: h.note,
            label: gm_map(h.note)
                .map(|(_, l)| l.to_string())
                .unwrap_or_else(|| format!("note {}", h.note)),
            velocity: h.velocity,
            time: h.time,
        })
        .collect();
    Ok(CaptureStatus {
        capturing: state.capturing.load(Ordering::Relaxed),
        hit_count: c.hits.len(),
        elapsed: c.started_at.map(|s| s.elapsed().as_secs_f64()).unwrap_or(0.0),
        recent,
        open_port: state.open_port_name.lock().clone(),
    })
}
