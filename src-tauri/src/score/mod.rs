//! DrumScore model + scoreQuery conversion layer.
//!
//! Character semantics (verified against the golden corpus):
//! - Track cells: `-` rest, `|` bar separator (ignored, grid is positional)
//! - Case rule: uppercase = accent, lowercase = normal stroke
//!   - S: `O` accent, `o` normal, `f` flam
//!   - K: `X` accent, `x`/`o` normal
//!   - H: `x` closed hi-hat, `c` crash, `r` ride (same-staff cymbal notation)
//!   - T1..T4: `o` normal
//! - Stickings: `R` right, `L` left, `B` both, `c` unspecified/count, `-` rest
//! - Grid: cells per measure = Div * num/den; ticks per quarter note = Div/4

pub mod commands;
pub mod midi_export;
pub mod midi_import;

use serde::{Deserialize, Serialize};

pub type ScoreResult<T> = Result<T, ScoreError>;

#[derive(Debug, thiserror::Error)]
pub enum ScoreError {
    #[error("invalid scoreQuery: {0}")]
    Parse(String),
    #[error("unknown character '{0}' in track {1}")]
    UnknownChar(char, String),
    #[error("track length mismatch: {0}")]
    Length(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Instrument {
    Kick,
    Snare,
    HiHatClosed,
    HiHatOpen,
    HiHatPedal,
    Tom1,
    Tom2,
    Tom3,
    Tom4,
    Crash,
    Ride,
    RideBell,
    Splash,
    Cowbell,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Articulation {
    Normal,
    Accent,
    Flam,
}

impl Articulation {
    pub fn velocity(self) -> f32 {
        match self {
            Articulation::Accent => 1.0,
            Articulation::Flam => 0.9,
            Articulation::Normal => 0.75,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Hand {
    Left,
    Right,
    Both,
    /// `c` in Stickings: no explicit hand (count marker)
    Unspecified,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumEvent {
    /// grid position in ticks (ticks per quarter = resolution)
    pub position: u32,
    pub velocity: f32,
    pub articulation: Articulation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sticking: Option<Hand>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumTrack {
    pub instrument: Instrument,
    pub events: Vec<DrumEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrumScore {
    pub title: String,
    pub tempo: f64,
    /// [numerator, denominator]
    pub time_signature: [u32; 2],
    pub measures: u32,
    /// ticks per quarter note
    pub resolution: u32,
    pub tracks: Vec<DrumTrack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metronome_freq: Option<u32>,
}

impl DrumScore {
    pub fn total_ticks(&self) -> u32 {
        let quarters_per_measure = self.time_signature[0] as u32 * 4 / self.time_signature[1].max(1);
        self.measures * quarters_per_measure * self.resolution
    }

    pub fn cells_per_measure(&self) -> u32 {
        self.total_ticks() / self.measures.max(1)
    }
}

/// Map of track key -> instrument for plain hits.
fn track_instrument(key: &str) -> Option<Instrument> {
    match key {
        "K" => Some(Instrument::Kick),
        "S" => Some(Instrument::Snare),
        "T1" => Some(Instrument::Tom1),
        "T2" => Some(Instrument::Tom2),
        "T3" => Some(Instrument::Tom3),
        "T4" => Some(Instrument::Tom4),
        "H" => Some(Instrument::HiHatClosed),
        _ => None,
    }
}

pub fn parse_score_query(query: &str) -> ScoreResult<DrumScore> {
    let q = query.strip_prefix('?').unwrap_or(query);
    let pairs: Vec<(String, String)> = url_decode_pairs(q)?;
    let get = |k: &str| -> Option<String> {
        pairs.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone())
    };

    let time_sig = {
        let ts = get("TimeSig").unwrap_or_else(|| "4/4".into());
        let mut it = ts.split('/');
        let n: u32 = it.next().and_then(|s| s.parse().ok()).ok_or_else(|| ScoreError::Parse(format!("TimeSig {ts}")))?;
        let d: u32 = it.next().and_then(|s| s.parse().ok()).unwrap_or(4);
        [n, d]
    };
    let div: u32 = get("Div").and_then(|s| s.parse().ok()).unwrap_or(16);
    let tempo: f64 = get("Tempo").and_then(|s| s.parse().ok()).unwrap_or(90.0);
    let measures: u32 = get("Measures").and_then(|s| s.parse().ok()).unwrap_or(1);
    let metronome_freq = get("MetronomeFreq").and_then(|s| s.parse().ok());

    if div == 0 || div % 4 != 0 || measures == 0 {
        return Err(ScoreError::Parse(format!("bad Div={div} or Measures={measures}")));
    }
    let resolution = div / 4; // ticks per quarter
    let cells_per_measure = div * time_sig[0] / time_sig[1].max(1);
    let total_cells = cells_per_measure as usize * measures as usize;

    // stickings row (aligned by cell index)
    let sticking_cells: Vec<char> = match get("Stickings") {
        Some(s) => strip_bars(&s),
        None => vec![],
    };
    if !sticking_cells.is_empty() && sticking_cells.len() != total_cells {
        return Err(ScoreError::Length(format!(
            "Stickings {} != expected {total_cells}",
            sticking_cells.len()
        )));
    }

    let mut tracks: Vec<DrumTrack> = Vec::new();
    for (key, value) in &pairs {
        if key == "Stickings" || track_instrument(key).is_none() {
            continue;
        }
        let cells = strip_bars(value);
        if cells.len() != total_cells {
            return Err(ScoreError::Length(format!(
                "track {key}: {} cells != expected {total_cells}",
                cells.len()
            )));
        }
        let base_inst = track_instrument(key).unwrap();
        // H track may hold crash/ride characters -> split into extra tracks
        let mut events: Vec<DrumEvent> = Vec::new();
        let mut crash: Vec<DrumEvent> = Vec::new();
        let mut ride: Vec<DrumEvent> = Vec::new();
        let mut open_hat: Vec<DrumEvent> = Vec::new();

        for (pos, ch) in cells.iter().enumerate() {
            let sticking = sticking_cells.get(pos).and_then(parse_hand);
            let mk = |art: Articulation| DrumEvent {
                position: pos as u32,
                velocity: art.velocity(),
                articulation: art,
                sticking,
            };
            match (key.as_str(), ch) {
                (_, '-') => {}
                ("S", 'O') => events.push(mk(Articulation::Accent)),
                ("S", 'o') => events.push(mk(Articulation::Normal)),
                ("S", 'f') => events.push(mk(Articulation::Flam)),
                ("K", 'X') => events.push(mk(Articulation::Accent)),
                ("K", 'x') | ("K", 'o') => events.push(mk(Articulation::Normal)),
                ("H", 'x') => events.push(mk(Articulation::Normal)),
                ("H", 'X') => open_hat.push(mk(Articulation::Normal)),
                ("H", 'c') => crash.push(mk(Articulation::Normal)),
                ("H", 'r') => ride.push(mk(Articulation::Normal)),
                (_, 'O') | (_, 'X') => events.push(mk(Articulation::Accent)),
                (_, 'o') | (_, 'x') => events.push(mk(Articulation::Normal)),
                _ => return Err(ScoreError::UnknownChar(*ch, key.clone())),
            }
        }

        if !events.is_empty() {
            tracks.push(DrumTrack { instrument: base_inst, events });
        }
        if !open_hat.is_empty() {
            tracks.push(DrumTrack { instrument: Instrument::HiHatOpen, events: open_hat });
        }
        if !crash.is_empty() {
            tracks.push(DrumTrack { instrument: Instrument::Crash, events: crash });
        }
        if !ride.is_empty() {
            tracks.push(DrumTrack { instrument: Instrument::Ride, events: ride });
        }
    }

    // stable ordering: by canonical instrument order
    tracks.sort_by_key(|t| instrument_order(t.instrument));

    Ok(DrumScore {
        title: String::new(),
        tempo,
        time_signature: time_sig,
        measures,
        resolution,
        tracks,
        metronome_freq,
    })
}

fn instrument_order(i: Instrument) -> u8 {
    instrument_rank(i)
}

/// Canonical display/serialization order for instruments.
pub fn instrument_rank(i: Instrument) -> u8 {
    use Instrument::*;
    match i {
        Crash => 0,
        Ride => 1,
        RideBell => 2,
        Splash => 3,
        HiHatOpen => 4,
        HiHatClosed => 5,
        HiHatPedal => 6,
        Tom1 => 7,
        Tom2 => 8,
        Tom3 => 9,
        Tom4 => 10,
        Cowbell => 11,
        Snare => 12,
        Kick => 13,
    }
}

fn parse_hand(ch: &char) -> Option<Hand> {
    match ch {
        'R' => Some(Hand::Right),
        'L' => Some(Hand::Left),
        'B' => Some(Hand::Both),
        'c' => Some(Hand::Unspecified),
        _ => None,
    }
}

/// Remove `|` separators, keep positional cells.
fn strip_bars(s: &str) -> Vec<char> {
    s.chars().filter(|c| *c != '|').collect()
}

/// Minimal percent-decoding for query pairs (values contain no '+' semantics;
/// scoreQuery uses plain chars, but '|' may arrive percent-encoded as %7C).
fn url_decode_pairs(q: &str) -> ScoreResult<Vec<(String, String)>> {
    let mut out = Vec::new();
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        out.push((url_decode(k), url_decode(v)));
    }
    Ok(out)
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(
                &s[i + 1..i + 3],
                16,
            ) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Serialize a DrumScore back to scoreQuery format (canonical characters).
pub fn to_score_query(score: &DrumScore) -> String {
    let div = score.resolution * 4;
    let cells_per_measure = (div * score.time_signature[0] / score.time_signature[1].max(1)) as usize;
    let total = cells_per_measure * score.measures as usize;

    let mut parts: Vec<String> = vec![
        format!("TimeSig={}/{}", score.time_signature[0], score.time_signature[1]),
        format!("Div={div}"),
        format!("Tempo={}", score.tempo as u32),
        format!("Measures={}", score.measures),
    ];

    // build character rows per source track key
    let mut rows: Vec<(&str, Vec<char>)> = Vec::new();
    let mut stickings = vec!['-'; total];
    let mut has_sticking = false;

    for track in &score.tracks {
        let key = match track.instrument {
            Instrument::Kick => "K",
            Instrument::Snare => "S",
            Instrument::Tom1 => "T1",
            Instrument::Tom2 => "T2",
            Instrument::Tom3 => "T3",
            Instrument::Tom4 => "T4",
            Instrument::HiHatClosed | Instrument::HiHatOpen | Instrument::Crash | Instrument::Ride => "H",
            _ => continue, // RideBell/Splash/Cowbell not representable in v1 query format
        };
        let idx = match rows.iter().position(|(k, _)| *k == key) {
            Some(i) => i,
            None => {
                rows.push((key, vec!['-'; total]));
                rows.len() - 1
            }
        };
        for ev in &track.events {
            let p = ev.position as usize;
            if p >= total {
                continue;
            }
            let ch = match (track.instrument, ev.articulation) {
                (Instrument::HiHatClosed, _) => 'x',
                (Instrument::HiHatOpen, _) => 'X',
                (Instrument::Crash, _) => 'c',
                (Instrument::Ride, _) => 'r',
                (Instrument::Snare, Articulation::Accent) => 'O',
                (Instrument::Snare, Articulation::Flam) => 'f',
                (Instrument::Kick, Articulation::Accent) => 'X',
                (_, Articulation::Accent) => 'O',
                _ => 'o',
            };
            rows[idx].1[p] = ch;
            if let Some(hand) = ev.sticking {
                let hc = match hand {
                    Hand::Right => 'R',
                    Hand::Left => 'L',
                    Hand::Both => 'B',
                    Hand::Unspecified => 'c',
                };
                if stickings[p] == '-' {
                    stickings[p] = hc;
                    has_sticking = true;
                }
            }
        }
    }

    for (key, cells) in &rows {
        parts.push(format!("{key}={}", wrap_bars(cells, cells_per_measure)));
    }
    if has_sticking {
        parts.push(format!("Stickings={}", wrap_bars(&stickings, cells_per_measure)));
    }
    if let Some(mf) = score.metronome_freq {
        parts.push(format!("MetronomeFreq={mf}"));
    }
    format!("?{}", parts.join("&"))
}

fn wrap_bars(cells: &[char], per_measure: usize) -> String {
    let mut s = String::new();
    for m in 0..cells.len() / per_measure.max(1) {
        s.push('|');
        s.extend(&cells[m * per_measure..(m + 1) * per_measure]);
    }
    s.push('|');
    s
}
