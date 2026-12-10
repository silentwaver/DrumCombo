use anyhow::{Context, Result};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

/// Decoded mono f32 sample at device sample rate.
pub struct Sample {
    pub data: Vec<f32>,
}

pub struct SamplePool {
    names: Vec<String>,
    index: HashMap<String, u32>,
    samples: Vec<Sample>,
}

impl SamplePool {
    pub fn from_map(mut map: HashMap<String, Sample>) -> Arc<Self> {
        let mut names: Vec<String> = map.keys().cloned().collect();
        names.sort();
        let mut index = HashMap::new();
        let mut samples = Vec::with_capacity(names.len());
        for (id, name) in names.iter().enumerate() {
            index.insert(name.clone(), id as u32);
            samples.push(map.remove(name).expect("key"));
        }
        Arc::new(SamplePool { names, index, samples })
    }

    pub fn id_of(&self, name: &str) -> Option<u32> {
        self.index.get(name).copied()
    }

    pub fn len_of(&self, id: u32) -> usize {
        self.samples.get(id as usize).map(|s| s.data.len()).unwrap_or(0)
    }

    pub fn frame_of(&self, id: u32, pos: usize) -> f32 {
        self.samples
            .get(id as usize)
            .and_then(|s| s.data.get(pos).copied())
            .unwrap_or(0.0)
    }

    pub fn names(&self) -> Vec<String> {
        self.names.clone()
    }
}

/// Decode an audio file (mp3/wav/flac/ogg) to f32 and linearly resample to `target_sr`.
pub fn decode_file(path: &Path, target_sr: u32) -> Result<Sample> {
    let file = std::fs::File::open(path).with_context(|| path.display().to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let probe = symphonia::default::get_probe();
    let hinted = symphonia::core::probe::Hint::new();
    let probed = probe
        .format(&hinted, mss, &FormatOptions::default(), &MetadataOptions::default())
        .context("probe format")?;

    let track = probed.format.default_track().context("no track")?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .context("new decoder")?;

    let mut out: Vec<f32> = Vec::new();
    let mut channels = 1usize;
    let mut source_sr = target_sr;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut format = probed.format;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                source_sr = spec.rate;
                channels = spec.channels.count();
                if sample_buf.is_none() {
                    sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
                }
                if let Some(buf) = sample_buf.as_mut() {
                    buf.copy_interleaved_ref(decoded);
                    out.extend_from_slice(buf.samples());
                }
            }
            Err(symphonia::core::errors::Error::DecodeError(_)) => continue,
            Err(_) => break,
        }
    }

    if out.is_empty() {
        anyhow::bail!("decoded zero frames: {}", path.display());
    }

    let frames = out.len() / channels;
    let mono: Vec<f32> = if channels == 1 {
        out
    } else {
        (0..frames)
            .map(|i| out[i * channels..(i + 1) * channels].iter().sum::<f32>() / channels as f32)
            .collect()
    };

    let data = if source_sr == target_sr {
        mono
    } else {
        resample_linear(&mono, source_sr, target_sr)
    };
    Ok(Sample { data })
}

pub fn resample_linear(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if input.is_empty() || from == to {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let out_len = ((input.len() as f64) / ratio).ceil() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src = i as f64 * ratio;
        let i0 = src.floor() as usize;
        let i1 = (i0 + 1).min(input.len() - 1);
        let frac = (src - i0 as f64) as f32;
        out.push(input[i0.min(input.len() - 1)] * (1.0 - frac) + input[i1] * frac);
    }
    out
}

/// Synthesize a short click: sine at `freq` Hz, exponential decay, 60 ms.
pub fn synth_click(freq: f32, sr: u32) -> Sample {
    let len = (sr as f64 * 0.06) as usize;
    let mut data = Vec::with_capacity(len);
    for i in 0..len {
        let t = i as f32 / sr as f32;
        let env = (-t * 60.0).exp();
        // short attack to avoid click artifacts
        let atk = (i as f32 / (sr as f32 * 0.001)).min(1.0);
        data.push((2.0 * std::f32::consts::PI * freq * t).sin() * env * atk * 0.5);
    }
    Sample { data }
}

