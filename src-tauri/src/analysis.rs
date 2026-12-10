//! Local audio beat/downbeat analysis using the Beat This ONNX model (bundled model assets).
//! Pipeline verified by probe experiment — see docs/ANALYSIS_PROBE_REPORT.md.

use crate::commands::AppError;
use crate::db::Db;
use anyhow::{Context, Result};
use ort::session::Session;
use realfft::{num_complex::Complex, RealFftPlanner};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

const SR: usize = 22050;
const FFT: usize = 1024;
const HOP: usize = 441;
const MEL_BINS: usize = 128;
const FREQ_BINS: usize = FFT / 2 + 1; // 513
const FPS: f64 = SR as f64 / HOP as f64; // 50.0
const CHUNK: usize = 1500;
const BORDER: usize = 6;
const STRIDE: usize = CHUNK - 2 * BORDER; // 1488
const LOG_EPS: f32 = 1e-5;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatAnalysis {
    pub beats: Vec<f64>,
    pub downbeats: Vec<f64>,
    pub bpm: Option<f64>,
    pub duration: f64,
    pub frames: usize,
}

fn load_f32(path: &Path) -> Result<Vec<f32>> {
    let bytes = std::fs::read(path).with_context(|| path.display().to_string())?;
    Ok(bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect())
}

/// Power-spectrum STFT frames [n_frames, 513], center zero-pad.
fn stft_power(audio: &[f32], hann: &[f32]) -> Vec<Vec<f32>> {
    let mut padded = vec![0.0f32; FFT / 2];
    padded.extend_from_slice(audio);
    padded.extend(vec![0.0f32; FFT / 2]);

    let mut planner = RealFftPlanner::new();
    let rfft = planner.plan_fft_forward(FFT);
    let n_frames = audio.len() / HOP + 1;
    let mut out = Vec::with_capacity(n_frames);
    let mut buf = vec![0.0f32; FFT];
    let mut spec = vec![Complex::new(0.0f32, 0.0); FREQ_BINS];
    for f in 0..n_frames {
        let start = f * HOP;
        for i in 0..FFT {
            buf[i] = padded.get(start + i).copied().unwrap_or(0.0) * hann[i];
        }
        rfft.process(&mut buf, &mut spec).expect("fft");
        out.push(spec.iter().map(|c| c.norm_sqr()).collect());
    }
    out
}

fn log_mel(mags: &[Vec<f32>], mel: &[f32]) -> Vec<f32> {
    let frames = mags.len();
    let mut feats = vec![0.0f32; frames * MEL_BINS];
    for (f, row) in mags.iter().enumerate() {
        for m in 0..MEL_BINS {
            let mut sum = 0.0f32;
            for k in 0..FREQ_BINS {
                let w = mel[k * MEL_BINS + m];
                if w != 0.0 {
                    sum += row[k] * w;
                }
            }
            feats[f * MEL_BINS + m] = (sum + LOG_EPS).ln();
        }
    }
    feats
}

/// Official-style peak picking on logits: >0, max in ±3 window, dedup adjacent, to seconds.
pub fn find_peaks(logits: &[f32]) -> Vec<f64> {
    let len = logits.len();
    let mut peaks: Vec<usize> = Vec::new();
    for i in 0..len {
        if logits[i] <= 0.0 {
            continue;
        }
        let start = i.saturating_sub(3);
        let end = (i + 4).min(len);
        if (start..end).all(|j| logits[j] <= logits[i]) {
            peaks.push(i);
        }
    }
    let mut dedup: Vec<f64> = Vec::new();
    let mut group: Vec<usize> = Vec::new();
    for &p in &peaks {
        if let Some(&prev) = group.last() {
            if p - prev <= 1 {
                group.push(p);
                continue;
            }
            dedup.push(group.iter().sum::<usize>() as f64 / group.len() as f64);
            group.clear();
        }
        group.push(p);
    }
    if !group.is_empty() {
        dedup.push(group.iter().sum::<usize>() as f64 / group.len() as f64);
    }
    dedup.iter().map(|f| f / FPS).collect()
}

fn snap_downbeats(beats: &[f64], downbeats: &mut Vec<f64>) {
    for d in downbeats.iter_mut() {
        if let Some((_, b)) = beats
            .iter()
            .map(|b| ((b - *d).abs(), b))
            .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
        {
            *d = *b;
        }
    }
    downbeats.dedup();
}

