//! Standard MIDI File (SMF) import -> DrumScore.
//! Supports format 0/1, PPQ division, tempo from first ff51 (default 120),
//! drum channel (10, index 9) or GM-mapped notes on any channel when no channel-10 notes exist.
//! Files that keep the SMF default tempo stamp (500000 uspq) but write a real-time-proportional
//! tick grid (some transcription tools) get their beat period estimated from onset intervals,
//! the same way score editors recover the intended tempo; other files use the stamp as-is.

use super::{Articulation, DrumEvent, DrumScore, DrumTrack, Instrument};
use anyhow::{bail, Context, Result};

struct MidiNote {
    tick: u64,
    note: u8,
    velocity: u8,
    channel: u8,
}

pub fn parse_midi_file(path: &std::path::Path, resolution: u32) -> Result<DrumScore> {
    let bytes = std::fs::read(path).with_context(|| path.display().to_string())?;
    parse_midi(&bytes, resolution)
}

pub fn parse_midi(bytes: &[u8], resolution: u32) -> Result<DrumScore> {
    if bytes.len() < 14 || &bytes[0..4] != b"MThd" {
        bail!("not a standard MIDI file (missing MThd)");
    }
    let division = u16::from_be_bytes([bytes[12], bytes[13]]);
    if division & 0x8000 != 0 {
        bail!("SMPTE-time MIDI files are not supported (PPQ only)");
    }
    let division = division as u64;

    let mut pos = 14;
    let mut notes: Vec<MidiNote> = Vec::new();
    let mut tempo_uspq: u64 = 500_000; // 120 BPM default

    while pos + 8 <= bytes.len() {
        if &bytes[pos..pos + 4] != b"MTrk" {
            // skip unknown chunk
            let len = u32::from_be_bytes([bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]]) as usize;
            pos += 8 + len;
            continue;
        }
        let len = u32::from_be_bytes([bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]]) as usize;
        let end = (pos + 8 + len).min(bytes.len());
        let mut p = pos + 8;
        let mut tick: u64 = 0;
        let mut running: u8 = 0;

        while p < end {
            let (delta, np) = read_var(bytes, p)?;
            p = np;
            tick += delta;
            let status = bytes[p];
            if status & 0x80 != 0 {
                running = status;
                p += 1;
            }
            let kind = running & 0xF0;
            let channel = running & 0x0F;
            match kind {
                0x80 | 0x90 => {
                    let note = bytes[p];
                    let vel = bytes[p + 1];
                    p += 2;
                    if kind == 0x90 && vel > 0 {
                        notes.push(MidiNote { tick, note, velocity: vel, channel });
                    }
                }
                0xA0 | 0xB0 | 0xE0 => p += 2,
                0xC0 | 0xD0 => p += 1,
                0xF0 => {
                    if running == 0xFF {
                        let _meta = bytes[p];
                        p += 1;
                        let (mlen, np2) = read_var(bytes, p)?;
                        p = np2;
                        if _meta == 0x51 && mlen == 3 {
                            tempo_uspq = ((bytes[p] as u64) << 16) | ((bytes[p + 1] as u64) << 8) | bytes[p + 2] as u64;
                        }
                        p += mlen as usize;
                    } else {
                        // sysex / escape: length-prefixed
                        let (mlen, np2) = read_var(bytes, p)?;
                        p = np2 + mlen as usize;
                    }
                }
                _ => bail!("unsupported MIDI event {running:#04x} at offset {p}"),
            }
        }
        pos = end;
    }

    if notes.is_empty() {
        bail!("MIDI 文件中没有音符事件");
    }

    let mut all_ticks: Vec<u64> = notes.iter().map(|n| n.tick).collect();
    all_ticks.sort_unstable();
    all_ticks.dedup();

    // drum channel preference: channel 9 (1-based 10); fallback: all channels
    let has_drum_ch = notes.iter().any(|n| n.channel == 9);
    let notes: Vec<&MidiNote> = if has_drum_ch {
        notes.iter().filter(|n| n.channel == 9).collect()
    } else {
        notes.iter().collect()
    };

    let tempo_of = |beat: f64| 60_000_000.0 * division as f64 / (beat * tempo_uspq.max(1) as f64);
    let mut beat_ticks = division as f64;
    if tempo_uspq == 500_000 {
        if let Some(p) = estimate_beat_ticks(&all_ticks, division) {
            beat_ticks = p;
        }
    }
    // fold octaves so the recovered tempo lands in a playable range
    while tempo_of(beat_ticks) > 200.0 {
        beat_ticks *= 2.0;
    }
    while beat_ticks > 1.0 && tempo_of(beat_ticks) < 60.0 {
        beat_ticks /= 2.0;
    }
    let tempo = tempo_of(beat_ticks);
    let cells_per_quarter = resolution as u64;

    let mut tracks_map: Vec<(Instrument, Vec<DrumEvent>)> = Vec::new();
    let mut max_pos = 0u32;
    for n in notes {
        let Some((inst, accent)) = drum_instrument(n.note, n.velocity) else { continue };
        let pos = ((n.tick as f64 * cells_per_quarter as f64) / beat_ticks).round() as u32;
        max_pos = max_pos.max(pos);
        let entry = tracks_map.iter_mut().find(|(i, _)| *i == inst);
        let ev = DrumEvent {
            position: pos,
            velocity: if accent { 1.0 } else { 0.75 },
            articulation: if accent { Articulation::Accent } else { Articulation::Normal },
            sticking: None,
        };
        match entry {
            Some((_, evs)) => evs.push(ev),
            None => tracks_map.push((inst, vec![ev])),
        }
    }
    if tracks_map.is_empty() {
        bail!("MIDI 中没有可映射到鼓件的音符（需 GM 鼓映射范围内的 note）");
    }
    for (_, evs) in tracks_map.iter_mut() {
        evs.sort_by_key(|e| e.position);
        evs.dedup_by_key(|e| e.position);
    }
    tracks_map.sort_by_key(|(i, _)| crate::score::instrument_rank(*i));

    let cells_per_measure = resolution * 4; // 4/4
    let measures = (max_pos / cells_per_measure + 1).max(1);

    Ok(DrumScore {
        title: String::new(),
        tempo: tempo.clamp(30.0, 300.0),
        time_signature: [4, 4],
        measures,
        resolution,
        tracks: tracks_map
            .into_iter()
            .map(|(instrument, events)| DrumTrack { instrument, events })
            .collect(),
        metronome_freq: None,
    })
}

