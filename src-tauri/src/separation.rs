//! Source separation (Demucs-family ONNX) + experimental drum draft transcription.
//!
//! Model weights are NOT bundled (copyright/size): user imports an ONNX export
//! (e.g. htdemucs via demucs-onnx). The runner introspects I/O shapes and supports
//! dynamic-length or fixed-segment models (fixed => 50% overlap-add).
//! Draft transcription = onset detection (spectral flux) + 3-band classification
//! (kick/snare/hat) snapped to the Beat This grid on the separated drum stem.
//! Labelled EXPERIMENTAL everywhere in UI.

use crate::analysis::{analyze_audio_full, model_dir, ort_env};
use crate::audio::samples::{decode_file_stereo, write_wav_stereo};
use crate::commands::AppError;
use crate::score::{Articulation, DrumEvent, DrumScore, DrumTrack, Instrument};
use anyhow::{Context, Result};
use ort::session::Session;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager, State};

type CmdResult<T> = Result<T, AppError>;

fn models_dir(app: &tauri::AppHandle) -> PathBuf {
    let d = app.path().app_data_dir().expect("data dir").join("models");
    std::fs::create_dir_all(&d).ok();
    d
}

fn model_path(app: &tauri::AppHandle) -> PathBuf {
    models_dir(app).join("demucs.onnx")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub present: bool,
    pub path: Option<String>,
    pub input_name: Option<String>,
    pub input_shape: Option<Vec<i64>>,
    pub output_shapes: Vec<Vec<i64>>,
}

#[tauri::command]
pub fn separation_model_import(app: tauri::AppHandle, path: String) -> CmdResult<ModelStatus> {
    let src = PathBuf::from(&path);
    if !src.exists() {
        return Err(AppError { code: "file".into(), message: format!("文件不存在: {path}") });
    }
    let dst = model_path(&app);
    std::fs::copy(&src, &dst).map_err(|e| AppError { code: "io".into(), message: format!("{e}") })?;
    separation_model_status(app)
}

#[tauri::command]
pub fn separation_model_status(app: tauri::AppHandle) -> CmdResult<ModelStatus> {
    let p = model_path(&app);
    if !p.exists() {
        return Ok(ModelStatus { present: false, path: None, input_name: None, input_shape: None, output_shapes: vec![] });
    }
    let env = ort_env().map_err(|e| AppError { code: "ort".into(), message: format!("{e:#}") })?;
    let session = Session::builder(env)
        .and_then(|mut b| b.commit_from_file(&p))
        .map_err(|e| AppError { code: "ort".into(), message: format!("{e}") })?;
    let input_name = session.inputs().first().map(|i| i.name().to_string());
    let input_shape = session.inputs().first().and_then(|i| match i.dtype() {
        ort::value::ValueType::Tensor { shape, .. } => Some(shape.iter().copied().collect()),
        _ => None,
    });
    let output_shapes = session
        .outputs()
        .iter()
        .map(|o| match o.dtype() {
            ort::value::ValueType::Tensor { shape, .. } => shape.iter().copied().collect(),
            _ => vec![],
        })
        .collect();
    Ok(ModelStatus { present: true, path: Some(p.display().to_string()), input_name, input_shape, output_shapes })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparationResult {
    pub drums_path: String,
    pub mix_path: String,
    pub duration: f64,
}

#[tauri::command]
pub async fn separation_run(
    app: tauri::AppHandle,
    db: State<'_, crate::db::Db>,
    path: String,
    shifts: Option<usize>,
    overlap: Option<f64>,
) -> CmdResult<SeparationResult> {
    let p = model_path(&app);
    if !p.exists() {
        return Err(AppError { code: "no_model".into(), message: "未导入分离模型（Demucs ONNX）。请先导入 htdemucs 的 ONNX 导出".into() });
    }
    let (custom, shifts_setting, builtin_norm): (Option<String>, Option<usize>, bool) = {
        let conn = db.0.lock().unwrap();
        let c = conn.query_row("SELECT value FROM settings WHERE key = 'separation.export_dir'", [], |r| r.get(0)).ok();
        let s = conn.query_row("SELECT value FROM settings WHERE key = 'separation.shifts'", [], |r| r.get::<_, String>(0)).ok().and_then(|v| v.parse().ok());
        let n = conn
            .query_row("SELECT value FROM settings WHERE key = 'separation.model_norm'", [], |r| r.get::<_, String>(0))
            .map(|v| v == "builtin")
            .unwrap_or(false);
        (c, s, n)
    };
    let out_dir = custom
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| app.path().app_data_dir().expect("data dir").join("exports"));
    std::fs::create_dir_all(&out_dir).ok();
    let audio = PathBuf::from(&path);
    let shifts = shifts.or(shifts_setting).unwrap_or(1).clamp(0, 4);
    let overlap = overlap.unwrap_or(0.75).clamp(0.25, 0.875);
    tauri::async_runtime::spawn_blocking(move || run_separation(Some(&app), &p, &audio, &out_dir, shifts, overlap, builtin_norm))
        .await
        .map_err(|e| AppError { code: "separation".into(), message: format!("分离任务异常: {e}") })?
        .map_err(|e| AppError { code: "separation".into(), message: format!("{e:#}") })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub draft: DrumScore,
    pub bpm: Option<f64>,
    pub beats: usize,
    pub onsets: usize,
}