fn bpm_from_beats(beats: &[f64]) -> Option<f64> {
    if beats.len() < 2 {
        return None;
    }
    let mut iois: Vec<f64> = beats.windows(2).map(|w| w[1] - w[0]).collect();
    iois.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = iois[iois.len() / 2];
    if median > 0.0 {
        Some(60.0 / median)
    } else {
        None
    }
}

/// Chunked inference (1500 frames, border 6, keep_first) over log-mel features.
fn run_model(session: &mut Session, input_name: &str, feats: &[f32], n_frames: usize) -> Result<(Vec<f32>, Vec<f32>)> {
    let mut beat_logits = vec![f32::NEG_INFINITY; n_frames];
    let mut down_logits = vec![f32::NEG_INFINITY; n_frames];

    // chunk starts; last chunk aligned to end (avoid short end)
    let mut starts: Vec<usize> = Vec::new();
    if n_frames <= CHUNK {
        starts.push(0);
    } else {
        let mut s = 0usize;
        while s + CHUNK < n_frames {
            starts.push(s);
            s += STRIDE;
        }
        starts.push(n_frames - CHUNK);
    }

    // process in reverse so earlier chunks overwrite later ones (keep_first)
    for &start in starts.iter().rev() {
        let len = CHUNK.min(n_frames - start);
        let mut chunk = vec![0.0f32; CHUNK * MEL_BINS];
        chunk[..len * MEL_BINS].copy_from_slice(&feats[start * MEL_BINS..(start + len) * MEL_BINS]);
        let tensor = ort::value::Tensor::from_array(([1, CHUNK, MEL_BINS], chunk))?;
        let outputs = session.run(ort::inputs![input_name => tensor])?;
        let (_, beat) = outputs["beat"].try_extract_tensor::<f32>()?;
        let (_, down) = outputs["downbeat"].try_extract_tensor::<f32>()?;

        let (lo, hi) = if n_frames <= CHUNK {
            (0, len)
        } else {
            (BORDER.min(len), len.saturating_sub(BORDER).max(BORDER.min(len)))
        };
        for i in lo..hi {
            let gi = start + i;
            if gi < n_frames {
                beat_logits[gi] = beat[i];
                down_logits[gi] = down[i];
            }
        }
    }
    Ok((beat_logits, down_logits))
}

/// ort allows exactly ONE Environment per process; cache it globally.
pub(crate) fn ort_env() -> Result<&'static ort::environment::Environment> {
    static ENV: std::sync::OnceLock<Result<ort::environment::Environment, String>> =
        std::sync::OnceLock::new();
    match ENV.get_or_init(|| ort::init().build().map_err(|e| format!("{e:#}"))) {
        Ok(e) => Ok(e),
        Err(msg) => anyhow::bail!("ort environment: {msg}"),
    }
}

pub fn analyze_audio(path: &Path, model_dir: &Path) -> Result<BeatAnalysis> {
    Ok(analyze_audio_full(path, model_dir)?.0)
}

pub fn analyze_audio_full(path: &Path, model_dir: &Path) -> Result<(BeatAnalysis, Vec<f32>, Vec<f32>)> {
    let hann = load_f32(&model_dir.join("hann.f32"))?;
    let mel = load_f32(&model_dir.join("mel.f32"))?;
    anyhow::ensure!(hann.len() == FFT && mel.len() == FREQ_BINS * MEL_BINS, "bad matrix files");

    let sample = crate::audio::samples::decode_file(path, SR as u32)
        .with_context(|| format!("decode {}", path.display()))?;
    let duration = sample.data.len() as f64 / SR as f64;
    anyhow::ensure!(sample.data.len() >= SR / 2, "audio shorter than 0.5s");

    let mags = stft_power(&sample.data, &hann);
    let n_frames = mags.len();
    let feats = log_mel(&mags, &mel);

    let env = ort_env()?;
    let mut session = Session::builder(env)?
        .commit_from_file(model_dir.join("small0.onnx"))
        .context("load small0.onnx")?;
    let input_name = session.inputs()[0].name().to_string();

    let (beat_logits, down_logits) = run_model(&mut session, &input_name, &feats, n_frames)?;
    let beats = find_peaks(&beat_logits);
    let mut downbeats = find_peaks(&down_logits);
    snap_downbeats(&beats, &mut downbeats);
    let bpm = bpm_from_beats(&beats);

    let analysis = BeatAnalysis { beats, downbeats, bpm, duration, frames: n_frames };
    Ok((analysis, beat_logits, down_logits))
}