/// Estimate the musical beat period (in ticks) from onset intervals, for files whose
/// tempo stamp is the SMF default placeholder. Candidate periods come from the IOI
/// histogram; the winner must explain >=80% of beat-level intervals as sixteenth-step
/// multiples. Flam/grace-level gaps (< division/8) are excluded from coverage: they are
/// performance noise, and including them biases the estimate toward tiny sub-harmonics.
/// A 6% tolerance absorbs humanized grids; the log-distance tie-break to the declared
/// division prefers the true beat octave over sub-harmonics that also fit.
fn estimate_beat_ticks(ticks: &[u64], division: u64) -> Option<f64> {
    if ticks.len() < 6 {
        return None;
    }
    let iois: Vec<f64> = ticks
        .windows(2)
        .map(|w| (w[1] - w[0]) as f64)
        .filter(|d| *d > 0.0)
        .collect();
    let div = division as f64;
    let big: Vec<f64> = iois.iter().copied().filter(|d| *d >= div / 8.0).collect();
    if big.len() < 6 {
        return None;
    }
    let mut cands: Vec<f64> = vec![div];
    for &ioi in &iois {
        if ioi < div / 2.0 || ioi > div * 3.0 {
            continue;
        }
        for k in 1..=4u32 {
            cands.push(ioi / k as f64);
        }
    }
    cands.sort_by(|a, b| a.partial_cmp(b).unwrap());
    cands.dedup_by(|a, b| (*a - *b).abs() < 1.0);
    let mut best: Option<(f64, f64)> = None;
    for &p in cands.iter().filter(|&&p| p >= div / 8.0 && p <= div * 2.0) {
        let mut cov = 0usize;
        for &ioi in &big {
            let q = (ioi / p * 4.0).round() / 4.0;
            if q > 0.0 && (ioi - q * p).abs() <= (0.06 * ioi).max(2.0) {
                cov += 1;
            }
        }
        let coverage = cov as f64 / big.len() as f64;
        if coverage < 0.8 {
            continue;
        }
        // tie-break: prefer periods close to the declared division
        let score = coverage - 0.1 * (p / div).ln().abs();
        if best.map(|(bs, _)| score > bs).unwrap_or(true) {
            best = Some((score, p));
        }
    }
    best.map(|(_, p)| p.max(1.0))
}