#[tauri::command]
pub async fn transcribe_run(
    assets: State<'_, crate::assets::AssetRoot>,
    drums_path: String,
    mix_path: Option<String>,
    sigma: f64,
    share: f64,
    min_gap_ms: u32,
    grid: u32,
) -> CmdResult<TranscribeResult> {
    let root = assets.0.clone();
    let drums = PathBuf::from(&drums_path);
    let mix = mix_path.map(PathBuf::from);
    tauri::async_runtime::spawn_blocking(move || run_transcribe(&root, &drums, mix.as_deref(), sigma, share, min_gap_ms, grid))
        .await
        .map_err(|e| AppError { code: "transcribe".into(), message: format!("转录任务异常: {e}") })?
        .map_err(|e| AppError { code: "transcribe".into(), message: format!("{e:#}") })
}

fn run_transcribe(
    asset_root: &Path,
    drums: &Path,
    mix: Option<&Path>,
    sigma: f64,
    share: f64,
    min_gap_ms: u32,
    grid: u32,
) -> Result<TranscribeResult> {
    const SR: u32 = 44100;
    let st = decode_file_stereo(drums, SR).context("decode drums")?;
    let mono: Vec<f32> = st.left.iter().zip(&st.right).map(|(a, b)| (a + b) * 0.5).collect();
    // beat grid prefers the full mix (Beat This is unreliable on isolated drums)
    let grid_src = mix.filter(|p| p.exists()).unwrap_or(drums);
    let (analysis, _, _) = analyze_audio_full(grid_src, &model_dir(asset_root))?;
    let params = TranscribeParams { sigma: sigma as f32, share: share as f32, min_gap_ms, grid };
    let draft = draft_transcribe(&mono, SR, &analysis.beats, analysis.bpm.unwrap_or(100.0), &params);
    let onsets = draft.tracks.iter().map(|t| t.events.len()).sum::<usize>();
    Ok(TranscribeResult { draft, bpm: analysis.bpm, beats: analysis.beats.len(), onsets })
}