/// Build the metronome/drum sample pool for the given asset root and device rate.
pub fn build_pool(asset_root: &Path, sr: u32) -> Arc<SamplePool> {
    let mut samples = HashMap::new();

    // synthesized electronic clicks
    samples.insert("click_strong".to_string(), synth_click(1400.0, sr));
    samples.insert("click_normal".to_string(), synth_click(900.0, sr));

    // timer voice samples
    let timer_dir = asset_root.join("audio/original/variants/timer");
    for (name, file) in [("timer_strong", "strong.mp3"), ("timer_normal", "normal.mp3")] {
        match decode_file(&timer_dir.join(file), sr) {
            Ok(s) => {
                samples.insert(name.to_string(), s);
            }
            Err(e) => log::warn!("decode {file} failed: {e:#}"),
        }
    }

    // voice counting (one..four), man & woman
    for (gender, dir) in [("man", "timer_man"), ("woman", "timer_woman")] {
        let base = asset_root.join("audio/voice").join(dir);
        for (idx, word) in ["one", "two", "three", "four"].iter().enumerate() {
            match decode_file(&base.join(format!("{word}.mp3")), sr) {
                Ok(s) => {
                    samples.insert(format!("voice_{gender}_{}", idx + 1), s);
                }
                Err(e) => log::warn!("decode voice {gender}/{word} failed: {e:#}"),
            }
        }
    }

    // drum kit (phase 2: preview + score playback groundwork)
    let variants = asset_root.join("audio/original/variants");
    let drums = [
        ("kick", "kick/kick_1.mp3"),
        ("kick_alt", "kick/kick_2.mp3"),
        ("snare", "snare/snare_normal_1.mp3"),
        ("snare_strong", "snare/snare_strong_1.mp3"),
        ("snare_ghost", "snare/snare_cross_1.mp3"),
        ("hat_closed", "hat/HH_1.mp3"),
        ("hat_open", "hat/open_HH_1.mp3"),
        ("hat_pedal", "hat/HH_Pedal1.mp3"),
        ("tom_high", "tom/high_tom_1.mp3"),
        ("tom_mid", "tom/mid_tom_1.mp3"),
        ("tom_floor", "tom/floor_tom_1.mp3"),
        ("crash", "crash/crash_1.mp3"),
        ("ride", "ride/ride_1.mp3"),
        ("ride_bell", "ride/ride_bell_1.mp3"),
        ("splash", "other/splash_1.mp3"),
        ("cowbell", "other/cow_bell_1.mp3"),
    ];
    for (name, rel) in drums {
        match decode_file(&variants.join(rel), sr) {
            Ok(s) => {
                samples.insert(name.to_string(), s);
            }
            Err(e) => log::warn!("decode drum {name} failed: {e:#}"),
        }
    }

    log::info!("sample pool built: {} samples @ {} Hz", samples.len(), sr);
    SamplePool::from_map(samples)
}

/// Stereo decode (for source separation input).
pub struct StereoSample {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub sample_rate: u32,
}

pub fn decode_file_stereo(path: &std::path::Path, target_sr: u32) -> anyhow::Result<StereoSample> {
    use symphonia::core::meta::MetadataOptions;
    let file = std::fs::File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let probed = symphonia::default::get_probe()
        .format(&Default::default(), mss, &FormatOptions::default(), &MetadataOptions::default())?;
    let track = probed.format.default_track().context("no track")?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
    let mut format = probed.format;
    let mut out: Vec<f32> = Vec::new();
    let mut channels = 1usize;
    let mut source_sr = target_sr;
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                source_sr = spec.rate;
                channels = spec.channels.count();
                if buf.is_none() {
                    buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
                }
                if let Some(b) = buf.as_mut() {
                    b.copy_interleaved_ref(decoded);
                    out.extend_from_slice(b.samples());
                }
            }
            Err(_) => break,
        }
    }
    anyhow::ensure!(!out.is_empty(), "decoded zero frames");
    let frames = out.len() / channels;
    let (mut l, mut r): (Vec<f32>, Vec<f32>) = if channels >= 2 {
        (
            (0..frames).map(|i| out[i * channels]).collect(),
            (0..frames).map(|i| out[i * channels + 1]).collect(),
        )
    } else {
        (out.clone(), out.clone())
    };
    if source_sr != target_sr {
        l = resample_linear(&l, source_sr, target_sr);
        r = resample_linear(&r, source_sr, target_sr);
    }
    Ok(StereoSample { left: l, right: r, sample_rate: target_sr })
}

/// Write stereo f32 as 16-bit WAV.
pub fn write_wav_stereo(path: &std::path::Path, left: &[f32], right: &[f32], sr: u32) -> std::io::Result<()> {
    let n = left.len().min(right.len());
    let data_bytes = n * 4;
    let mut f = Vec::with_capacity(44 + data_bytes);
    f.extend_from_slice(b"RIFF");
    f.extend_from_slice(&(36 + data_bytes as u32).to_le_bytes());
    f.extend_from_slice(b"WAVEfmt ");
    f.extend_from_slice(&16u32.to_le_bytes());
    f.extend_from_slice(&1u16.to_le_bytes());
    f.extend_from_slice(&2u16.to_le_bytes());
    f.extend_from_slice(&sr.to_le_bytes());
    f.extend_from_slice(&(sr * 4).to_le_bytes());
    f.extend_from_slice(&4u16.to_le_bytes());
    f.extend_from_slice(&16u16.to_le_bytes());
    f.extend_from_slice(b"data");
    f.extend_from_slice(&(data_bytes as u32).to_le_bytes());
    for i in 0..n {
        f.extend_from_slice(&((left[i].clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
        f.extend_from_slice(&((right[i].clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    std::fs::write(path, f)
}