pub fn model_dir(asset_root: &Path) -> PathBuf {
    asset_root.join("models/beat_this")
}

// ---- Tauri commands ----

type CmdResult<T> = Result<T, AppError>;

#[tauri::command]
pub fn analysis_run(
    db: State<'_, Db>,
    assets: State<'_, crate::assets::AssetRoot>,
    path: String,
) -> CmdResult<BeatAnalysis> {
    let file = PathBuf::from(&path);
    let result = analyze_audio(&file, &model_dir(&assets.0)).map_err(|e| AppError {
        code: "analysis".into(),
        message: format!("{e:#}"),
    })?;
    // persist
    let conn = db.0.lock().unwrap();
    let json = serde_json::to_string(&result).unwrap_or_default();
    conn.execute(
        "INSERT INTO audio_analyses(file_path, result, created_at) VALUES(?1, ?2, ?3)",
        rusqlite::params![path, json, chrono::Local::now().to_rfc3339()],
    )
    .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
    log::info!(
        "analysis done: {} -> {} beats, {} downbeats, bpm {:?}",
        path,
        result.beats.len(),
        result.downbeats.len(),
        result.bpm
    );
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisRecord {
    pub id: i64,
    pub file_path: String,
    pub created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEstimate {
    pub offset_sec: f64,
    pub detected_bpm: Option<f64>,
    pub matched: usize,
    pub candidates: usize,
    pub confidence: f64,
}

/// Estimate where measure 1 beat 1 of the score falls inside an audio file.
/// v2 precision: coarse candidates from detected downbeats, then a fine search
/// (±120 ms, 4 ms steps) maximizing raw beat+downbeat activation sums at the
/// score's beat/measure grid — sub-frame accuracy instead of 20 ms peak quantization.
#[tauri::command]
pub fn analysis_sync(
    assets: State<'_, crate::assets::AssetRoot>,
    path: String,
    score: serde_json::Value,
) -> CmdResult<SyncEstimate> {
    let sc: crate::score::DrumScore = serde_json::from_value(score).map_err(|e| AppError {
        code: "score_bad".into(),
        message: e.to_string(),
    })?;
    let (analysis, beat_act, down_act) =
        analyze_audio_full(Path::new(&path), &model_dir(&assets.0)).map_err(|e| AppError {
            code: "analysis".into(),
            message: format!("{e:#}"),
        })?;

    let [num, den] = sc.time_signature;
    let beats_per_measure = num as f64 * 4.0 / den as f64;
    let beat_sec = 60.0 / sc.tempo.max(1.0);
    let measure_sec = beat_sec * beats_per_measure;

    let coarse: &[f64] = if analysis.downbeats.len() >= 4 {
        &analysis.downbeats
    } else {
        &analysis.beats
    };
    let act_at = |acts: &[f32], t: f64| -> f32 {
        let x = t * FPS;
        let i = x.floor() as isize;
        if i < 0 || i + 1 >= acts.len() as isize {
            return 0.0;
        }
        let f = (x - i as f64) as f32;
        acts[i as usize] * (1.0 - f) + acts[i as usize + 1] * f
    };

    let measures = sc.measures.min(64) as f64;
    let n_beats = (measures * beats_per_measure) as usize;
    let n_measures = measures as usize;

    let mut best = SyncEstimate {
        offset_sec: 0.0,
        detected_bpm: analysis.bpm,
        matched: 0,
        candidates: coarse.len().min(24),
        confidence: 0.0,
    };
    let mut best_score = f32::NEG_INFINITY;

    for &cand in coarse.iter().take(24) {
        let mut delta = -0.12;
        while delta <= 0.121 {
            let off = cand + delta;
            if off < 0.0 {
                delta += 0.004;
                continue;
            }
            let mut s = 0.0f32;
            for m in 0..n_beats {
                s += act_at(&beat_act, off + m as f64 * beat_sec);
            }
            for m in 0..n_measures {
                s += act_at(&down_act, off + m as f64 * measure_sec);
            }
            let norm = s / (n_beats + n_measures) as f32;
            if norm > best_score {
                best_score = norm;
                best = SyncEstimate {
                    offset_sec: off,
                    detected_bpm: analysis.bpm,
                    matched: n_beats,
                    candidates: best.candidates,
                    confidence: (norm * 2.0).clamp(0.0, 1.0) as f64,
                };
            }
            delta += 0.004;
        }
    }
    Ok(best)
}

#[tauri::command]
pub fn analysis_list(db: State<'_, Db>) -> CmdResult<Vec<AnalysisRecord>> {
    let conn = db.0.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT id, file_path, created_at FROM audio_analyses ORDER BY id DESC LIMIT 100")
        .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AnalysisRecord { id: r.get(0)?, file_path: r.get(1)?, created_at: r.get(2)? })
        })
        .map_err(|e| AppError { code: "db".into(), message: e.to_string() })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| AppError { code: "db".into(), message: e.to_string() })?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_wav_mono(path: &Path, samples: &[f32], sr: u32) {
        let n = samples.len();
        let data_bytes = n * 2;
        let mut f = Vec::new();
        f.extend_from_slice(b"RIFF");
        f.extend_from_slice(&(36 + data_bytes as u32).to_le_bytes());
        f.extend_from_slice(b"WAVEfmt ");
        f.extend_from_slice(&16u32.to_le_bytes());
        f.extend_from_slice(&1u16.to_le_bytes()); // PCM
        f.extend_from_slice(&1u16.to_le_bytes()); // mono
        f.extend_from_slice(&sr.to_le_bytes());
        f.extend_from_slice(&(sr * 2).to_le_bytes());
        f.extend_from_slice(&2u16.to_le_bytes());
        f.extend_from_slice(&16u16.to_le_bytes());
        f.extend_from_slice(b"data");
        f.extend_from_slice(&(data_bytes as u32).to_le_bytes());
        for s in samples {
            f.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
        }
        std::fs::write(path, f).unwrap();
    }

    fn synth_clicks(duration_s: f64, period_s: f64, sr: usize) -> Vec<f32> {
        let n = (duration_s * sr as f64) as usize;
        let mut audio = vec![0.0f32; n];
        let mut t = 0.0f64;
        let mut idx = 0;
        while t < duration_s {
            let start = (t * sr as f64) as usize;
            let accent = idx % 4 == 0;
            let freq = if accent { 1500.0 } else { 900.0 };
            let len = ((if accent { 0.012 } else { 0.008 }) * sr as f64) as usize;
            for i in 0..len {
                let ti = i as f32 / sr as f32;
                let env = (-ti * 400.0).exp();
                if start + i < n {
                    audio[start + i] += (2.0 * std::f32::consts::PI * freq as f32 * ti).sin() * env * 0.8;
                }
            }
            t += period_s;
            idx += 1;
        }
        audio
    }

    #[test]
    fn end_to_end_beat_detection_on_synthetic_clicks() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let model_dir = root.join("assets/models/beat_this");
        let wav = std::env::temp_dir().join("daci_probe_test_120bpm.wav");
        // 44100 Hz source to also exercise the resampler
        write_wav_mono(&wav, &synth_clicks(10.0, 0.5, 44100), 44100);

        let result = analyze_audio(&wav, &model_dir).expect("analysis");
        let truth: Vec<f64> = (0..20).map(|k| k as f64 * 0.5).collect();

        let matched = result
            .beats
            .iter()
            .filter(|b| truth.iter().any(|t| (t - **b).abs() < 0.05))
            .count();
        println!(
            "beats={:?} downbeats={:?} bpm={:?}",
            result.beats, result.downbeats, result.bpm
        );
        assert!(
            matched >= 18,
            "expected >=18/20 beats matched, got {matched} ({:?})",
            result.beats
        );
        assert!(result.beats.len() <= 24, "too many false peaks: {}", result.beats.len());
        if let Some(bpm) = result.bpm {
            assert!((bpm - 120.0).abs() < 3.0, "bpm estimate off: {bpm}");
        }
        let _ = std::fs::remove_file(&wav);
    }
}