pub fn run_separation(app: Option<&tauri::AppHandle>, model: &Path, audio: &Path, out_dir: &Path, shifts: usize, overlap: f64, builtin_norm: bool) -> Result<SeparationResult> {
    const SR: u32 = 44100;
    let st = decode_file_stereo(audio, SR).context("decode audio")?;
    let n = st.left.len();
    let duration = n as f64 / SR as f64;

    let env = ort_env()?;
    // leave CPU headroom for the UI/audio threads: ORT defaults to all cores
    let cores = std::thread::available_parallelism().map(|v| v.get()).unwrap_or(4);
    let intra = (cores.max(2) / 2).to_string();
    // with_config_entry's error carries the non-Send builder, so it cannot use `?` into anyhow
    let builder = Session::builder(env)?;
    let builder = match builder.with_config_entry("session.intra_op.num_threads", &intra) {
        Ok(b) => b,
        Err(e) => anyhow::bail!("ort session options: {e:?}"),
    };
    let mut builder = match builder.with_config_entry("session.inter_op.num_threads", "1") {
        Ok(b) => b,
        Err(e) => anyhow::bail!("ort session options: {e:?}"),
    };
    let mut session = builder.commit_from_file(model)?;
    let in_name = session.inputs()[0].name().to_string();
    let fixed_len: Option<usize> = match session.inputs()[0].dtype() {
        ort::value::ValueType::Tensor { shape, .. } => {
            let d = shape[shape.len() - 1];
            if d > 0 { Some(d as usize) } else { None }
        }
        _ => None,
    };

    // build interleaved [1,2,S] input(s)
    let run_chunk = |sess: &mut Session, left: &[f32], right: &[f32]| -> Result<Vec<f32>> {
        let s = left.len();
        let mut data = vec![0.0f32; 2 * s];
        for i in 0..s {
            data[2 * i] = left[i];
            data[2 * i + 1] = right[i];
        }
        let tensor = ort::value::Tensor::from_array(([1, 2, s], data))?;
        let outs = sess.run(ort::inputs![in_name.as_str() => tensor])?;
        let (_, flat) = outs[0].try_extract_tensor::<f32>()?;
        Ok(flat.to_vec())
    };

    // official demucs preprocessing: normalize mix by mono-ref mean/std, denormalize stems after.
    // Exports that bake the normalization into the graph (e.g. StemSplitio htdemucs_ft) must skip
    // this — applying it twice audibly degrades the stem. Controlled by `separation.model_norm`.
    let mono_ref: Vec<f32> = st.left.iter().zip(&st.right).map(|(a, b)| (a + b) * 0.5).collect();
    let (mean, std): (f64, f64) = if builtin_norm {
        (0.0, 1.0)
    } else {
        let nref = mono_ref.len().max(1) as f64;
        let mean = mono_ref.iter().map(|x| *x as f64).sum::<f64>() / nref;
        let var = mono_ref.iter().map(|x| { let d = *x as f64 - mean; d * d }).sum::<f64>() / nref;
        (mean, var.sqrt().max(1e-8))
    };

    // Demucs-family ONNX exports reshape internally to fixed 7.8 s segments; even
    // "dynamic" exports reject arbitrary lengths (Reshape error), so always feed
    // native-length segments. Accuracy-first (user: 准不要求快): 75% overlap-add plus
    // deterministic test-time shifts (demucs `--shifts`): several offset passes are
    // averaged, cancelling seam artifacts and stabilising onset edges.
    let len = fixed_len.unwrap_or(44100 * 78 / 10);
    let hop = ((len as f64 * (1.0 - overlap)).round() as usize).max(1);
    let offsets: Vec<usize> = [0.0f64, 0.41, 0.83, 1.27, 1.73][..=shifts.min(4)]
        .iter()
        .map(|s| (*s * 44100.0) as usize)
        .collect();
    let segs_per_pass = if n == 0 { 1 } else { (n.saturating_sub(len)) / hop + 1 };
    let total_units = offsets.len() * segs_per_pass;
    let mut unit = 0usize;
    let mut acc_l = vec![0.0f64; n];
    let mut acc_r = vec![0.0f64; n];
    let mut weight = vec![0.0f64; n];
    for off in &offsets {
        let off = *off;
        let sl: Vec<f32> = (0..n).map(|i| st.left.get(i + off).copied().unwrap_or(0.0)).collect();
        let srch: Vec<f32> = (0..n).map(|i| st.right.get(i + off).copied().unwrap_or(0.0)).collect();
        let mut start = 0usize;
        loop {
            if let Some(a) = app {
                let _ = a.emit("separation://progress", serde_json::json!({ "done": unit, "total": total_units }));
            }
            unit += 1;
            let end = (start + len).min(n);
            let mut l = sl[start..end].to_vec();
            let mut r = srch[start..end].to_vec();
            l.resize(len, 0.0);
            r.resize(len, 0.0);
            for x in l.iter_mut() { *x = ((*x as f64 - mean) / std) as f32; }
            for x in r.iter_mut() { *x = ((*x as f64 - mean) / std) as f32; }
            let flat = run_chunk(&mut session, &l, &r)?;
            let (mut dl, mut dr) = pick_drums_owned(&flat, len)?;
            for x in dl.iter_mut() { *x = *x * std as f32 + mean as f32; }
            for x in dr.iter_mut() { *x = *x * std as f32 + mean as f32; }
            for i in 0..(end - start) {
                let j = start + i + off;
                if j >= n {
                    break;
                }
                acc_l[j] += dl[i] as f64;
                acc_r[j] += dr[i] as f64;
                weight[j] += 1.0;
            }
            if end >= n {
                break;
            }
            start += hop;
        }
    }
    let drums: (Vec<f32>, Vec<f32>) = (
        acc_l.iter().zip(&weight).map(|(v, w)| (v / w.max(1.0)) as f32).collect(),
        acc_r.iter().zip(&weight).map(|(v, w)| (v / w.max(1.0)) as f32).collect(),
    );

    // write drums stem wav + keep mono mix for the later transcription beat grid
    std::fs::create_dir_all(out_dir).ok();
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let drums_path = out_dir.join(format!("drums_{stamp}.wav"));
    write_wav_stereo(&drums_path, &drums.0, &drums.1, st.sample_rate)?;
    let mix_path = out_dir.join(format!("mix_{stamp}.wav"));
    write_wav_stereo(&mix_path, &mono_ref, &mono_ref, st.sample_rate)?;

    Ok(SeparationResult {
        drums_path: drums_path.display().to_string(),
        mix_path: mix_path.display().to_string(),
        duration,
    })
}

