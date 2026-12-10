//! Phase 5 probe v2: grid-search Beat This preprocessing hypotheses.
//!
//! Model I/O already confirmed:
//!   input  "spect": f32 [1, frames, 128]
//!   output "beat"/"downbeat": f32 [1, frames] LOGITS (threshold > 0.0 = sigmoid > 0.5)
//! Postprocessing per official/beat-this Rust port:
//!   peaks = local maxima in ±3-frame window with logit > 0, dedup adjacent, time = frame / 50 fps
//!
//! This probe varies: padding (zero/reflect) x spectrum (magnitude/power) x log formula (4)
//! and reports beat detection recall/precision against a synthetic 120 BPM click track.

use anyhow::{Context, Result};
use ort::session::Session;
use realfft::{num_complex::Complex, RealFftPlanner};
use std::path::PathBuf;

const SR: usize = 22050;
const FFT: usize = 1024;
const HOP: usize = 441;
const MEL_BINS: usize = 128;
const FREQ_BINS: usize = FFT / 2 + 1; // 513
const FPS: f64 = SR as f64 / HOP as f64; // 50.0

fn model_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("assets/models/beat_this")
}

fn load_f32(path: PathBuf) -> Result<Vec<f32>> {
    let bytes = std::fs::read(&path).with_context(|| path.display().to_string())?;
    Ok(bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
}

fn synth_clicks(duration_s: f64, period_s: f64) -> Vec<f32> {
    let n = (duration_s * SR as f64) as usize;
    let mut audio = vec![0.0f32; n];
    let mut t = 0.0f64;
    let mut idx = 0usize;
    while t < duration_s {
        let start = (t * SR as f64) as usize;
        let accent = idx % 4 == 0;
        let freq = if accent { 1500.0 } else { 900.0 };
        let len = ((if accent { 0.012 } else { 0.008 }) * SR as f64) as usize;
        for i in 0..len {
            let ti = i as f32 / SR as f32;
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

fn pad(audio: &[f32], reflect: bool) -> Vec<f32> {
    let half = FFT / 2;
    let n = audio.len();
    let mut padded = Vec::with_capacity(n + 2 * half);
    if reflect {
        // librosa pad_mode="reflect": mirror around edge samples (x[1..=half] reversed, x, x[n-2..] reversed)
        for i in (1..=half).rev() {
            padded.push(audio[i.min(n - 1)]);
        }
        padded.extend_from_slice(audio);
        for i in 0..half {
            padded.push(audio[n.saturating_sub(2 + i)]);
        }
    } else {
        padded.extend(vec![0.0; half]);
        padded.extend_from_slice(audio);
        padded.extend(vec![0.0; half]);
    }
    padded
}

fn stft(audio: &[f32], hann: &[f32], reflect: bool, power: bool) -> Vec<Vec<f32>> {
    let padded = pad(audio, reflect);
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
        out.push(
            spec.iter()
                .map(|c| if power { c.norm_sqr() } else { c.norm() })
                .collect(),
        );
    }
    out
}

fn mel_log(mags: &[Vec<f32>], mel: &[f32], log_fn: fn(f32) -> f32) -> Vec<f32> {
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
            feats[f * MEL_BINS + m] = log_fn(sum);
        }
    }
    feats
}

/// Official postprocessing: logit > 0, max in ±3 window, dedup adjacent (running mean), fps=50.
fn find_peaks(logits: &[f32]) -> Vec<f64> {
    let len = logits.len();
    let mut peaks = Vec::new();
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
    // dedup adjacent with running mean
    let mut dedup: Vec<f64> = Vec::new();
    let mut group: Vec<usize> = Vec::new();
    for (idx, &p) in peaks.iter().enumerate() {
        if let Some(&prev) = group.last() {
            if p - prev <= 1 {
                group.push(p);
                continue;
            }
        }
        if !group.is_empty() {
            dedup.push(group.iter().sum::<usize>() as f64 / group.len() as f64);
        }
        group = vec![p];
        let _ = idx;
    }
    if !group.is_empty() {
        dedup.push(group.iter().sum::<usize>() as f64 / group.len() as f64);
    }
    dedup.iter().map(|f| f / FPS).collect()
}

struct VariantResult {
    name: String,
    matched: usize,
    truth: usize,
    detected: usize,
    mean_err_ms: f64,
    max_logit: f32,
}

fn main() -> Result<()> {
    let dir = model_dir();
    let hann = load_f32(dir.join("hann.f32"))?;
    let mel = load_f32(dir.join("mel.f32"))?;
    anyhow::ensure!(hann.len() == FFT && mel.len() == FREQ_BINS * MEL_BINS);

    let env = ort::init().build().context("ort environment")?;
    let mut session = Session::builder(&env)?
        .commit_from_file(dir.join("small0.onnx"))?;
    let input_name = session.inputs()[0].name().to_string();

    let duration = 10.0;
    let period = 0.5;
    let audio = synth_clicks(duration, period);
    let truth: Vec<f64> = (0..20).map(|k| k as f64 * period).filter(|t| *t < duration).collect();

    let log_fns: Vec<(&str, fn(f32) -> f32)> = vec![
        ("ln(x+1e-6)", |x| (x + 1e-6).ln()),
        ("ln(x+1e-5)", |x| (x + 1e-5).ln()),
        ("log10(x+1e-6)", |x| (x + 1e-6).log10()),
        ("ln(1+1000x)", |x| (1.0 + 1000.0 * x).ln()),
    ];

    let mut results = Vec::new();
    for &(pad_name, reflect) in [("zero-pad", false), ("reflect-pad", true)].iter() {
        for &(spec_name, power) in [("mag", false), ("power", true)].iter() {
            let mags = stft(&audio, &hann, reflect, power);
            let frames = mags.len();
            for (log_name, log_fn) in &log_fns {
                let feats = mel_log(&mags, &mel, *log_fn);
                let tensor = ort::value::Tensor::from_array(([1, frames, MEL_BINS], feats))?;
                let outputs = session.run(ort::inputs![input_name.as_str() => tensor])?;
                let (_, beat) = outputs["beat"].try_extract_tensor::<f32>()?;
                let max_logit = beat.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
                let detected = find_peaks(beat);

                let mut matched = 0;
                let mut errs = Vec::new();
                for &t in &detected {
                    if let Some(e) = truth.iter().map(|x| (x - t).abs()).min_by(|a, b| a.partial_cmp(b).unwrap()) {
                        if e < 0.05 {
                            matched += 1;
                            errs.push(e);
                        }
                    }
                }
                let mean_err = if errs.is_empty() { f64::NAN } else { errs.iter().sum::<f64>() / errs.len() as f64 };
                results.push(VariantResult {
                    name: format!("{pad_name} | {spec_name} | {log_name}"),
                    matched,
                    truth: truth.len(),
                    detected: detected.len(),
                    mean_err_ms: mean_err * 1000.0,
                    max_logit,
                });
            }
        }
    }

    println!("== Beat This probe v2: preprocessing grid ==");
    println!("truth: {} beats @120BPM, 10s click track\n", truth.len());
    println!("{:<38} {:>8} {:>9} {:>10} {:>9}", "variant", "matched", "detected", "mean_err", "max_logit");
    let mut sorted = results;
    sorted.sort_by_key(|r| std::cmp::Reverse(r.matched));
    for r in &sorted {
        println!(
            "{:<38} {:>5}/{} {:>9} {:>7.1}ms {:>9.3}",
            r.name, r.matched, r.truth, r.detected, r.mean_err_ms, r.max_logit
        );
    }
    let best = &sorted[0];
    println!("\nBEST: {}", best.name);
    if best.matched as f64 >= best.truth as f64 * 0.9 && best.detected == best.matched {
        println!("PROBE PASS: use this preprocessing (perfect recall & precision)");
    } else if best.matched as f64 >= best.truth as f64 * 0.8 {
        println!("PROBE NEAR-PASS: good recall, investigate extra/missing peaks");
    } else {
        println!("PROBE FAIL: all variants weak; reconsider mel layout ([128,513]) or amplitude scaling");
    }
    Ok(())
}