fn drum_instrument(note: u8, velocity: u8) -> Option<(Instrument, bool)> {
    let accent = velocity >= 105;
    let inst = match note {
        35 | 36 => Instrument::Kick,
        38 | 40 => Instrument::Snare,
        37 => Instrument::Snare,
        42 | 22 => Instrument::HiHatClosed,
        46 => Instrument::HiHatOpen,
        44 => Instrument::HiHatPedal,
        50 => Instrument::Tom1,
        48 | 47 => Instrument::Tom2,
        45 | 43 | 41 => Instrument::Tom3,
        49 | 57 | 52 => Instrument::Crash,
        51 | 59 => Instrument::Ride,
        53 => Instrument::RideBell,
        55 => Instrument::Splash,
        56 => Instrument::Cowbell,
        _ => return None,
    };
    Some((inst, accent))
}

fn read_var(bytes: &[u8], mut p: usize) -> Result<(u64, usize)> {
    let mut value: u64 = 0;
    loop {
        if p >= bytes.len() {
            bail!("truncated varint");
        }
        let b = bytes[p];
        p += 1;
        value = (value << 7) | (b & 0x7F) as u64;
        if b & 0x80 == 0 {
            return Ok((value, p));
        }
        if p > bytes.len() {
            bail!("truncated varint");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a tiny SMF: format 0, 480 PPQ, tempo 120, four quarter kicks on channel 9.
    fn tiny_midi() -> Vec<u8> {
        let mut track: Vec<u8> = Vec::new();
        // tempo 500000
        track.extend([0x00, 0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20]);
        for i in 0..4u8 {
            track.extend(if i == 0 { vec![0x00] } else { vec![0x83, 0x60] }); // 480 = varint 0x83 0x60
            track.extend([0x99, 36, 110]); // note on ch9 kick accent
            track.extend([0x00, 0x89, 36, 0]); // note off
        }
        track.extend([0x00, 0xFF, 0x2F, 0x00]);
        let mut f = Vec::new();
        f.extend(b"MThd");
        f.extend(6u32.to_be_bytes());
        f.extend(0u16.to_be_bytes()); // format 0
        f.extend(1u16.to_be_bytes());
        f.extend(480u16.to_be_bytes());
        f.extend(b"MTrk");
        f.extend((track.len() as u32).to_be_bytes());
        f.extend(track);
        f
    }

    #[test]
    fn parses_tiny_drum_midi() {
        let score = parse_midi(&tiny_midi(), 4).expect("parse");
        assert_eq!(score.tempo as u32, 120);
        assert_eq!(score.measures, 1); // positions 0..12 within first measure (16 cells)
        let kick = score.tracks.iter().find(|t| t.instrument == Instrument::Kick).unwrap();
        assert_eq!(kick.events.len(), 4);
        assert_eq!(kick.events.iter().map(|e| e.position).collect::<Vec<_>>(), vec![0, 4, 8, 12]);
        assert_eq!(kick.events[0].articulation, Articulation::Accent);
    }

    /// Default tempo stamp (500000) but a real-time-proportional grid: beat = 185 ticks
    /// at 220 PPQ => ~142.7 BPM; import must recover tempo and grid from onsets.
    fn placeholder_tempo_midi() -> Vec<u8> {
        let mut track: Vec<u8> = Vec::new();
        track.extend([0x00, 0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20]); // 500000 = default stamp
        for i in 0..12u8 {
            track.extend(if i == 0 { vec![0x00] } else { vec![0x81, 0x39] }); // 185 = varint 0x81 0x39
            track.extend([0x99, 36, 100]);
            track.extend([0x00, 0x89, 36, 0]);
        }
        track.extend([0x00, 0xFF, 0x2F, 0x00]);
        let mut f = Vec::new();
        f.extend(b"MThd");
        f.extend(6u32.to_be_bytes());
        f.extend(0u16.to_be_bytes());
        f.extend(1u16.to_be_bytes());
        f.extend(220u16.to_be_bytes());
        f.extend(b"MTrk");
        f.extend((track.len() as u32).to_be_bytes());
        f.extend(track);
        f
    }

    #[test]
    fn recovers_tempo_from_onset_grid_when_stamp_is_placeholder() {
        let score = parse_midi(&placeholder_tempo_midi(), 4).expect("parse");
        assert!((score.tempo - 142.7).abs() < 1.0, "tempo {}", score.tempo);
        let kick = score.tracks.iter().find(|t| t.instrument == Instrument::Kick).unwrap();
        assert_eq!(kick.events.iter().map(|e| e.position).collect::<Vec<_>>(), (0..12u32).map(|k| k * 4).collect::<Vec<_>>());
    }
}