/// Extract drums stem from flat model output. Handles [1,4,2,S] (4-stem) and [1,2,S].
fn pick_drums_owned(flat: &[f32], n: usize) -> Result<(Vec<f32>, Vec<f32>)> {
    let total = flat.len();
    if total == 4 * 2 * n {
        // [1,4,2,S]: sources order drums,bass,other,vocals
        let mut l = Vec::with_capacity(n);
        let mut r = Vec::with_capacity(n);
        for i in 0..n {
            l.push(flat[2 * i]);
            r.push(flat[2 * i + 1]);
        }
        Ok((l, r))
    } else if total == 2 * n {
        let mut l = Vec::with_capacity(n);
        let mut r = Vec::with_capacity(n);
        for i in 0..n {
            l.push(flat[2 * i]);
            r.push(flat[2 * i + 1]);
        }
        Ok((l, r))
    } else if total == 4 * 2 * n / 2 {
        anyhow::bail!("unexpected output length {} for input {n}", total);
    } else {
        // [1,4,S] mono-stems or [1,S]: fallback mono
        if total == 4 * n {
            let l: Vec<f32> = flat[..n].to_vec();
            Ok((l.clone(), l))
        } else if total == n {
            Ok((flat.to_vec(), flat.to_vec()))
        } else {
            anyhow::bail!("cannot interpret model output length {total} for {n} samples; check export layout")
        }
    }
}

/// EXPERIMENTAL: spectral-flux onsets + 3-band classification snapped to beat grid.
#[derive(Clone, Copy)]
pub struct TranscribeParams {
    pub sigma: f32,
    pub share: f32,
    pub min_gap_ms: u32,
    pub grid: u32,
}

impl Default for TranscribeParams {
    fn default() -> Self {
        Self { sigma: 1.6, share: 0.40, min_gap_ms: 70, grid: 16 }
    }
}

