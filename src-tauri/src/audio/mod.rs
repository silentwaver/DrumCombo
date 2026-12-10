pub mod commands;
pub mod samples;

use anyhow::{Context, Result};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, SizedSample, Stream};
use parking_lot::Mutex;
use samples::SamplePool;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

const LOOKAHEAD_FRAMES: u64 = 4096; // ~85ms @48k
const MAX_VOICES: usize = 64;
const RING_CAP: usize = 1024;

#[derive(Debug, Clone, Copy)]
struct AudioEvent {
    /// absolute frame index (stream clock) when the voice starts
    at_frame: u64,
    sample: u32,
    gain: f32,
    /// 0 = regular voice, 1 = accompaniment audio (purged on score stop)
    tag: u32,
    /// frames to skip inside the sample (accompaniment sync offset / seek)
    skip: u64,
}

struct Voice {
    sample: u32,
    pos: usize,
    gain: f32,
    tag: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum MetroMode {
    Electronic,
    TimerSample,
    VoiceMan,
    VoiceWoman,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    Measures,
    Seconds,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ProgramEnd {
    Loop,
    Hold,
    Stop,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TempoStep {
    pub kind: StepKind,
    pub value: f64,
    pub delta: f64,
    /// how many times this step repeats before advancing (default 1)
    #[serde(default = "one")]
    pub repeat: u32,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TempoProgram {
    pub steps: Vec<TempoStep>,
    pub end: ProgramEnd,
    #[serde(default)]
    pub stop_at_bpm: Option<f64>,
}

pub struct ProgramState {
    pub prog: TempoProgram,
    pub idx: usize,
    pub cur_repeat: u32,
    pub anchor_tick: u64,
    pub anchor_frame: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetroConfig {
    pub bpm: f64,
    /// beats per measure (time signature numerator)
    pub beats: u32,
    /// subdivisions per beat: 1=quarter, 2=eighth, 4=16th, 3=triplet
    pub subdivision: u32,
    pub accent_first: bool,
    pub mode: MetroMode,
    /// also tick on subdivisions (false = only beat-level ticks)
    pub tick_subdivisions: bool,
    /// displaced metronome: shift the click pattern by N subdivisions
    #[serde(default)]
    pub displacement: u32,
    /// gap-click training: audible measures per cycle (0 = disabled)
    #[serde(default)]
    pub mute_on_measures: u32,
    /// gap-click training: silent measures per cycle
    #[serde(default)]
    pub mute_off_measures: u32,
}

impl Default for MetroConfig {
    fn default() -> Self {
        MetroConfig {
            bpm: 90.0,
            beats: 4,
            subdivision: 1,
            accent_first: true,
            mode: MetroMode::TimerSample,
            tick_subdivisions: true,
            displacement: 0,
            mute_on_measures: 0,
            mute_off_measures: 0,
        }
    }
}

/// Displaced-pattern beat math (pure, unit-tested).
pub fn displaced_beat(tick: u64, sub: u64, beats: u64, displacement: u64) -> (u64, bool) {
    let total = (sub * beats).max(1);
    let d = displacement % total;
    let t = (tick as i64 - d as i64).rem_euclid(total as i64) as u64;
    (t / sub.max(1), t % sub.max(1) == 0)
}

/// Gap-click mute phase (pure, unit-tested): true = silent measure.
pub fn measure_muted(tick: u64, sub: u64, beats: u64, on: u64, off: u64) -> bool {
    if off == 0 {
        return false;
    }
    let on = if on == 0 { 1 } else { on };
    let cycle = on + off;
    let m = tick / (sub * beats).max(1);
    (m % cycle) >= on
}

struct SchedulerState {
    config: MetroConfig,
    /// stream frame at which tick index 0 falls
    grid_start: u64,
    /// next tick index to schedule
    next_tick: u64,
    /// next tick index whose UI event has been emitted (emitted when its time arrives)
    emit_tick: u64,
}

pub struct ScoreState {
    pub score: crate::score::DrumScore,
    pub looping: bool,
    pub metro_overlay: bool,
    pub grid_start: u64,
    pub next_tick: u64,
    /// next tick whose playhead event has been emitted (fires when its time arrives)
    pub emit_tick: u64,
    /// exclusive upper bound of scheduled ticks (survives AB/loop jumps)
    pub emit_until: u64,
    pub loop_a: Option<u64>,
    pub loop_b: Option<u64>,
    pub ab_enabled: bool,
    pub mute_on_measures: u32,
    pub mute_off_measures: u32,
    pub overlay_displacement: u32,
}

pub struct EngineInner {
    pool: Arc<SamplePool>,
    /// samples registered at runtime (accompaniment audio); ids continue after pool base count
    extra: Mutex<Vec<Arc<samples::Sample>>>,
    /// decoded accompaniment cache (most recent file only) so pause/resume doesn't re-decode
    decode_cache: Mutex<Option<(std::path::PathBuf, Arc<samples::Sample>)>>,
    base_count: usize,
    audio_purge: AtomicBool,
    sample_rate: u32,
    frame_clock: Arc<AtomicU64>,
    producer: Mutex<rtrb::Producer<AudioEvent>>,
    sample_ids: Vec<String>,
    scheduler: Arc<Mutex<SchedulerState>>,
    score_state: Arc<Mutex<Option<ScoreState>>>,
    metro_prog: Arc<Mutex<Option<ProgramState>>>,
    score_prog: Arc<Mutex<Option<ProgramState>>>,
    /// AB / training settings survive score playback restarts
    score_ab: Mutex<(Option<u64>, Option<u64>, bool)>,
    score_training: Mutex<(u32, u32, u32)>,
    metro_on: Arc<AtomicBool>,
    score_on: Arc<AtomicBool>,
    sched_running: Arc<AtomicBool>,
    /// master gain (f32 bits), applied in the audio callback; atomic for live changes
    master_gain: AtomicU32,
    /// accompaniment-audio (tag=1 voices) gain, adjustable while playing
    accomp_gain: AtomicU32,
    metro_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

pub struct AudioEngine {
    inner: Arc<EngineInner>,
    shutdown: Arc<AtomicBool>,
    /// thread that owns the cpal Stream (Stream is !Send, so it never leaves this thread)
    stream_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    device_name: String,
}

impl AudioEngine {
    pub fn init(asset_root: &std::path::Path) -> Result<Self> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .context("no audio output device")?;
        let name = device.name().unwrap_or_else(|_| "unknown".into());

        let supported = device
            .default_output_config()
            .context("no default output config")?;
        let sample_rate = supported.sample_rate().0;
        let channels = supported.channels() as usize;
        log::info!("audio device: {name} @ {sample_rate} Hz, {channels}ch, {:?}", supported.sample_format());

        let pool = samples::build_pool(asset_root, sample_rate);
        let sample_ids = pool.names();

        let (producer, consumer) = rtrb::RingBuffer::new(RING_CAP);
        let consumer = Arc::new(Mutex::new(consumer));
        let frame_clock = Arc::new(AtomicU64::new(0));

        let inner = Arc::new(EngineInner {
            pool: pool.clone(),
            extra: Mutex::new(Vec::new()),
            decode_cache: Mutex::new(None),
            base_count: sample_ids.len(),
            audio_purge: AtomicBool::new(false),
            sample_rate,
            frame_clock: frame_clock.clone(),
            producer: Mutex::new(producer),
            sample_ids: sample_ids.clone(),
            scheduler: Arc::new(Mutex::new(SchedulerState {
                config: MetroConfig::default(),
                grid_start: 0,
                next_tick: 0,
                emit_tick: 0,
            })),
            score_state: Arc::new(Mutex::new(None)),
            metro_prog: Arc::new(Mutex::new(None)),
            score_prog: Arc::new(Mutex::new(None)),
            score_ab: Mutex::new((None, None, false)),
            score_training: Mutex::new((0, 0, 0)),
            metro_on: Arc::new(AtomicBool::new(false)),
            score_on: Arc::new(AtomicBool::new(false)),
            sched_running: Arc::new(AtomicBool::new(false)),
            master_gain: AtomicU32::new(0.9f32.to_bits()),
            accomp_gain: AtomicU32::new(0.8f32.to_bits()),
            metro_thread: Mutex::new(None),
        });

        let shutdown = Arc::new(AtomicBool::new(false));
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let stream_handle;
        {
            let inner = inner.clone();
            let consumer = consumer.clone();
            let frame_clock = frame_clock.clone();
            let shutdown = shutdown.clone();
            let sample_format = supported.sample_format();
            stream_handle = std::thread::Builder::new()
                .name("audio-stream".into())
                .spawn(move || {
                    let built = match sample_format {
                        SampleFormat::F32 => {
                            build_stream::<f32>(&device, channels, inner, consumer, frame_clock)
                        }
                        SampleFormat::I16 => {
                            build_stream::<i16>(&device, channels, inner, consumer, frame_clock)
                        }
                        SampleFormat::U16 => {
                            build_stream::<u16>(&device, channels, inner, consumer, frame_clock)
                        }
                        f => Err(anyhow::anyhow!("unsupported sample format {f:?}")),
                    };
                    let stream = match built {
                        Ok(s) => s,
                        Err(e) => {
                            let _ = ready_tx.send(Err(format!("{e:#}")));
                            return;
                        }
                    };
                    let _ = ready_tx.send(Ok(()));
                    // keep the stream alive on this thread until shutdown
                    while !shutdown.load(Ordering::SeqCst) {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    drop(stream);
                })
                .context("spawn audio thread")?;
        }
        ready_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .context("audio thread timeout")?
            .map_err(anyhow::Error::msg)?;

        Ok(AudioEngine {
            inner,
            shutdown,
            stream_thread: Mutex::new(Some(stream_handle)),
            device_name: name,
        })
    }

    pub fn device_name(&self) -> String {
        self.device_name.clone()
    }
    pub fn sample_rate(&self) -> u32 {
        self.inner.sample_rate
    }
    pub fn sample_names(&self) -> Vec<String> {
        self.inner.sample_ids.clone()
    }

    /// Live master gain (0.0 = mute). Applied sample-accurately in the callback.
    pub fn set_master_gain(&self, gain: f32) {
        self.inner.master_gain.store(gain.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    pub fn master_gain(&self) -> f32 {
        f32::from_bits(self.inner.master_gain.load(Ordering::Relaxed))
    }

    /// Live gain for accompaniment audio voices (tag=1). Sample-accurate, no restart needed.
    pub fn set_accomp_gain(&self, gain: f32) {
        self.inner.accomp_gain.store(gain.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    /// Fire-and-forget sample trigger (for audition buttons).
    pub fn trigger(&self, name: &str, gain: f32) -> Result<()> {
        let id = self
            .inner
            .pool
            .id_of(name)
            .with_context(|| format!("unknown sample {name}"))?;
        let at = self.inner.frame_clock.load(Ordering::Relaxed) + 64;
        let mut p = self.inner.producer.lock();
        p.push(AudioEvent { at_frame: at, sample: id, gain, tag: 0, skip: 0 }).map_err(|_| anyhow::anyhow!("audio ring full"))?;
        Ok(())
    }

    pub fn start_metronome(&self, app: AppHandle, config: MetroConfig) -> Result<()> {
        self.stop_metronome();
        {
            let mut s = self.inner.scheduler.lock();
            s.config = config;
            // start grid ~100ms in the future so the first beat is never late
            s.grid_start = self.inner.frame_clock.load(Ordering::Relaxed)
                + (self.inner.sample_rate as u64 / 10);
            s.next_tick = 0;
            s.emit_tick = 0;
        }
        self.inner.metro_on.store(true, Ordering::SeqCst);
        self.ensure_scheduler(app)
    }

    pub fn stop_metronome(&self) {
        self.inner.metro_on.store(false, Ordering::SeqCst);
    }

    pub fn start_score(
        &self,
        app: AppHandle,
        score: crate::score::DrumScore,
        looping: bool,
        metro_overlay: bool,
        audio: Option<(std::path::PathBuf, f64, f32)>,
        start_tick: u64,
    ) -> Result<()> {
        // Decode accompaniment FIRST: decoding a full song takes ~1.5s; anchoring the
        // grid before it would leave grid_start in the past and cause a catch-up burst
        // (playhead jumps ahead by decode_time/tick_sec, music intro compressed).
        // The most recent file is cached so pause/resume replays without re-decoding.
        let decoded = match &audio {
            Some((path, _, _)) => {
                let mut cache = self.inner.decode_cache.lock();
                match cache.as_ref().filter(|(p, _)| p == path) {
                    Some((_, s)) => Some(s.clone()),
                    None => {
                        let s = Arc::new(
                            samples::decode_file(path, self.inner.sample_rate)
                                .with_context(|| format!("decode accompaniment {}", path.display()))?,
                        );
                        *cache = Some((path.clone(), s.clone()));
                        Some(s)
                    }
                }
            }
            None => None,
        };
        self.stop_score();
        let grid_start = self.inner.frame_clock.load(Ordering::Relaxed)
            + (self.inner.sample_rate as u64 / 10);
        let (loop_a, loop_b, ab_enabled) = *self.inner.score_ab.lock();
        let (mute_on_measures, mute_off_measures, overlay_displacement) = *self.inner.score_training.lock();
        let tick_sec = 60.0 / (score.tempo * score.resolution.max(1) as f64);
        *self.inner.score_state.lock() = Some(ScoreState {
            score,
            looping,
            metro_overlay,
            grid_start,
            next_tick: start_tick,
            emit_tick: start_tick,
            emit_until: start_tick,
            loop_a,
            loop_b,
            ab_enabled,
            mute_on_measures,
            mute_off_measures,
            overlay_displacement,
        });

        if let (Some((_, offset, gain)), Some(sample)) = (audio, decoded) {
            self.inner.audio_purge.store(false, Ordering::SeqCst);
            let id = {
                let mut ex = self.inner.extra.lock();
                ex.push(sample);
                (self.inner.base_count + ex.len() - 1) as u32
            };
            // offset = audio time of score tick 0; starting at start_tick means the
            // file must begin offset+start_tick seconds in, sounding at grid_start.
            let skip = ((offset.max(0.0) + start_tick as f64 * tick_sec) * self.inner.sample_rate as f64) as u64;
            let mut p = self.inner.producer.lock();
            let _ = p.push(AudioEvent { at_frame: grid_start, sample: id, gain, tag: 1, skip });
            log::info!("accompaniment scheduled: skip {skip} frames (offset {offset:.2}s + tick {start_tick})");
        }

        self.inner.score_on.store(true, Ordering::SeqCst);
        self.ensure_scheduler(app)
    }

    pub fn stop_score(&self) {
        self.inner.score_on.store(false, Ordering::SeqCst);
        *self.inner.score_state.lock() = None;
        self.inner.audio_purge.store(true, Ordering::SeqCst);
    }

    /// Live metronome config update (beats/subdivision/mode/accents): re-anchor grid.
    pub fn update_metro(&self, config: MetroConfig) {
        let mut s = self.inner.scheduler.lock();
        let now = self.inner.frame_clock.load(Ordering::Relaxed);
        let period = tick_period_frames(self.inner.sample_rate, &s.config);
        let min_lead = self.inner.sample_rate as u64 / 20;
        let (grid_start, next_tick) = reanchor_grid(s.grid_start, s.next_tick, period, now, min_lead);
        s.config = config;
        s.grid_start = grid_start;
        s.next_tick = next_tick;
        s.emit_tick = next_tick;
    }

    fn ensure_scheduler(&self, app: AppHandle) -> Result<()> {
        if self.inner.sched_running.load(Ordering::SeqCst) {
            return Ok(());
        }
        self.inner.sched_running.store(true, Ordering::SeqCst);
        let inner = self.inner.clone();
        let handle = std::thread::Builder::new()
            .name("audio-scheduler".into())
            .spawn(move || scheduler_loop(app, inner))
            .context("spawn scheduler")?;
        *self.inner.metro_thread.lock() = Some(handle);
        Ok(())
    }

    fn join_scheduler(&self) {
        // wait for the scheduler thread to notice both flags are off
        if !self.inner.metro_on.load(Ordering::SeqCst)
            && !self.inner.score_on.load(Ordering::SeqCst)
        {
            if let Some(h) = self.inner.metro_thread.lock().take() {
                let _ = h.join();
            }
        }
    }

    /// Live BPM update: re-anchor the grid at the next tick boundary.
    pub fn set_bpm(&self, bpm: f64) {
        let mut s = self.inner.scheduler.lock();
        let bpm = bpm.clamp(30.0, 300.0);
        if (s.config.bpm - bpm).abs() < f64::EPSILON {
            return;
        }
        let now = self.inner.frame_clock.load(Ordering::Relaxed);
        let period = tick_period_frames(self.inner.sample_rate, &s.config);
        let min_lead = self.inner.sample_rate as u64 / 20; // 50ms
        let (grid_start, next_tick) = reanchor_grid(s.grid_start, s.next_tick, period, now, min_lead);
        s.config.bpm = bpm;
        s.grid_start = grid_start;
        s.next_tick = next_tick;
        s.emit_tick = next_tick;
    }
}

/// Re-anchor a tick grid onto a new tempo. The next tick keeps its scheduled
/// time (or is pushed at most `min_lead` into the future if already imminent),
/// and the tick counter resets to zero so the new period applies from there.
///
/// Bug fixed here: previously `next_tick` was kept while `grid_start` was set
/// to the *absolute* time of the next tick, so the next event was computed as
/// `next_at + next_tick * new_period` — a silence window growing with uptime.
fn reanchor_grid(grid_start: u64, next_tick: u64, old_period: u64, now: u64, min_lead: u64) -> (u64, u64) {
    let next_at = grid_start + next_tick * old_period;
    (next_at.max(now + min_lead), 0)
}

impl Drop for AudioEngine {
    fn drop(&mut self) {
        self.stop_metronome();
        self.stop_score();
        self.join_scheduler();
        self.shutdown.store(true, Ordering::SeqCst);
        if let Some(h) = self.stream_thread.lock().take() {
            let _ = h.join();
        }
    }
}

fn tick_period_frames(sr: u32, cfg: &MetroConfig) -> u64 {
    let ticks_per_min = cfg.bpm * cfg.subdivision.max(1) as f64;
    (sr as f64 * 60.0 / ticks_per_min).round().max(1.0) as u64
}

impl EngineInner {
    fn sample_len(&self, id: u32) -> usize {
        let base = self.base_count as u32;
        if id < base {
            self.pool.len_of(id)
        } else {
            self.extra.lock().get((id - base) as usize).map(|s| s.data.len()).unwrap_or(0)
        }
    }

    fn frame_amp(&self, id: u32, pos: usize) -> f32 {
        let base = self.base_count as u32;
        if id < base {
            self.pool.frame_of(id, pos)
        } else {
            self.extra
                .lock()
                .get((id - base) as usize)
                .and_then(|s| s.data.get(pos).copied())
                .unwrap_or(0.0)
        }
    }
}

fn scheduler_loop(app: AppHandle, inner: Arc<EngineInner>) {
    while inner.metro_on.load(Ordering::SeqCst) || inner.score_on.load(Ordering::SeqCst) {
        let now = inner.frame_clock.load(Ordering::Relaxed);
        let horizon = now + LOOKAHEAD_FRAMES;

        if inner.metro_on.load(Ordering::SeqCst) {
            evaluate_metro_program(&inner, now);
            let (cfg, grid_start, period) = {
                let s = inner.scheduler.lock();
                let p = tick_period_frames(inner.sample_rate, &s.config);
                (s.config.clone(), s.grid_start, p)
            };

            loop {
                let (tick, at) = {
                    let s = inner.scheduler.lock();
                    (s.next_tick, grid_start + s.next_tick * period)
                };
                if at > horizon {
                    break;
                }
                let sub = cfg.subdivision.max(1) as u64;
                let beats = cfg.beats.max(1) as u64;
                let (beat_u, is_beat) = displaced_beat(tick, sub, beats, cfg.displacement as u64);
                let beat = beat_u as u32;
                let accent = cfg.accent_first && beat == 0 && is_beat;
                let muted = measure_muted(
                    tick,
                    sub,
                    beats,
                    cfg.mute_on_measures as u64,
                    cfg.mute_off_measures as u64,
                );

                if !muted && (is_beat || cfg.tick_subdivisions) {
                    if let Some(name) = pick_sound(&cfg, beat, is_beat, accent) {
                        if let Some(id) = inner.pool.id_of(name) {
                            let gain = if accent { 1.0 } else { 0.8 };
                            let mut p = inner.producer.lock();
                            let _ = p.push(AudioEvent { at_frame: at, sample: id, gain, tag: 0, skip: 0 });
                        } else {
                            log::warn!("metronome sound missing: {name}");
                        }
                    }
                }

                {
                    let mut s = inner.scheduler.lock();
                    s.next_tick = tick + 1;
                }
            }

            // emit UI beat events via a separate cursor: ticks are scheduled up to
            // ~85ms ahead, so the event must fire when the tick time ARRIVES, not
            // when it is scheduled (previous bug: condition never true -> no lights)
            loop {
                let (et, gs, period, cfg2, scheduled) = {
                    let s = inner.scheduler.lock();
                    (
                        s.emit_tick,
                        s.grid_start,
                        tick_period_frames(inner.sample_rate, &s.config),
                        s.config.clone(),
                        s.next_tick,
                    )
                };
                if et >= scheduled {
                    break;
                }
                let at = gs + et * period;
                if at > now {
                    break;
                }
                let sub = cfg2.subdivision.max(1) as u64;
                let (beat_u, is_beat) =
                    displaced_beat(et, sub, cfg2.beats.max(1) as u64, cfg2.displacement as u64);
                if is_beat {
                    let beat = beat_u as u32;
                    let _ = app.emit(
                        "metro://beat",
                        serde_json::json!({ "beat": beat, "tick": et, "bpm": cfg2.bpm }),
                    );
                }
                inner.scheduler.lock().emit_tick = et + 1;
            }
        }

        if inner.score_on.load(Ordering::SeqCst) {
            schedule_score(&app, &inner, now, horizon);
        }

        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    inner.sched_running.store(false, Ordering::SeqCst);
}

fn evaluate_metro_program(inner: &Arc<EngineInner>, now: u64) {
    let mut pg = inner.metro_prog.lock();
    let Some(ps) = pg.as_mut() else { return };
    let sr = inner.sample_rate as u64;
    loop {
        let (et, sub, beats) = {
            let s = inner.scheduler.lock();
            (
                s.emit_tick,
                s.config.subdivision.max(1) as u64,
                s.config.beats.max(1) as u64,
            )
        };
        let Some(step) = ps.prog.steps.get(ps.idx).copied() else {
            match ps.prog.end {
                ProgramEnd::Loop => {
                    ps.idx = 0;
                    ps.anchor_tick = et;
                    ps.anchor_frame = now;
                    continue;
                }
                ProgramEnd::Hold => {
                    pg.take();
                    return;
                }
                ProgramEnd::Stop => {
                    pg.take();
                    inner.metro_on.store(false, Ordering::SeqCst);
                    return;
                }
            }
        };
        let reached = match step.kind {
            StepKind::Measures => {
                et.saturating_sub(ps.anchor_tick) >= (step.value.max(0.0) * (sub * beats) as f64) as u64
            }
            StepKind::Seconds => now.saturating_sub(ps.anchor_frame) >= (step.value.max(0.0) * sr as f64) as u64,
        };
        if !reached {
            return;
        }
        let new_bpm = {
            let mut s = inner.scheduler.lock();
            let old_period = tick_period_frames(inner.sample_rate, &s.config);
            let (gs, nt) = reanchor_grid(s.grid_start, s.next_tick, old_period, now, sr / 20);
            let nb = (s.config.bpm + step.delta).clamp(30.0, 300.0);
            s.config.bpm = nb;
            s.grid_start = gs;
            s.next_tick = nt;
            s.emit_tick = nt;
            nb
        };
        ps.anchor_tick = 0;
        ps.anchor_frame = now;
        ps.cur_repeat += 1;
        if ps.cur_repeat >= step.repeat.max(1) {
            ps.cur_repeat = 0;
            ps.idx += 1;
        }
        if let Some(cap) = ps.prog.stop_at_bpm {
            if (step.delta > 0.0 && new_bpm >= cap) || (step.delta < 0.0 && new_bpm <= cap) {
                match ps.prog.end {
                    ProgramEnd::Loop => {
                        ps.idx = 0;
                    }
                    ProgramEnd::Hold => {
                        pg.take();
                        return;
                    }
                    ProgramEnd::Stop => {
                        pg.take();
                        inner.metro_on.store(false, Ordering::SeqCst);
                        return;
                    }
                }
            }
        }
    }
}

fn schedule_score(app: &AppHandle, inner: &Arc<EngineInner>, now: u64, horizon: u64) {
    let mut guard = inner.score_state.lock();
    if guard.is_none() {
        return;
    }
    // clone the (small) score once per cycle to avoid borrow conflicts while mutating cursor
    let score = guard.as_ref().unwrap().score.clone();
    let total = score.total_ticks() as u64;
    let res = score.resolution.max(1) as u64;
    let mut frames_per_tick =
        (inner.sample_rate as f64 * 60.0 / (score.tempo * res as f64)).round().max(1.0) as u64;
    let quarters_per_measure = score.time_signature[0] as u64 * 4 / score.time_signature[1].max(1) as u64;
    let ticks_per_measure = res * quarters_per_measure;
    let st = guard.as_mut().unwrap();

    // ---- tempo program evaluation (may change tempo & re-anchor grid) ----
    {
        let mut pg = inner.score_prog.lock();
        if let Some(ps) = pg.as_mut() {
            loop {
                let et = st.emit_tick;
                let Some(step) = ps.prog.steps.get(ps.idx).copied() else {
                    match ps.prog.end {
                        ProgramEnd::Loop => {
                            ps.idx = 0;
                            ps.cur_repeat = 0;
                            ps.anchor_tick = et;
                            ps.anchor_frame = now;
                            continue;
                        }
                        ProgramEnd::Hold => {
                            pg.take();
                            break;
                        }
                        ProgramEnd::Stop => {
                            pg.take();
                            inner.score_on.store(false, Ordering::SeqCst);
                            let _ = app.emit("score://end", serde_json::json!({}));
                            break;
                        }
                    }
                };
                let reached = match step.kind {
                    StepKind::Measures => {
                        et.saturating_sub(ps.anchor_tick) >= (step.value.max(0.0) * ticks_per_measure as f64) as u64
                    }
                    StepKind::Seconds => {
                        now.saturating_sub(ps.anchor_frame) >= (step.value.max(0.0) * inner.sample_rate as f64) as u64
                    }
                };
                if !reached {
                    break;
                }
                let old_fpt = frames_per_tick;
                let new_tempo = (st.score.tempo + step.delta).clamp(30.0, 300.0);
                let new_fpt =
                    (inner.sample_rate as f64 * 60.0 / (new_tempo * res as f64)).round().max(1.0) as u64;
                let frontier = st.grid_start + st.next_tick * old_fpt;
                st.score.tempo = new_tempo;
                st.grid_start = frontier.saturating_sub(st.next_tick * new_fpt);
                frames_per_tick = new_fpt;
                ps.anchor_tick = et;
                ps.anchor_frame = now;
                ps.cur_repeat += 1;
                if ps.cur_repeat >= step.repeat.max(1) {
                    ps.cur_repeat = 0;
                    ps.idx += 1;
                }
                if let Some(cap) = ps.prog.stop_at_bpm {
                    if (step.delta > 0.0 && new_tempo >= cap) || (step.delta < 0.0 && new_tempo <= cap) {
                        match ps.prog.end {
                            ProgramEnd::Loop => {
                                ps.idx = 0;
                            }
                            ProgramEnd::Hold => {
                                pg.take();
                                break;
                            }
                            ProgramEnd::Stop => {
                                pg.take();
                                inner.score_on.store(false, Ordering::SeqCst);
                                let _ = app.emit("score://end", serde_json::json!({}));
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    loop {
        // ---- AB loop: jump back to A when B is reached, keeping time continuous ----
        if st.ab_enabled {
            if let (Some(a), Some(b)) = (st.loop_a, st.loop_b) {
                if b > a && st.next_tick >= b {
                    let len = b - a;
                    st.grid_start += len * frames_per_tick;
                    st.next_tick = a;
                    st.emit_tick = a;
                    st.emit_until = a;
                }
            }
        }
        let at = st.grid_start + st.next_tick * frames_per_tick;
        if at > horizon {
            break;
        }
        if st.next_tick >= total {
            if st.looping {
                st.grid_start += total * frames_per_tick;
                st.next_tick = 0;
                st.emit_tick = 0;
                st.emit_until = 0;
                continue;
            } else {
                let _ = app.emit("score://end", serde_json::json!({}));
                inner.score_on.store(false, Ordering::SeqCst);
                *guard = None;
                return;
            }
        }
        let tick = st.next_tick;

        // drum events at this tick (gap-mute training silences the score voice)
        let score_muted = measure_muted(tick, ticks_per_measure, 1, st.mute_on_measures as u64, st.mute_off_measures as u64);
        if !score_muted {
        for track in &score.tracks {
            for ev in track.events.iter().filter(|e| e.position as u64 == tick) {
                let name = sample_for(track.instrument, ev.articulation);
                if let Some(id) = inner.pool.id_of(name) {
                    let mut p = inner.producer.lock();
                    let _ = p.push(AudioEvent { at_frame: at, sample: id, gain: ev.velocity * 0.9, tag: 0, skip: 0 });
                }
            }
        }
        }

        // optional metronome click overlay on beats (displaceable)
        let (ov_beat, is_beat) = displaced_beat(tick, res, quarters_per_measure, st.overlay_displacement as u64);
        if st.metro_overlay && is_beat {
            let measure_beat = ov_beat % quarters_per_measure;
            let name = if measure_beat == 0 { "timer_strong" } else { "timer_normal" };
            if let Some(id) = inner.pool.id_of(name) {
                let mut p = inner.producer.lock();
                let _ = p.push(AudioEvent { at_frame: at, sample: id, gain: 0.7, tag: 0, skip: 0 });
            }
        }

        st.next_tick = tick + 1;
        st.emit_until = tick + 1;
    }

    // emit playhead via a separate cursor: ticks are scheduled ~85ms ahead, so
    // the event must fire when the tick time ARRIVES (same class of bug as the
    // metronome beat lights)
    loop {
        let (et, gs, scheduled) = {
            let s = guard.as_ref().unwrap();
            (s.emit_tick, s.grid_start, s.emit_until)
        };
        if et >= scheduled {
            break;
        }
        let at = gs + et * frames_per_tick;
        if at > now {
            break;
        }
        let _ = app.emit(
            "score://position",
            serde_json::json!({
                "tick": et,
                "measure": et / ticks_per_measure.max(1),
                "beat": (et / res) % quarters_per_measure,
                "totalTicks": total,
                "tempo": score.tempo,
            }),
        );
        guard.as_mut().unwrap().emit_tick = et + 1;
    }
}

fn sample_for(inst: crate::score::Instrument, art: crate::score::Articulation) -> &'static str {
    use crate::score::{Articulation::*, Instrument::*};
    match inst {
        Kick => "kick",
        Snare => match art {
            Accent | Flam => "snare_strong",
            Normal => "snare",
        },
        HiHatClosed => "hat_closed",
        HiHatOpen => "hat_open",
        HiHatPedal => "hat_pedal",
        Tom1 => "tom_high",
        Tom2 => "tom_mid",
        Tom3 | Tom4 => "tom_floor",
        Crash => "crash",
        Ride => "ride",
        RideBell => "ride_bell",
        Splash => "splash",
        Cowbell => "cowbell",
    }
}

fn pick_sound(cfg: &MetroConfig, beat: u32, is_beat: bool, accent: bool) -> Option<&'static str> {
    const VOICE_WORDS: [&str; 4] = ["one", "two", "three", "four"];
    let _ = VOICE_WORDS;
    match cfg.mode {
        MetroMode::Electronic => Some(if accent { "click_strong" } else { "click_normal" }),
        MetroMode::TimerSample => Some(if accent { "timer_strong" } else { "timer_normal" }),
        MetroMode::VoiceMan | MetroMode::VoiceWoman => {
            let gender = if cfg.mode == MetroMode::VoiceMan { "man" } else { "woman" };
            if is_beat {
                // voice words exist for 1..4; cycle for larger beat counts
                let word = beat % 4 + 1;
                // leak-free static format via Box::leak is overkill; use fixed set
                match (gender, word) {
                    ("man", 1) => Some("voice_man_1"),
                    ("man", 2) => Some("voice_man_2"),
                    ("man", 3) => Some("voice_man_3"),
                    ("man", 4) => Some("voice_man_4"),
                    (_, 1) => Some("voice_woman_1"),
                    (_, 2) => Some("voice_woman_2"),
                    (_, 3) => Some("voice_woman_3"),
                    (_, 4) => Some("voice_woman_4"),
                    _ => None,
                }
            } else {
                // soft synth tick on off-beat subdivisions
                Some("click_normal")
            }
        }
    }
}

fn build_stream<T>(
    device: &Device,
    channels: usize,
    inner: Arc<EngineInner>,
    consumer: Arc<Mutex<rtrb::Consumer<AudioEvent>>>,
    frame_clock: Arc<AtomicU64>,
) -> Result<Stream>
where
    T: SizedSample + cpal::FromSample<f32>,
{
    let mut cfg = device.default_output_config()?.config();
    cfg.channels = channels as u16;

    let mut voices: Vec<Voice> = Vec::new();
    let mut pending: Vec<AudioEvent> = Vec::new();

    let stream = device.build_output_stream(
        &cfg,
        move |out: &mut [T], _: &cpal::OutputCallbackInfo| {
            let frames = out.len() / channels;
            let start = frame_clock.load(Ordering::Relaxed);

            // purge accompaniment audio voices when a score stop was requested
            if inner.audio_purge.swap(false, Ordering::SeqCst) {
                voices.retain(|v2| v2.tag != 1);
                pending.retain(|ev| ev.tag != 1);
            }

            // pull due events from ring
            {
                let mut c = consumer.lock();
                while let Ok(ev) = c.pop() {
                    pending.push(ev);
                }
            }
            // move due pending events into voices (keep order by time)
            pending.retain(|ev| {
                if ev.at_frame <= start {
                    if voices.len() < MAX_VOICES {
                        voices.push(Voice { sample: ev.sample, pos: ev.skip as usize, gain: ev.gain, tag: ev.tag });
                    }
                    false
                } else {
                    true
                }
            });

            let mut mix = vec![0f32; out.len()];
            let mut i = 0;
            while i < frames {
                let frame_at = start + i as u64;
                // spawn voices that come due mid-block
                if let Some(idx) = pending.iter().position(|ev| ev.at_frame <= frame_at) {
                    let ev = pending.remove(idx);
                    if voices.len() < MAX_VOICES {
                        voices.push(Voice { sample: ev.sample, pos: ev.skip as usize, gain: ev.gain, tag: ev.tag });
                    }
                    continue; // re-evaluate same frame (may be several)
                }
                if voices.is_empty() {
                    // fast path: skip silence in bulk
                    let next_due = pending.iter().map(|e| e.at_frame).min();
                    let jump = match next_due {
                        Some(d) if d > frame_at => ((d - frame_at) as usize).min(frames - i),
                        _ => 1,
                    };
                    i += jump;
                    continue;
                }
                // mix one frame from all voices
                let accomp = f32::from_bits(inner.accomp_gain.load(Ordering::Relaxed));
                let mut v = 0;
                while v < voices.len() {
                    let voice = &mut voices[v];
                    let len = inner.sample_len(voice.sample);
                    if len == 0 {
                        voices.swap_remove(v);
                        continue;
                    }
                    let tag_gain = if voice.tag == 1 { accomp } else { 1.0 };
                    let amp = inner.frame_amp(voice.sample, voice.pos.min(len - 1)) * voice.gain * tag_gain;
                    for ch in 0..channels {
                        mix[i * channels + ch] += amp;
                    }
                    voice.pos += 1;
                    if voice.pos >= len {
                        voices.swap_remove(v);
                    } else {
                        v += 1;
                    }
                }
                i += 1;
            }

            // soft clip + write
            let master = f32::from_bits(inner.master_gain.load(Ordering::Relaxed));
            for (o, m) in out.iter_mut().zip(mix.iter()) {
                let x = (m * master).clamp(-1.5, 1.5);
                let y = x / (1.0 + x.abs()) * 1.4; // soft saturate
                *o = T::from_sample_(y.clamp(-1.0, 1.0));
            }
            frame_clock.store(start + frames as u64, Ordering::Relaxed);
        },
        |err| log::error!("audio stream error: {err}"),
        None,
    )?;
    stream.play()?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> MetroConfig {
        MetroConfig { bpm: 120.0, beats: 4, subdivision: 4, ..Default::default() }
    }

    #[test]
    fn tick_period_16th_at_120bpm_48k() {
        // 120bpm * 4 subdiv = 480 ticks/min -> 48000*60/480 = 6000 frames
        assert_eq!(tick_period_frames(48000, &cfg()), 6000);
    }

    #[test]
    fn tick_period_triplet() {
        let c = MetroConfig { subdivision: 3, ..cfg() };
        // 360 ticks/min -> 8000 frames
        assert_eq!(tick_period_frames(48000, &c), 8000);
    }

    #[test]
    fn grid_has_no_drift_over_one_hour() {
        // absolute grid: tick 12*4800 at 120bpm/4sub == exactly 1 hour of frames
        let period = tick_period_frames(48000, &cfg());
        let hour_ticks = 60 * 60 * 8; // 8 ticks/sec
        assert_eq!(period * hour_ticks, 48000 * 3600);
    }

    #[test]
    fn sound_selection() {
        let c = cfg();
        assert_eq!(pick_sound(&c, 0, true, true), Some("timer_strong"));
        assert_eq!(pick_sound(&c, 1, true, false), Some("timer_normal"));
        assert_eq!(pick_sound(&c, 1, false, false), Some("timer_normal"));
        let v = MetroConfig { mode: MetroMode::VoiceMan, ..cfg() };
        assert_eq!(pick_sound(&v, 2, true, false), Some("voice_man_3"));
        assert_eq!(pick_sound(&v, 2, false, false), Some("click_normal"));
        let w = MetroConfig { mode: MetroMode::VoiceWoman, ..cfg() };
        assert_eq!(pick_sound(&w, 5 % 4, true, false), Some("voice_woman_2"));
        let e = MetroConfig { mode: MetroMode::Electronic, ..cfg() };
        assert_eq!(pick_sound(&e, 0, true, true), Some("click_strong"));
    }

    #[test]
    fn resample_halves_length() {
        let input: Vec<f32> = (0..1000).map(|i| i as f32).collect();
        let out = samples::resample_linear(&input, 48000, 24000);
        assert_eq!(out.len(), 500);
        assert!((out[10] - 20.0).abs() < 0.01);
    }

    #[test]
    fn reanchor_keeps_next_tick_time() {
        // tick 10 at period 100 -> next tick at frame 1000; after re-anchor it
        // must fire at 1000 with tick counter 0 (independent of new period)
        let (gs, nt) = reanchor_grid(0, 10, 100, 500, 50);
        assert_eq!((gs, nt), (1000, 0));
    }

    #[test]
    fn reanchor_pushes_imminent_tick_into_future() {
        // next tick time is in the past / within min_lead -> clamp to now+min_lead
        let (gs, nt) = reanchor_grid(0, 10, 100, 5000, 50);
        assert_eq!((gs, nt), (5050, 0));
        let (gs2, _) = reanchor_grid(0, 10, 100, 980, 50);
        assert_eq!(gs2, 1030);
    }

    #[test]
    fn reanchor_no_silence_gap_regression() {
        // regression for the live-BPM silence bug: after running 1 minute at
        // 8 ticks/s, changing BPM must keep the next tick within one period
        let sr = 48000u64;
        let period_old = 6000; // 120bpm x4
        let ticks = 480; // 1 minute
        let now = ticks * period_old - 1000; // mid-interval
        let (gs, nt) = reanchor_grid(0, ticks, period_old, now, sr / 20);
        let next_fire = gs + nt * 6000;
        assert!(
            next_fire - now <= period_old,
            "silence gap {next_fire} - {now} too large"
        );
    }
}

impl AudioEngine {
    pub fn set_metro_program(&self, st: Option<ProgramState>) {
        *self.inner.metro_prog.lock() = st;
    }
    pub fn set_score_program(&self, st: Option<ProgramState>) {
        *self.inner.score_prog.lock() = st;
    }
    pub fn set_score_training(&self, mute_on: u32, mute_off: u32, displacement: u32) {
        *self.inner.score_training.lock() = (mute_on, mute_off, displacement);
        if let Some(s) = self.inner.score_state.lock().as_mut() {
            s.mute_on_measures = mute_on;
            s.mute_off_measures = mute_off;
            s.overlay_displacement = displacement;
        }
    }

    pub fn set_ab_loop(&self, a: Option<u64>, b: Option<u64>, enabled: bool) {
        *self.inner.score_ab.lock() = (a, b, enabled);
        if let Some(s) = self.inner.score_state.lock().as_mut() {
            s.loop_a = a;
            s.loop_b = b;
            s.ab_enabled = enabled;
        }
    }
}

#[cfg(test)]
mod training_tests {
    use super::*;

    #[test]
    fn displacement_shifts_accents() {
        // 4/4, 16ths: sub=4, beats=4, displace by 2 sixteenths
        let (beat, is_beat) = displaced_beat(0, 4, 4, 2);
        assert!(!is_beat); // tick 0 is now an off-click
        let (beat2, is_beat2) = displaced_beat(2, 4, 4, 2);
        assert!(is_beat2 && beat2 == 0); // accent lands 2 sixteenths late
        let (beat3, _) = displaced_beat(18, 4, 4, 2);
        assert_eq!(beat3, 4 % 4); // wraps: tick 18 -> shifted 16 -> beat 4 -> mod 4 = 0
    }

    #[test]
    fn gap_mute_pattern() {
        // on=1 measure, off=1 measure, 16ths (sub*beats=16 ticks/measure)
        assert!(!measure_muted(0, 4, 4, 1, 1)); // measure 0 audible
        assert!(measure_muted(16, 4, 4, 1, 1)); // measure 1 silent
        assert!(!measure_muted(32, 4, 4, 1, 1)); // measure 2 audible
        assert!(measure_muted(48, 4, 4, 1, 1));
        assert!(!measure_muted(0, 4, 4, 0, 0)); // disabled
        assert!(!measure_muted(16, 4, 4, 3, 1)); // 3 on / 1 off: measure 1 audible
        assert!(measure_muted(48, 4, 4, 3, 1)); // measure 3 silent
        assert!(measure_muted(16, 4, 4, 0, 2)); // on=0 auto-corrects to 1: measure 1 silent
    }
}