fn draft_transcribe(mono: &[f32], sr: u32, beats: &[f64], bpm: f64, p: &TranscribeParams) -> DrumScore {
    use realfft::{num_complex::Complex, RealFftPlanner};
    const FFT: usize = 1024;
    const HOP: usize = 256;
    let mut planner = RealFftPlanner::new();
    let rfft = planner.plan_fft_forward(FFT);
    let n_frames = mono.len().saturating_sub(FFT) / HOP;
    let mut flux_b: Vec<[f32; 3]> = vec![[0.0; 3]; n_frames];
    let mut prev = vec![0.0f32; FFT / 2 + 1];
    let mut buf = vec![0.0f32; FFT];
    let mut spec = vec![Complex::new(0.0, 0.0); FFT / 2 + 1];
    let hann: Vec<f32> = (0..FFT).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT - 1) as f32).cos()).collect();
    let bin_hz = sr as f32 / FFT as f32;
    for f in 0..n_frames {
        let s = f * HOP;
        for i in 0..FFT {
            buf[i] = mono.get(s + i).copied().unwrap_or(0.0) * hann[i];
        }
        let _ = rfft.process(&mut buf, &mut spec);
        let mut fb = [0.0f32; 3];
        for (k, c) in spec.iter().enumerate() {
            let mag = c.norm();
            let hz = k as f32 * bin_hz;
            let diff = (mag - prev[k]).max(0.0);
            if hz < 200.0 {
                fb[0] += diff;
            } else if hz < 4000.0 {
                fb[1] += diff;
            } else if hz < 12000.0 {
                fb[2] += diff;
            }
            prev[k] = mag;
        }
        flux_b[f] = fb;
    }
    // per-band adaptive peak pick: each band yields its own instrument onsets,
    // requiring band dominance at the peak to suppress leakage misclassification
    let gap = p.min_gap_ms as f64 / 1000.0;
    let min_gap: [f64; 3] = [gap * 1.3, gap, gap * 0.7];
    let share_min: [f32; 3] = [p.share + 0.05, p.share, p.share - 0.05];
    let mut onsets: Vec<(f64, usize, f32)> = Vec::new();
    for band in 0..3usize {
        let series: Vec<f32> = flux_b.iter().map(|x| x[band]).collect();
        let m = series.iter().sum::<f32>() / series.len().max(1) as f32;
        let v = series.iter().map(|x| (x - m) * (x - m)).sum::<f32>() / series.len().max(1) as f32;
        let thr = (m + v.sqrt() * p.sigma).max(m * 2.0 + 1e-6);
        let mut last_t = f64::NEG_INFINITY;
        for f in 1..n_frames.saturating_sub(1) {
            if series[f] > thr && series[f] >= series[f - 1] && series[f] > series[f + 1] {
                let total = flux_b[f][0] + flux_b[f][1] + flux_b[f][2];
                if total <= 1e-6 || flux_b[f][band] / total < share_min[band] {
                    continue;
                }
                let t = (f * HOP) as f64 / sr as f64;
                if t - last_t < min_gap[band] {
                    continue;
                }
                last_t = t;
                onsets.push((t, band, series[f] / thr));
            }
        }
    }
    onsets.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    // grid: N-th notes from detected bpm, phase from first beat
    let tempo = bpm.clamp(40.0, 220.0);
    let spb = 60.0 / tempo;
    let s16 = spb / (p.grid.clamp(4, 32) as f64 / 4.0);
    let phase = beats.first().copied().unwrap_or(0.0);
    let mut tracks: Vec<(Instrument, Vec<DrumEvent>)> = Vec::new();
    let mut max_pos = 0u32;
    for (t, band, strength) in &onsets {
        let rel = t - phase;
        if rel < -s16 * 0.5 {
            continue;
        }
        let pos = (rel / s16).round() as i64;
        if pos < 0 {
            continue;
        }
        let pos = pos as u32;
        max_pos = max_pos.max(pos);
        let inst = match band {
            0 => Instrument::Kick,
            2 => Instrument::HiHatClosed,
            _ => Instrument::Snare,
        };
        let entry = tracks.iter_mut().find(|(i, _)| *i == inst);
        let vel = (0.35 + 0.15 * strength.min(4.0)).clamp(0.35, 1.0);
        let ev = DrumEvent { position: pos, velocity: (vel * 100.0).round() / 100.0, articulation: Articulation::Normal, sticking: None };
        match entry {
            Some((_, evs)) => evs.push(ev),
            None => tracks.push((inst, vec![ev])),
        }
    }
    for (_, evs) in tracks.iter_mut() {
        evs.sort_by_key(|e| e.position);
        evs.dedup_by_key(|e| e.position);
    }
    let measures = (max_pos / 16 + 2).max(1);
    DrumScore {
        title: "分离草稿（实验）".into(),
        tempo: (tempo * 2.0).round() / 2.0,
        time_signature: [4, 4],
        measures,
        resolution: 4,
        tracks: tracks
            .into_iter()
            .map(|(instrument, events)| DrumTrack { instrument, events })
            .collect(),
        metronome_freq: None,
    }
}
